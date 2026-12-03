import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/server/db";
import { parseFechaMX } from "@/lib/day";
import { GET as accountsGET } from "@/app/api/v1/finance/accounts/route";
import { GET as categoriesGET } from "@/app/api/v1/finance/categories/route";
import { GET as monthsGET } from "@/app/api/v1/finance/months/route";
import { GET as movementsGET, POST as movementsPOST } from "@/app/api/v1/finance/movements/route";
import { POST as transfersPOST } from "@/app/api/v1/finance/transfers/route";
import { json, req, resetDb, seedOrgs } from "./helpers";

let orgId: string;
let otherOrgId: string;
let nu: string; // "Nu Mau"
let didi: string; // "DIDI CARD MAU"
let foreign: string; // account of another org

async function addTx(accountId: string, fecha: string, data: Record<string, unknown>) {
  const count = await db.cashFlowTransaction.count({ where: { accountId } });
  return db.cashFlowTransaction.create({ data: { accountId, date: parseFechaMX(fecha)!, order: count, ...data } });
}

beforeEach(async () => {
  await resetDb();
  const { org, other } = await seedOrgs();
  orgId = org.id;
  otherOrgId = other.id;
  nu = (await db.cashFlowAccount.create({
    data: { organizationId: orgId, name: "Nu Mau", bankName: "Nu", accountNumber: "1234", openingBalance: 1000, order: 0 },
  })).id;
  didi = (await db.cashFlowAccount.create({
    data: { organizationId: orgId, name: "DIDI CARD MAU", bankName: "DiDi", openingBalance: 0, order: 1 },
  })).id;
  await db.cashFlowAccount.create({ data: { organizationId: orgId, name: "Banco borrado", isActive: false, order: 2 } });
  foreign = (await db.cashFlowAccount.create({ data: { organizationId: otherOrgId, name: "Ajena", order: 0 } })).id;
  await db.cashFlowCategory.createMany({
    data: [
      { organizationId: orgId, code: "MK", name: "Marketing", type: "both", order: 0 },
      { organizationId: orgId, code: "VT", name: "Ventas", type: "income", order: 1 },
    ],
  });
  // History: September closed, October open.
  await db.cashFlowSettings.create({ data: { organizationId: orgId, closedThroughMes: "2026-09" } });
  await addTx(nu, "2026-09-10", { movementType: "Egreso", concept: "Renta", withdrawal: 200 });
  await addTx(nu, "2026-10-02", { movementType: "Servicio Mensual", concept: "Cliente A", deposit: 500 });
  await addTx(nu, "2026-10-05", { movementType: "egreso ", concept: "Luz", withdrawal: 50 });
  await addTx(foreign, "2026-10-01", { movementType: "Secreta", deposit: 9 });
});

describe("auth", () => {
  it("401 sin API key", async () => {
    const r = await json(await accountsGET(req("/api/v1/finance/accounts", { key: null })));
    expect(r.status).toBe(401);
    expect(r.body.error).toMatch(/API key/);
  });
  it("401 con API key inválida", async () => {
    const r = await json(await accountsGET(req("/api/v1/finance/accounts", { key: "mp_nope" })));
    expect(r.status).toBe(401);
  });
});

describe("GET /api/v1/finance/accounts", () => {
  it("lista solo las cuentas activas de su organización con saldo", async () => {
    const r = await json(await accountsGET(req("/api/v1/finance/accounts")));
    expect(r.status).toBe(200);
    expect(r.body.accounts.map((a: { name: string }) => a.name)).toEqual(["Nu Mau", "DIDI CARD MAU"]);
    expect(r.body.accounts[0]).toMatchObject({ id: nu, bank: "Nu", account_number: "1234", balance: 1250 });
  });
});

describe("GET /api/v1/finance/categories", () => {
  it("regresa los tipos de movimiento en uso, sin duplicados por mayúsculas ni transferencias", async () => {
    await transfersPOST(req("/api/v1/finance/transfers", {
      method: "POST",
      body: { from_account_id: nu, to_account_id: didi, amount: 10, date: "2026-10-06" },
    }));
    const r = await json(await categoriesGET(req("/api/v1/finance/categories")));
    expect(r.status).toBe(200);
    const names = r.body.categories.map((c: { name: string }) => c.name);
    expect(names).toEqual(expect.arrayContaining(["Egreso", "Servicio Mensual"]));
    expect(names).toHaveLength(2);
    expect(names).not.toContain("Secreta");
    expect(r.body.categories.find((c: { name: string }) => c.name === "Egreso").uses).toBe(2);
    expect(r.body.classification_columns).toEqual([
      { code: "MK", name: "Marketing", type: "both" },
      { code: "VT", name: "Ventas", type: "income" },
    ]);
  });
});

