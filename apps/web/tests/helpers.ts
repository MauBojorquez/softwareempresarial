import { NextRequest } from "next/server";
import { db } from "@/server/db";

/** Empties every table the tests touch (test database only). */
export async function resetDb() {
  await db.$executeRawUnsafe(`
    TRUNCATE "CashFlowTransaction", "CashFlowAccount", "CashFlowCategory", "CashFlowSettings",
      "Payment", "Receivable", "CobranzaRollover", "Cliente", "ApiKey", "Metric",
      "MonthlyTarget", "VendorTarget", "Membership", "Organization", "User" CASCADE`);
}

/** An org with an API key, plus a second org (to check isolation). */
export async function seedOrgs() {
  const owner = await db.user.create({ data: { email: "mau@test.mx", name: "Mau" } });
  const org = await db.organization.create({ data: { name: "Stratium", ownerId: owner.id } });
  const other = await db.organization.create({ data: { name: "Otra", ownerId: owner.id } });
  await db.apiKey.create({ data: { name: "test", key: "mp_test_key", userId: owner.id, organizationId: org.id } });
  await db.apiKey.create({ data: { name: "otra", key: "mp_other_key", userId: owner.id, organizationId: other.id } });
  return { owner, org, other };
}

export function req(
  path: string,
  opts: { method?: string; body?: unknown; key?: string | null } = {},
): NextRequest {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (opts.key !== null) headers.authorization = `Bearer ${opts.key ?? "mp_test_key"}`;
  return new NextRequest(new URL(path, "http://localhost"), {
    method: opts.method ?? "GET",
    headers,
    body: opts.body === undefined ? undefined : typeof opts.body === "string" ? opts.body : JSON.stringify(opts.body),
  });
}

export async function json(res: Response) {
  return { status: res.status, body: await res.json() };
}
