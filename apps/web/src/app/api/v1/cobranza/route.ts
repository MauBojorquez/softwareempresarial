import { NextRequest, NextResponse } from "next/server";
import { authenticateApiKey } from "@/lib/api-key-auth";
import { currentMonthMX, fechaMX } from "@/lib/day";
import { cobranzaMes } from "@/server/services/cobranza/list";

export const dynamic = "force-dynamic";

const STATUSES = ["PENDIENTE", "PAGADA", "VENCIDA"] as const;

// GET /api/v1/cobranza?month=YYYY-MM&status=&cliente_id= — read-only Cobranza,
// the same data the app shows: the month's invoices, unpaid invoices carried
// from earlier months, and what each client still owes (to match deposits).
export async function GET(req: NextRequest) {
  const auth = await authenticateApiKey(req, { bucket: "api-cobranza", limit: 240, windowMs: 60_000 });
  if (auth instanceof NextResponse) return auth;

  const sp = req.nextUrl.searchParams;
  const month = sp.get("month") || currentMonthMX();
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
    return NextResponse.json({ error: "month debe tener el formato YYYY-MM.", code: "invalid_month" }, { status: 400 });
  }
  const status = sp.get("status");
  if (status && !(STATUSES as readonly string[]).includes(status)) {
    return NextResponse.json(
      { error: `status inválido. Usa uno de: ${STATUSES.join(", ")}`, code: "invalid_status" },
      { status: 400 },
    );
  }
  const clienteId = sp.get("cliente_id");

  const { receivables, totals, anteriores } = await cobranzaMes(auth.organizationId, month);

  type Row = (typeof receivables)[number];
  const keep = (r: Row) => (!status || r.status === status) && (!clienteId || r.clienteId === clienteId);
  const shape = (r: Row) => ({
    id: r.id,
    cliente_id: r.clienteId,
    cliente: r.clienteNombre,
    tipo: r.tipo,
    folio: r.invoiceFolio,
    concept: r.concept,
    amount: r.amount,
    issue_date: fechaMX(new Date(r.issueDate)),
    status: r.status,
    pagado: r.pagado,
    fecha_pago: r.fechaPago ? fechaMX(new Date(r.fechaPago)) : null,
    por_cobrar: r.saldo,
    vendedor: r.vendedorNombre,
  });

  // What each client still owes (this month + carried), largest first.
  const owed = new Map<string, { cliente_id: string | null; cliente: string | null; por_cobrar: number; facturas: number }>();
  for (const r of [...receivables, ...anteriores]) {
    if (r.pagado || (clienteId && r.clienteId !== clienteId)) continue;
    const key = r.clienteId ?? `manual:${(r.clienteNombre ?? "").toLowerCase()}`;
    const cur = owed.get(key) ?? { cliente_id: r.clienteId, cliente: r.clienteNombre, por_cobrar: 0, facturas: 0 };
    cur.por_cobrar += r.saldo;
    cur.facturas += 1;
    owed.set(key, cur);
  }

  return NextResponse.json({
    month,
    totals: {
      cobrado: totals.cobrado,
      por_cobrar: totals.porCobrar,
      vencido: totals.vencido,
      pagadas: totals.pagadas,
      pendientes: totals.pendientes,
      vencidas: totals.vencidas,
    },
    invoices: receivables.filter(keep).map(shape),
    previous_unpaid: anteriores.filter(keep).map(shape),
    por_cliente: Array.from(owed.values()).sort((a, b) => b.por_cobrar - a.por_cobrar),
  });
}
