import { NextRequest, NextResponse } from "next/server";
import { mesMX } from "@/lib/day";
import { createTransfer, findAccount, isDateClosed } from "@/server/services/cashflow/ledger";
import { apiError, financeAuth, optText, parseDay, parseMoney, readJsonObject, shapeMovement } from "../_shared";

export const dynamic = "force-dynamic";

// POST /api/v1/finance/transfers — same as the app's "Transferir" button: a
// withdrawal in the origin and a deposit in the destination, linked by
// transfer_group_id and flagged as transfer, so it moves balance without
// counting as income or expense of the month.
export async function POST(req: NextRequest) {
  const auth = await financeAuth(req);
  if (auth instanceof NextResponse) return auth;
  const orgId = auth.organizationId;

  const body = await readJsonObject(req);
  if (body instanceof NextResponse) return body;

  const fromId = typeof body.from_account_id === "string" ? body.from_account_id.trim() : "";
  const toId = typeof body.to_account_id === "string" ? body.to_account_id.trim() : "";
  if (!fromId || !toId) {
    return apiError(400, "accounts_required", "Faltan from_account_id y/o to_account_id.");
  }
  if (fromId === toId) {
    return apiError(400, "same_account", "La cuenta origen y destino deben ser distintas.");
  }

  const amount = parseMoney(body.amount);
  if (amount === "invalid" || amount === null || amount <= 0) {
    return apiError(400, "invalid_amount", "amount es obligatorio y debe ser mayor a 0.");
  }

  const date = parseDay(body.date);
  if (!date) return apiError(400, "invalid_date", "date es obligatorio y debe ser una fecha real YYYY-MM-DD.");

  const concept = optText(body.concept);
  if (concept === "invalid") return apiError(400, "invalid_concept", "concept debe ser texto.");

  const [from, to] = await Promise.all([
    findAccount(orgId, fromId, { activeOnly: true }),
    findAccount(orgId, toId, { activeOnly: true }),
  ]);
  if (!from || !to) {
    return apiError(404, "account_not_found", `No existe en tu organización la cuenta ${!from ? "origen" : "destino"}.`);
  }

  const month = mesMX(date);
  const closedMsg = `El mes ${month} está cerrado en Finanzas; solo se puede reabrir desde la app.`;
  if (await isDateClosed(orgId, date)) return apiError(409, "month_closed", closedMsg, { month });

  const created = await createTransfer(orgId, { from, to, amount, date, concept: concept ?? "Transferencia" });
  if (!created) return apiError(409, "month_closed", closedMsg, { month });

  return NextResponse.json(
    {
      transfer_group_id: created.transferGroupId,
      date: shapeMovement(created.out).date,
      amount,
      from: shapeMovement(created.out),
      to: shapeMovement(created.in),
    },
    { status: 201 },
  );
}
