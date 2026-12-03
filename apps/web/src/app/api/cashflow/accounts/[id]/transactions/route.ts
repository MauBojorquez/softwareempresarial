import { NextRequest, NextResponse } from "next/server";
import { db } from "@/server/db";
import { requireAccess } from "@/lib/access";
import { currentMonthMX, parseFechaMX } from "@/lib/day";
import { accountMonth, createMovement } from "@/server/services/cashflow/ledger";
import { isValidMes, parseTxNumericFields } from "../../../_lib/validate";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const access = await requireAccess(req, "flujo");
    if (access instanceof NextResponse) return access;
    const { orgId } = access;
    const account = await db.cashFlowAccount.findFirst({ where: { id: params.id, organizationId: orgId } });
    if (!account) return NextResponse.json({ error: "Not found" }, { status: 404 });

    const mes = req.nextUrl.searchParams.get("mes") || currentMonthMX();
    if (!isValidMes(mes)) return NextResponse.json({ error: "Mes inválido" }, { status: 400 });
    const { saldoInicial, rows, saldoFinal, closedThroughMes } = await accountMonth(account, mes);

    return NextResponse.json({
      account,
      transactions: rows,
      mes,
      saldoInicial,
      saldoFinal,
      closedThroughMes,
    });
  } catch (err) {
    console.error("cashflow transactions GET error:", err);
    return NextResponse.json({ error: "No se pudieron cargar los movimientos" }, { status: 500 });
  }
}

export async function POST(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    const access = await requireAccess(req, "flujo");
    if (access instanceof NextResponse) return access;
    const { orgId } = access;
    const account = await db.cashFlowAccount.findFirst({ where: { id: params.id, organizationId: orgId } });
    if (!account) return NextResponse.json({ error: "Not found" }, { status: 404 });
    const body = await req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "Cuerpo inválido" }, { status: 400 });
    }

    // No date → now; a date that was sent must parse (never save null/1970).
    const date = body.date === undefined ? new Date() : parseFechaMX(body.date);
    if (!date) return NextResponse.json({ error: "Fecha inválida" }, { status: 400 });

    const nums = parseTxNumericFields(body);
    if (!nums.ok) return NextResponse.json({ error: nums.error }, { status: 400 });

    const tx = await createMovement(orgId, params.id, {
      date,
      bankReference: body.bankReference,
      movementType: body.movementType,
      concept: body.concept,
      provider: body.provider,
      reference: body.reference,
      invoiceUuid: body.invoiceUuid,
      salesType: body.salesType,
      ...nums.data,
      notes: body.notes,
    });
    // Reject writes into a closed month.
    if (!tx) return NextResponse.json({ error: "Ese mes está cerrado" }, { status: 403 });
    return NextResponse.json({ transaction: tx });
  } catch (err) {
    console.error("cashflow transactions POST error:", err);
    return NextResponse.json({ error: "Server error" }, { status: 500 });
  }
}