describe("GET /api/v1/finance/months", () => {
  it("dice si el mes está abierto o cerrado", async () => {
    const closed = await json(await monthsGET(req("/api/v1/finance/months?month=2026-09")));
    expect(closed.body).toEqual({ month: "2026-09", status: "closed", closed_through: "2026-09" });
    const open = await json(await monthsGET(req("/api/v1/finance/months?month=2026-10")));
    expect(open.body.status).toBe("open");
  });
  it("400 con mes inválido", async () => {
    const r = await json(await monthsGET(req("/api/v1/finance/months?month=2026-13")));
    expect(r.status).toBe(400);
    expect(r.body.code).toBe("invalid_month");
  });
});

describe("GET /api/v1/finance/movements", () => {
  it("regresa los movimientos del mes con saldo corrido", async () => {
    const r = await json(await movementsGET(req(`/api/v1/finance/movements?account_id=${nu}&month=2026-10`)));
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ month: "2026-10", month_status: "open", opening_balance: 800, closing_balance: 1250, count: 2 });
    expect(r.body.movements.map((m: { balance: number }) => m.balance)).toEqual([1300, 1250]);
    expect(r.body.movements[0]).toMatchObject({ date: "2026-10-02", category: "Servicio Mensual", deposit: 500 });
  });
  it("400 sin account_id y 404 con cuenta de otra organización", async () => {
    expect((await movementsGET(req("/api/v1/finance/movements?month=2026-10"))).status).toBe(400);
    const r = await json(await movementsGET(req(`/api/v1/finance/movements?account_id=${foreign}&month=2026-10`)));
    expect(r.status).toBe(404);
    expect(r.body.code).toBe("account_not_found");
  });
});

describe("POST /api/v1/finance/movements", () => {
  const post = (body: unknown) => movementsPOST(req("/api/v1/finance/movements", { method: "POST", body }));

  it("registra un depósito y la plataforma calcula el saldo", async () => {
    const r = await json(await post({
      account_id: nu, date: "2026-10-20", category: "servicio mensual", concept: "Cliente B", deposit: "1500.50",
    }));
    expect(r.status).toBe(201);
    expect(r.body.movement).toMatchObject({
      date: "2026-10-20", category: "Servicio Mensual", concept: "Cliente B", deposit: 1500.5, withdrawal: null,
      balance: 2750.5, is_transfer: false,
    });
    expect(r.body.month_closing_balance).toBe(2750.5);
    const list = await json(await movementsGET(req(`/api/v1/finance/movements?account_id=${nu}&month=2026-10`)));
    expect(list.body.count).toBe(3);
  });

  it("registra un retiro con columna de clasificación", async () => {
    const r = await json(await post({
      account_id: nu, date: "2026-10-21", category: "Egreso", concept: "Ads", withdrawal: 300, classification_code: "mk",
    }));
    expect(r.status).toBe(201);
    expect(r.body.movement).toMatchObject({ withdrawal: 300, balance: 950, classification: { income: null, expense: { MK: 300 } } });
  });

  it("valida campos con errores claros", async () => {
    const cases: [unknown, string][] = [
      ["no-json", "invalid_body"],
      [{ date: "2026-10-01", category: "Egreso", deposit: 1 }, "account_id_required"],
      [{ account_id: nu, date: "2026-02-30", category: "Egreso", deposit: 1 }, "invalid_date"],
      [{ account_id: nu, category: "Egreso", deposit: 1 }, "invalid_date"],
      [{ account_id: nu, date: "2026-10-01", category: "Egreso" }, "one_amount_required"],
      [{ account_id: nu, date: "2026-10-01", category: "Egreso", deposit: 1, withdrawal: 2 }, "one_amount_required"],
      [{ account_id: nu, date: "2026-10-01", category: "Egreso", deposit: -5 }, "negative_amount"],
      [{ account_id: nu, date: "2026-10-01", category: "Egreso", deposit: "abc" }, "invalid_deposit"],
      [{ account_id: nu, date: "2026-10-01", deposit: 1 }, "category_required"],
      [{ account_id: nu, date: "2026-10-01", category: "Egreso", deposit: 1, classification_code: "ZZ" }, "invalid_classification_code"],
      // VT is income-only: it can't classify a withdrawal.
      [{ account_id: nu, date: "2026-10-01", category: "Egreso", withdrawal: 1, classification_code: "VT" }, "invalid_classification_code"],
    ];
    for (const [body, code] of cases) {
      const r = await json(await post(body));
      expect(r.status, code).toBe(400);
      expect(r.body.code).toBe(code);
      expect(typeof r.body.error).toBe("string");
    }
    expect(await db.cashFlowTransaction.count({ where: { accountId: nu } })).toBe(3);
  });

  it("categoría desconocida: 400 con la lista válida, o se crea con new_category", async () => {
    const bad = await json(await post({ account_id: nu, date: "2026-10-01", category: "Intereses", deposit: 3 }));
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe("unknown_category");
    expect(bad.body.valid_categories).toEqual(expect.arrayContaining(["Egreso", "Servicio Mensual"]));
    const ok = await json(await post({ account_id: nu, date: "2026-10-01", category: "Intereses", deposit: 3, new_category: true }));
    expect(ok.status).toBe(201);
    expect(ok.body.new_category).toBe(true);
    expect(ok.body.movement.category).toBe("Intereses");
  });

  it("409 si el mes está cerrado y no escribe nada", async () => {
    const r = await json(await post({ account_id: nu, date: "2026-09-15", category: "Egreso", withdrawal: 10 }));
    expect(r.status).toBe(409);
    expect(r.body).toMatchObject({ code: "month_closed", month: "2026-09" });
    expect(await db.cashFlowTransaction.count({ where: { accountId: nu } })).toBe(3);
  });

  it("404 con cuenta de otra organización o inactiva", async () => {
    const r = await json(await post({ account_id: foreign, date: "2026-10-01", category: "Egreso", deposit: 1 }));
    expect(r.status).toBe(404);
    expect(await db.cashFlowTransaction.count({ where: { accountId: foreign } })).toBe(1);
  });

  it("409 si el bank_reference ya existe en la cuenta", async () => {
    const body = { account_id: nu, date: "2026-10-22", category: "Egreso", withdrawal: 5, bank_reference: "NU-778" };
    expect((await post(body)).status).toBe(201);
    const dup = await json(await post(body));
    expect(dup.status).toBe(409);
    expect(dup.body.code).toBe("duplicate");
    expect(dup.body.movement.bank_reference).toBe("NU-778");
  });

  it("la API key de otra organización no ve ni escribe en esta", async () => {
    const r = await json(await movementsPOST(req("/api/v1/finance/movements", {
      method: "POST", key: "mp_other_key", body: { account_id: nu, date: "2026-10-01", category: "Secreta", deposit: 1 },
    })));
    expect(r.status).toBe(404);
  });
});

