import { NextRequest, NextResponse } from "next/server";
import { db } from "@/server/db";
import { requireAccess } from "@/lib/access";
import { parseFechaMX } from "@/lib/day";
import { createTransfer } from "@/server/services/cashflow/ledger";

export const dynamic = "force-dynamic";

// POST /api/cashflow/transfers — move money between two accounts.
// Creates two linked rows (withdrawal in origin, deposit in destination),
// both flagged isTransfer so they never count as income/expense in the flow,
// only shift each account's balance. Body: { fromAccountId, toAccountId,
// amount, date?, concept? }.
export async function POST(req: NextRequest) {
  const access = await requireAccess(req, "flujo");
  if (access instanceof NextResponse) return access;
  const { orgId } = access;

  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return NextResponse.json({ error: "Cuerpo inválido" }, { status: 400 });
  }
  const fromAccountId = String(body.fromAccountId ?? "");
  const toAccountId = String(body.toAccountId ?? "");
  // Number("") / Number(null) are 0 and Number(true) is 1 — only accept real
  // numbers or numeric strings.
  const amount =
    typeof body.amount === "number" || (typeof body.amount === "string" && body.amount.trim())
      ? Number(body.amount)
      : NaN;
  const concept = body.concept ? String(body.concept).trim() : null;

  if (!fromAccountId || !toAccountId) {
    return NextResponse.json({ error: "Selecciona la cuenta origen y destino" }, { status: 400 });
  }
  if (fromAccountId === toAccountId) {
    return NextResponse.json({ error: "La cuenta origen y destino deben ser distintas" }, { status: 400 });
  }
  if (!Number.isFinite(amount) || amount <= 0) {
    return NextResponse.json({ error: "El monto debe ser mayor a 0" }, { status: 400 });
  }

  const [from, to] = await Promise.all([
    db.cashFlowAccount.findFirst({ where: { id: fromAccountId, organizationId: orgId } }),
    db.cashFlowAccount.findFirst({ where: { id: toAccountId, organizationId: orgId } }),
  ]);
  if (!from || !to) {
    return NextResponse.json({ error: "Cuenta no encontrada" }, { status: 404 });
  }

  // No date → now; a date that was sent must parse as an MX calendar day.
  const date = body.date === undefined ? new Date() : parseFechaMX(body.date);
  if (!date) {
    return NextResponse.json({ error: "Fecha inválida" }, { status: 400 });
  }

  const created = await createTransfer(orgId, { from, to, amount, date, concept });
  // Reject transfers landing in a closed month.
  if (!created) {
    return NextResponse.json({ error: "Ese mes está cerrado" }, { status: 403 });
  }

  return NextResponse.json({ ok: true, transferGroupId: created.transferGroupId }, { status: 201 });
}
