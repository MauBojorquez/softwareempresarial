import { db } from "@/server/db";
import { receivableStatus, saldo as calcSaldo } from "@/lib/cobranza";
import { monthRangeMX } from "@/lib/day";
import { ensureMonthStarted } from "@/server/services/month/start";

const include = {
  cliente: { select: { id: true, nombre: true } },
  vendedor: { select: { id: true, name: true, email: true } },
} as const;

/**
 * Cobranza of one month, as the app shows it: that month's invoices + totals,
 * and every still-unpaid invoice from earlier months under `anteriores` so
 * nothing pending gets lost. Starts the current month first (recurring copies).
 */
export async function cobranzaMes(orgId: string, mes: string) {
  const { start, end } = monthRangeMX(mes);

  try {
    await ensureMonthStarted(orgId);
  } catch (e) {
    // Never block Cobranza on the month start; it retries on the next read.
    console.error("month start failed:", e);
  }

  const [rows, prevRows] = await Promise.all([
    db.receivable.findMany({
      where: { organizationId: orgId, issueDate: { gte: start, lt: end } },
      orderBy: [{ issueDate: "desc" }, { createdAt: "desc" }],
      include,
    }),
    db.receivable.findMany({
      where: { organizationId: orgId, pagado: false, issueDate: { lt: start } },
      orderBy: [{ issueDate: "asc" }, { createdAt: "asc" }],
      include,
    }),
  ]);

  const shape = (r: (typeof rows)[number]) => {
    const status = receivableStatus(r.pagado, r.issueDate);
    const saldo = calcSaldo(r.amount, r.pagado);
    return {
      id: r.id,
      clienteId: r.clienteId,
      clienteManual: r.clienteManual,
      clienteNombre: r.cliente?.nombre ?? r.clienteManual ?? null,
      tipo: r.tipo,
      vendedorId: r.vendedorId,
      vendedorNombre: r.vendedor?.name ?? r.vendedor?.email ?? null,
      invoiceFolio: r.invoiceFolio,
      concept: r.concept,
      amount: r.amount,
      issueDate: r.issueDate,
      notes: r.notes,
      pagado: r.pagado,
      fechaPago: r.fechaPago,
      saldo,
      status,
    };
  };
  const receivables = rows.map(shape);
  const anteriores = prevRows.map(shape);

  const totals = receivables.reduce(
    (acc, r) => {
      if (r.pagado) {
        acc.cobrado += r.amount;
        acc.pagadas += 1;
      } else {
        acc.porCobrar += r.amount;
        acc.pendientes += 1;
        if (r.status === "VENCIDA") {
          acc.vencido += r.amount;
          acc.vencidas += 1;
        }
      }
      if (r.tipo === "RECURRENTE") {
        if (r.pagado) acc.recurrente.cobrado += r.amount;
        else acc.recurrente.porCobrar += r.amount;
      } else if (r.tipo === "UNICA") {
        if (r.pagado) acc.unica.cobrado += r.amount;
        else acc.unica.porCobrar += r.amount;
      }
      return acc;
    },
    {
      porCobrar: 0,
      cobrado: 0,
      vencido: 0,
      pagadas: 0,
      pendientes: 0,
      vencidas: 0,
      recurrente: { cobrado: 0, porCobrar: 0 },
      unica: { cobrado: 0, porCobrar: 0 },
    },
  );


  return {
    receivables,
    totals,
    anteriores,
    anterioresTotal: anteriores.reduce((s, r) => s + r.amount, 0),
  };
}