describe("POST /api/v1/finance/transfers", () => {
  const post = (body: unknown) => transfersPOST(req("/api/v1/finance/transfers", { method: "POST", body }));

  it("igual que el botón Transferir: dos filas ligadas que no cuentan como ingreso ni gasto", async () => {
    const r = await json(await post({ from_account_id: nu, to_account_id: didi, amount: 400, date: "2026-10-10" }));
    expect(r.status).toBe(201);
    expect(r.body.transfer_group_id).toMatch(/^tr_/);
    expect(r.body.from).toMatchObject({ withdrawal: 400, is_transfer: true, concept: "Transferencia", category: "Transferencia → DIDI CARD MAU" });
    expect(r.body.to).toMatchObject({ deposit: 400, is_transfer: true, category: "Transferencia ← Nu Mau" });
    const rows = await db.cashFlowTransaction.findMany({ where: { transferGroupId: r.body.transfer_group_id } });
    expect(rows).toHaveLength(2);
    const accounts = await json(await accountsGET(req("/api/v1/finance/accounts")));
    expect(accounts.body.accounts.map((a: { balance: number }) => a.balance)).toEqual([850, 400]);
  });

  it("usa el concepto enviado", async () => {
    const r = await json(await post({ from_account_id: didi, to_account_id: nu, amount: 1, date: "2026-10-11", concept: "Pago de TDC" }));
    expect(r.body.from.concept).toBe("Pago de TDC");
  });

  it("valida campos y mes cerrado", async () => {
    const cases: [unknown, number, string][] = [
      [{ to_account_id: didi, amount: 1, date: "2026-10-01" }, 400, "accounts_required"],
      [{ from_account_id: nu, to_account_id: nu, amount: 1, date: "2026-10-01" }, 400, "same_account"],
      [{ from_account_id: nu, to_account_id: didi, amount: 0, date: "2026-10-01" }, 400, "invalid_amount"],
      [{ from_account_id: nu, to_account_id: didi, amount: 5, date: "10/01/2026" }, 400, "invalid_date"],
      [{ from_account_id: nu, to_account_id: foreign, amount: 5, date: "2026-10-01" }, 404, "account_not_found"],
      [{ from_account_id: nu, to_account_id: didi, amount: 5, date: "2026-09-30" }, 409, "month_closed"],
    ];
    for (const [body, status, code] of cases) {
      const r = await json(await post(body));
      expect(r.status, code).toBe(status);
      expect(r.body.code).toBe(code);
    }
    expect(await db.cashFlowTransaction.count({ where: { isTransfer: true } })).toBe(0);
  });
});
