import { NextRequest, NextResponse } from "next/server";
import { db } from "@/server/db";
import { accountBalances } from "@/server/services/cashflow/ledger";
import { financeAuth } from "../_shared";

export const dynamic = "force-dynamic";

// GET /api/v1/finance/accounts — the org's active Finanzas accounts (the tabs in
// Flujo de efectivo), in the app's order, with their current balance.
export async function GET(req: NextRequest) {
  const auth = await financeAuth(req);
  if (auth instanceof NextResponse) return auth;

  const accounts = await db.cashFlowAccount.findMany({
    where: { organizationId: auth.organizationId, isActive: true },
    orderBy: { order: "asc" },
  });
  const balances = await accountBalances(accounts);

  return NextResponse.json({
    count: accounts.length,
    accounts: accounts.map((a) => ({
      id: a.id,
      name: a.name,
      bank: a.bankName,
      account_number: a.accountNumber,
      opening_balance: a.openingBalance,
      balance: Math.round((balances.get(a.id) ?? a.openingBalance) * 100) / 100,
    })),
  });
}
