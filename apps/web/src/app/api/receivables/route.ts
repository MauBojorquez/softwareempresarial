import { NextRequest, NextResponse } from "next/server";
import type { ReceivableTipo } from "@prisma/client";
import { db } from "@/server/db";
import { requireAccess } from "@/lib/access";
import { currentMonthMX, parseFechaMX } from "@/lib/day";
import { cobranzaMes } from "@/server/services/cobranza/list";

export const dynamic = "force-dynamic";

const TIPOS = ["RECURRENTE", "UNICA"] as const;
const MES_RE = /^\d{4}-\d{2}$/;

// GET /api/receivables?mes=YYYY-MM (default: current month, Mexico City).
// Returns that month's invoices + totals, and every still-unpaid invoice from
// earlier months under `anteriores` so nothing pending gets lost.
export async function GET(req: NextRequest) {
  const access = await requireAccess(req, "cobranza");
  if (access instanceof NextResponse) return access;
  const { orgId } = access;

  const mesParam = req.nextUrl.searchParams.get("mes");
  const mes = mesParam && MES_RE.test(mesParam) ? mesParam : currentMonthMX();

  const { receivables, totals, anteriores, anterioresTotal } = await cobranzaMes(orgId, mes);

  const [members, clientes] = await Promise.all([
    db.membership.findMany({
      where: { organizationId: orgId },
      include: { user: { select: { id: true, name: true, email: true } } },
      orderBy: { user: { name: "asc" } },
    }),
    db.cliente.findMany({
      where: { organizationId: orgId },
      select: { id: true, nombre: true },
      orderBy: { nombre: "asc" },
    }),
  ]);

  return NextResponse.json({
    mes,
    receivables,
    totals,
    anteriores,
    anterioresTotal,
    members: members.map((m) => ({ id: m.userId, name: m.user.name ?? m.user.email })),
    clientes,
  });
}

export async function POST(req: NextRequest) {
  const access = await requireAccess(req, "cobranza");
  if (access instanceof NextResponse) return access;
  const { orgId } = access;

  const body = await req.json().catch(() => ({}));

  const clienteId = (body.clienteId ?? "").toString().trim();
  const clienteManual = (body.clienteManual ?? "").toString().trim();

  let resolvedClienteId: string | null = null;
  let resolvedClienteManual: string | null = null;
  if (clienteId) {
    const cliente = await db.cliente.findFirst({ where: { id: clienteId, organizationId: orgId } });
    if (!cliente) return NextResponse.json({ error: "Cliente no encontrado" }, { status: 400 });
    resolvedClienteId = clienteId;
  } else if (clienteManual) {
    resolvedClienteManual = clienteManual;
  } else {
    return NextResponse.json({ error: "Selecciona un cliente o escribe un nombre" }, { status: 400 });
  }

  const tipo = body.tipo as ReceivableTipo;
  if (!TIPOS.includes(tipo)) return NextResponse.json({ error: "El tipo es obligatorio (RECURRENTE o UNICA)" }, { status: 400 });

  let vendedorId: string | null = null;
  if (body.vendedorId) {
    const member = await db.membership.findFirst({
      where: { userId: String(body.vendedorId), organizationId: orgId },
    });
    if (!member) return NextResponse.json({ error: "Vendedor no válido" }, { status: 400 });
    vendedorId = String(body.vendedorId);
  }

  const amount = Number(body.amount);
  const pagado = body.pagado === true;
  const fechaPago = pagado ? parseFechaMX(body.fechaPago) ?? new Date() : null;
  const issueDate = body.issueDate ? parseFechaMX(body.issueDate) : new Date();
  if (!issueDate) return NextResponse.json({ error: "Fecha de emisión inválida" }, { status: 400 });

  const created = await db.receivable.create({
    data: {
      organizationId: orgId,
      clienteId: resolvedClienteId,
      clienteManual: resolvedClienteManual,
      tipo,
      vendedorId,
      invoiceFolio: body.invoiceFolio ? String(body.invoiceFolio).trim() : null,
      concept: body.concept ? String(body.concept).trim() : null,
      amount: Number.isFinite(amount) ? amount : 0,
      issueDate,
      notes: body.notes ? String(body.notes).trim() : null,
      pagado,
      fechaPago,
    },
  });

  return NextResponse.json({ receivable: created }, { status: 201 });
}
