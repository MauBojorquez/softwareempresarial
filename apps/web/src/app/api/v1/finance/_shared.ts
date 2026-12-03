import { NextRequest, NextResponse } from "next/server";
import type { CashFlowTransaction } from "@prisma/client";
import { db } from "@/server/db";
import { authenticateApiKey } from "@/lib/api-key-auth";
import { fechaMX, isValidDate, parseFechaMX } from "@/lib/day";

/** API-key auth for /api/v1/finance/* (own rate-limit bucket). */
export function financeAuth(req: NextRequest) {
  return authenticateApiKey(req, { bucket: "api-finance", limit: 240, windowMs: 60_000 });
}

/** JSON error with a stable machine code next to the human message. */
export function apiError(status: number, code: string, error: string, extra?: Record<string, unknown>) {
  return NextResponse.json({ error, code, ...extra }, { status });
}

/** Parses a JSON object body, or returns the 400 to send back. */
export async function readJsonObject(req: NextRequest): Promise<Record<string, unknown> | NextResponse> {
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return apiError(400, "invalid_body", "El cuerpo debe ser un objeto JSON.");
  }
  return body as Record<string, unknown>;
}

/** Strict "YYYY-MM" with a real month. */
export function isMonth(v: unknown): v is string {
  return typeof v === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(v);
}

/** Strict calendar date "YYYY-MM-DD" (rejects 2026-02-30) → that day at Mexico noon. */
export function parseDay(v: unknown): Date | null {
  if (typeof v !== "string" || !isValidDate(v)) return null;
  const [y, m, d] = v.split("-").map(Number);
  const probe = new Date(Date.UTC(y, m - 1, d));
  if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) return null;
  return parseFechaMX(v);
}

/**
 * Money amount: a number or numeric string, finite, rounded to cents.
 * `undefined`/`null`/"" → null (absent). Returns "invalid" for anything else.
 */
export function parseMoney(v: unknown): number | null | "invalid" {
  if (v === undefined || v === null || (typeof v === "string" && !v.trim())) return null;
  if (typeof v !== "number" && typeof v !== "string") return "invalid";
  const n = Number(v);
  if (!Number.isFinite(n) || Math.abs(n) >= 1e12) return "invalid";
  return Math.round(n * 100) / 100;
}

/** Optional trimmed text field (max length), "" → null. */
export function optText(v: unknown, max = 500): string | null | "invalid" {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" && typeof v !== "number") return "invalid";
  const s = String(v).trim();
  return s ? s.slice(0, max) : null;
}

/** A movement as the API returns it (snake_case, date as "YYYY-MM-DD" in Mexico). */
export function shapeMovement(t: CashFlowTransaction & { balance?: number }) {
  return {
    id: t.id,
    account_id: t.accountId,
    date: fechaMX(t.date),
    category: t.movementType,
    concept: t.concept,
    deposit: t.deposit,
    withdrawal: t.withdrawal,
    ...(t.balance !== undefined ? { balance: Math.round(t.balance * 100) / 100 } : {}),
    is_transfer: t.isTransfer,
    transfer_group_id: t.transferGroupId,
    provider: t.provider,
    reference: t.reference,
    bank_reference: t.bankReference,
    notes: t.notes,
    classification: {
      income: (t.incomeCategories as Record<string, number> | null) ?? null,
      expense: (t.expenseCategories as Record<string, number> | null) ?? null,
    },
    created_at: t.createdAt,
  };
}

/**
 * Movement categories in use in Finanzas: the "Tipo de movimiento" values of
 * the org's regular (non-transfer) rows, with how often each is used. Variants
 * that differ only in case/spaces count as one, keeping the most used spelling.
 */
export async function categoriesInUse(orgId: string) {
  const groups = await db.cashFlowTransaction.groupBy({
    by: ["movementType"],
    where: { account: { organizationId: orgId }, isTransfer: false, movementType: { not: null } },
    _count: { _all: true },
  });
  const byKey = new Map<string, { name: string; uses: number; best: number }>();
  for (const g of groups) {
    const name = (g.movementType ?? "").trim();
    if (!name) continue;
    const key = categoryKey(name);
    const cur = byKey.get(key);
    const n = g._count._all;
    if (!cur) byKey.set(key, { name, uses: n, best: n });
    else {
      cur.uses += n;
      if (n > cur.best) Object.assign(cur, { name, best: n });
    }
  }
  return Array.from(byKey.values())
    .map(({ name, uses }) => ({ name, uses }))
    .sort((a, b) => b.uses - a.uses || a.name.localeCompare(b.name, "es"));
}

export function categoryKey(name: string) {
  return name.trim().replace(/\s+/g, " ").toLocaleLowerCase("es");
}
