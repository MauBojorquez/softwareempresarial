import { NextRequest, NextResponse } from "next/server";
import { db } from "@/server/db";
import { currentMonthMX, mesMX } from "@/lib/day";
import {
  accountMonth,
  createMovement,
  findAccount,
  isDateClosed,
  isMonthClosed,
} from "@/server/services/cashflow/ledger";
import {
  apiError,
  categoriesInUse,
  categoryKey,
  financeAuth,
  isMonth,
  optText,
  parseDay,
  parseMoney,
  readJsonObject,
  shapeMovement,
} from "../_shared";

export const dynamic = "force-dynamic";

const round2 = (n: number) => Math.round(n * 100) / 100;

// GET /api/v1/finance/movements?account_id=…&month=YYYY-MM
// One account's movements in a month with the running balance, exactly as the
// account tab shows them. Use it to avoid registering a movement twice.
export async function GET(req: NextRequest) {
  const auth = await financeAuth(req);
  if (auth instanceof NextResponse) return auth;

  const accountId = req.nextUrl.searchParams.get("account_id");
  if (!accountId) return apiError(400, "account_id_required", "Falta account_id.");
  const month = req.nextUrl.searchParams.get("month") || currentMonthMX();
  if (!isMonth(month)) return apiError(400, "invalid_month", "month debe tener el formato YYYY-MM.");

  const account = await findAccount(auth.organizationId, accountId, { activeOnly: true });
  if (!account) return apiError(404, "account_not_found", "La cuenta no existe en tu organización.");

  const { saldoInicial, rows, saldoFinal, closedThroughMes } = await accountMonth(account, month);
  return NextResponse.json({
    account: { id: account.id, name: account.name, bank: account.bankName },
    month,
    month_status: isMonthClosed(month, closedThroughMes) ? "closed" : "open",
    opening_balance: round2(saldoInicial),
    closing_balance: round2(saldoFinal),
    count: rows.length,
    movements: rows.map(shapeMovement),
  });
}

// POST /api/v1/finance/movements — adds one movement to an account, like adding
// a row by hand: the platform places it in its month and computes the balance.
export async function POST(req: NextRequest) {
  const auth = await financeAuth(req);
  if (auth instanceof NextResponse) return auth;
  const orgId = auth.organizationId;

  const body = await readJsonObject(req);
  if (body instanceof NextResponse) return body;

  const accountId = typeof body.account_id === "string" ? body.account_id.trim() : "";
  if (!accountId) return apiError(400, "account_id_required", "Falta account_id.");

  const date = parseDay(body.date);
  if (!date) return apiError(400, "invalid_date", "date es obligatorio y debe ser una fecha real YYYY-MM-DD.");

  const deposit = parseMoney(body.deposit);
  const withdrawal = parseMoney(body.withdrawal);
  if (deposit === "invalid") return apiError(400, "invalid_deposit", "deposit debe ser un número.");
  if (withdrawal === "invalid") return apiError(400, "invalid_withdrawal", "withdrawal debe ser un número.");
  if ((deposit ?? 0) < 0 || (withdrawal ?? 0) < 0) {
    return apiError(400, "negative_amount", "deposit y withdrawal deben ser positivos.");
  }
  const hasDeposit = (deposit ?? 0) > 0;
  const hasWithdrawal = (withdrawal ?? 0) > 0;
  if (hasDeposit === hasWithdrawal) {
    return apiError(400, "one_amount_required", "Manda deposit o withdrawal (uno de los dos, mayor a 0).");
  }

  const concept = optText(body.concept);
  const provider = optText(body.provider);
  const reference = optText(body.reference);
  const bankReference = optText(body.bank_reference);
  const notes = optText(body.notes, 5000);
  for (const [field, v] of [
    ["concept", concept],
    ["provider", provider],
    ["reference", reference],
    ["bank_reference", bankReference],
    ["notes", notes],
  ] as const) {
    if (v === "invalid") return apiError(400, `invalid_${field}`, `${field} debe ser texto.`);
  }

  if (typeof body.category !== "string" || !body.category.trim()) {
    return apiError(400, "category_required", "Falta category (consulta GET /api/v1/finance/categories).");
  }

  const account = await findAccount(orgId, accountId, { activeOnly: true });
  if (!account) return apiError(404, "account_not_found", "La cuenta no existe en tu organización.");

  // Category = "Tipo de movimiento" of the ledger. Must be one already in use
  // (case/spaces ignored, stored with its usual spelling) unless new_category.
  const known = await categoriesInUse(orgId);
  const match = known.find((c) => categoryKey(c.name) === categoryKey(body.category as string));
  if (!match && body.new_category !== true) {
    return apiError(
      400,
      "unknown_category",
      `La categoría "${body.category}" no existe en Finanzas. Usa una de la lista o manda new_category: true para crearla.`,
      { valid_categories: known.map((c) => c.name) },
    );
  }
  const category = match?.name ?? (body.category as string).trim().replace(/\s+/g, " ").slice(0, 100);

  // Optional classification column (income/expense split by code).
  let incomeCategories: Record<string, number> | undefined;
  let expenseCategories: Record<string, number> | undefined;
  if (body.classification_code !== undefined && body.classification_code !== null && body.classification_code !== "") {
    if (typeof body.classification_code !== "string") {
      return apiError(400, "invalid_classification_code", "classification_code debe ser texto.");
    }
    const code = body.classification_code.trim().toUpperCase();
    const col = await db.cashFlowCategory.findFirst({ where: { organizationId: orgId, code, isActive: true } });
    const fits = col && (col.type === "both" || col.type === (hasDeposit ? "income" : "expense"));
    if (!col || !fits) {
      return apiError(
        400,
        "invalid_classification_code",
        `classification_code "${code}" no existe o no aplica a un ${hasDeposit ? "depósito" : "retiro"}.`,
      );
    }
    if (hasDeposit) incomeCategories = { [code]: deposit as number };
    else expenseCategories = { [code]: withdrawal as number };
  }

  const month = mesMX(date);
  if (await isDateClosed(orgId, date)) {
    return apiError(409, "month_closed", `El mes ${month} está cerrado en Finanzas; solo se puede reabrir desde la app.`, {
      month,
    });
  }

  // Same bank reference already registered in this account → duplicate.
  if (bankReference) {
    const dup = await db.cashFlowTransaction.findFirst({ where: { accountId: account.id, bankReference } });
    if (dup) {
      return apiError(409, "duplicate", "Ya existe un movimiento con ese bank_reference en esta cuenta.", {
        movement: shapeMovement(dup),
      });
    }
  }

  const tx = await createMovement(orgId, account.id, {
    date,
    movementType: category,
    concept,
    deposit: hasDeposit ? deposit : null,
    withdrawal: hasWithdrawal ? withdrawal : null,
    provider,
    reference,
    bankReference,
    notes,
    ...(incomeCategories ? { incomeCategories } : {}),
    ...(expenseCategories ? { expenseCategories } : {}),
  });
  if (!tx) {
    // Closed between the check and the insert.
    return apiError(409, "month_closed", `El mes ${month} está cerrado en Finanzas; solo se puede reabrir desde la app.`, {
      month,
    });
  }

  const ledger = await accountMonth(account, month);
  const row = ledger.rows.find((r) => r.id === tx.id);
  return NextResponse.json(
    {
      movement: shapeMovement(row ?? tx),
      month,
      month_closing_balance: round2(ledger.saldoFinal),
      new_category: !match,
    },
    { status: 201 },
  );
}
