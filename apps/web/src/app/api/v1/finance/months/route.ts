import { NextRequest, NextResponse } from "next/server";
import { currentMonthMX } from "@/lib/day";
import { closedThroughMes, isMonthClosed } from "@/server/services/cashflow/ledger";
import { apiError, financeAuth, isMonth } from "../_shared";

export const dynamic = "force-dynamic";

// GET /api/v1/finance/months?month=YYYY-MM (default: current month in Mexico).
// Read-only: months are closed and reopened only from the app.
export async function GET(req: NextRequest) {
  const auth = await financeAuth(req);
  if (auth instanceof NextResponse) return auth;

  const month = req.nextUrl.searchParams.get("month") || currentMonthMX();
  if (!isMonth(month)) return apiError(400, "invalid_month", "month debe tener el formato YYYY-MM.");

  const closedThrough = await closedThroughMes(auth.organizationId);
  return NextResponse.json({
    month,
    status: isMonthClosed(month, closedThrough) ? "closed" : "open",
    closed_through: closedThrough,
  });
}
