import type { CashFlowAccount, CashFlowTransaction, Prisma } from "@prisma/client";
import { db } from "@/server/db";
import { syncCashflowMetrics } from "@/lib/cashflow-sync";
import { mesMX, monthRangeMX } from "@/lib/day";

/**
 * Finanzas (flujo de efectivo) business rules, shared by the app routes
 * (/api/cashflow/*) and the API-key routes (/api/v1/finance/*) so both behave
 * exactly the same:
 *  - balances are never stored: each account's running balance is its opening
 *    balance plus every earlier deposit minus withdrawal, in date order;
 *  - a month is closed when it is <= CashFlowSettings.closedThroughMes, and no
 *    movement may be written into a closed month;
 *  - a transfer is two linked rows (withdrawal in origin, deposit in
 *    destination) flagged isTransfer, so it moves balance between accounts
 *    without counting as income or expense.
 */

/** Latest closed month "YYYY-MM" for the org, or null when nothing is closed. */
export async function closedThroughMes(orgId: string): Promise<string | null> {
  const settings = await db.cashFlowSettings.findUnique({ where: { organizationId: orgId } });
  return settings?.closedThroughMes ?? null;
}

export function isMonthClosed(mes: string, closedThrough: string | null): boolean {
  return !!closedThrough && mes <= closedThrough;
}

/** True when movements dated `date` can't be written (their month is closed). */
export async function isDateClosed(orgId: string, date: Date): Promise<boolean> {
  return isMonthClosed(mesMX(date), await closedThroughMes(orgId));
}

/** An org's account by id (null when it belongs to another org). */
export function findAccount(orgId: string, accountId: string, opts: { activeOnly?: boolean } = {}) {
  return db.cashFlowAccount.findFirst({
    where: { id: accountId, organizationId: orgId, ...(opts.activeOnly ? { isActive: true } : {}) },
  });
}

export type LedgerRow = CashFlowTransaction & { balance: number };

/** One account's month: carried opening balance, rows with running balance, closing balance. */
export async function accountMonth(account: CashFlowAccount, mes: string) {
  const { start, end } = monthRangeMX(mes);
  const [before, monthTx, closedThrough] = await Promise.all([
    // Sum of movements strictly before the month start → carried opening balance
    db.cashFlowTransaction.findMany({
      where: { accountId: account.id, date: { lt: start } },
      select: { deposit: true, withdrawal: true },
    }),
    db.cashFlowTransaction.findMany({
      where: { accountId: account.id, date: { gte: start, lt: end } },
      orderBy: [{ date: "asc" }, { order: "asc" }, { createdAt: "asc" }],
    }),
    closedThroughMes(account.organizationId),
  ]);

  const saldoInicial =
    account.openingBalance + before.reduce((s, t) => s + (t.deposit ?? 0) - (t.withdrawal ?? 0), 0);

  // Running balance for the month, starting from saldoInicial
  let balance = saldoInicial;
  const rows: LedgerRow[] = monthTx.map((t) => {
    balance += (t.deposit ?? 0) - (t.withdrawal ?? 0);
    return { ...t, balance };
  });

  return { saldoInicial, rows, saldoFinal: balance, closedThroughMes: closedThrough };
}

/** Current balance of each account (opening balance + every movement). */
export async function accountBalances(accounts: CashFlowAccount[]): Promise<Map<string, number>> {
  const sums = await db.cashFlowTransaction.groupBy({
    by: ["accountId"],
    where: { accountId: { in: accounts.map((a) => a.id) } },
    _sum: { deposit: true, withdrawal: true },
  });
  const byId = new Map(sums.map((s) => [s.accountId, (s._sum.deposit ?? 0) - (s._sum.withdrawal ?? 0)]));
  return new Map(accounts.map((a) => [a.id, a.openingBalance + (byId.get(a.id) ?? 0)]));
}

export type MovementInput = Omit<
  Prisma.CashFlowTransactionUncheckedCreateInput,
  "id" | "accountId" | "order" | "isTransfer" | "transferGroupId" | "createdAt" | "updatedAt"
>;

/**
 * Adds a row to an account, like "Agregar fila" in the app: appended after the
 * account's existing rows; the balance is derived on read.
 * Returns null when the movement's month is closed.
 */
export async function createMovement(
  orgId: string,
  accountId: string,
  data: MovementInput,
): Promise<CashFlowTransaction | null> {
  if (await isDateClosed(orgId, new Date(data.date))) return null;
  const count = await db.cashFlowTransaction.count({ where: { accountId } });
  const tx = await db.cashFlowTransaction.create({ data: { ...data, accountId, order: count } });
  // Fire-and-forget sync — don't block the response
  syncCashflowMetrics(orgId).catch(console.error);
  return tx;
}

/**
 * Moves money between two accounts, exactly like the app's "Transferir":
 * two linked isTransfer rows sharing a transferGroupId.
 * Returns null when the transfer's month is closed.
 */
export async function createTransfer(
  orgId: string,
  input: { from: CashFlowAccount; to: CashFlowAccount; amount: number; date: Date; concept: string | null },
): Promise<{ transferGroupId: string; out: CashFlowTransaction; in: CashFlowTransaction } | null> {
  const { from, to, amount, date, concept } = input;
  if (await isDateClosed(orgId, date)) return null;

  const transferGroupId = `tr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const [fromCount, toCount] = await Promise.all([
    db.cashFlowTransaction.count({ where: { accountId: from.id } }),
    db.cashFlowTransaction.count({ where: { accountId: to.id } }),
  ]);

  const [out, inn] = await db.$transaction([
    db.cashFlowTransaction.create({
      data: {
        accountId: from.id,
        date,
        movementType: `Transferencia → ${to.name}`,
        withdrawal: amount,
        concept,
        isTransfer: true,
        transferGroupId,
        order: fromCount,
      },
    }),
    db.cashFlowTransaction.create({
      data: {
        accountId: to.id,
        date,
        movementType: `Transferencia ← ${from.name}`,
        deposit: amount,
        concept,
        isTransfer: true,
        transferGroupId,
        order: toCount,
      },
    }),
  ]);

  syncCashflowMetrics(orgId).catch(console.error);
  return { transferGroupId, out, in: inn };
}
