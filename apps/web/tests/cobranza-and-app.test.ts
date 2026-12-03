import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";
import { db } from "@/server/db";
import { currentMonthMX, parseFechaMX, shiftMonth } from "@/lib/day";
import { GET as cobranzaGET } from "@/app/api/v1/cobranza/route";
import { GET as clientesGET } from "@/app/api/v1/clientes/route";
import { json, req, resetDb, seedOrgs } from "./helpers";

// The app routes use the session; stand in for a signed-in Dirección user.
const session = vi.hoisted(() => ({ orgId: "" }));
vi.mock("@/lib/access", async (orig) => ({
  ...(await orig<typeof import("@/lib/access")>()),
  requireAccess: async () =>
    session.orgId ? { orgId: session.orgId, userId: "u", jobRole: "DIRECCION" } : NextResponse.json({ error: "No autorizado" }, { status: 401 }),
}));

const appTx = await import("@/app/api/cashflow/accounts/[id]/transactions/route");
const appTransfers = await import("@/app/api/cashflow/transfers/route");
const appReceivables = await import("@/app/api/receivables/route");

let orgId: string;
let otherOrgId: string;

beforeEach(async () => {
  await resetDb();
  const { org, other } = await seedOrgs();
  orgId = org.id;
  otherOrgId = other.id;
  session.orgId = orgId;
});

describe("GET /api/v1/cobranza", () => {
  const mes = currentMonthMX();
  const prev = shiftMonth(mes, -1);

  beforeEach(async () => {
    const acme = await db.cliente.create({ data: { organizationId: orgId, nombre: "Acme", montoMensual: 10000 } });
    await db.receivable.createMany({
      data: [
        { organizationId: orgId, clienteId: acme.id, tipo: "UNICA", amount: 10000, issueDate: parseFechaMX(`${mes}-01`)! },
        { organizationId: orgId, clienteManual: "Beto", tipo: "UNICA", amount: 2000, issueDate: parseFechaMX(`${mes}-02`)!, pagado: true },
        { organizationId: orgId, clienteId: acme.id, tipo: "UNICA", amount: 5000, issueDate: parseFechaMX(`${prev}-03`)! },
        { organizationId: otherOrgId, clienteManual: "Ajeno", tipo: "UNICA", amount: 1, issueDate: parseFechaMX(`${mes}-01`)! },
      ],
    });
  });

  it("regresa facturas del mes, pendientes anteriores y cuánto debe cada cliente", async () => {
    const r = await json(await cobranzaGET(req(`/api/v1/cobranza?month=${mes}`)));
    expect(r.status).toBe(200);
    expect(r.body.invoices).toHaveLength(2);
    expect(r.body.previous_unpaid).toHaveLength(1);
    expect(r.body.totals).toMatchObject({ cobrado: 2000, por_cobrar: 10000 });
    expect(r.body.por_cliente).toEqual([{ cliente_id: expect.any(String), cliente: "Acme", por_cobrar: 15000, facturas: 2 }]);
    expect(JSON.stringify(r.body)).not.toContain("Ajeno");
  });

  it("filtra por estatus y valida parámetros", async () => {
    const r = await json(await cobranzaGET(req(`/api/v1/cobranza?month=${mes}&status=PAGADA`)));
    expect(r.body.invoices.map((i: { cliente: string }) => i.cliente)).toEqual(["Beto"]);
    expect((await cobranzaGET(req("/api/v1/cobranza?status=XX"))).status).toBe(400);
    expect((await cobranzaGET(req("/api/v1/cobranza?month=2026-1"))).status).toBe(400);
    expect((await cobranzaGET(req("/api/v1/cobranza", { key: null }))).status).toBe(401);
  });

  it("es lo mismo que muestra la app", async () => {
    const api = await json(await cobranzaGET(req(`/api/v1/cobranza?month=${mes}`)));
    const app = await json(await appReceivables.GET(req(`/api/receivables?mes=${mes}`)));
    expect(app.body.totals.porCobrar).toBe(api.body.totals.por_cobrar);
    expect(app.body.receivables.map((r: { id: string }) => r.id).sort()).toEqual(
      api.body.invoices.map((r: { id: string }) => r.id).sort(),
    );
  });

  it("GET /api/v1/clientes sigue funcionando para ligar depósitos", async () => {
    const r = await json(await clientesGET(req("/api/v1/clientes")));
    expect(r.body.clientes.map((c: { nombre: string }) => c.nombre)).toEqual(["Acme"]);
  });
});

describe("la app conserva su comportamiento (Finanzas)", () => {
  let a: string;
  let b: string;
  beforeEach(async () => {
    a = (await db.cashFlowAccount.create({ data: { organizationId: orgId, name: "A", openingBalance: 100 } })).id;
    b = (await db.cashFlowAccount.create({ data: { organizationId: orgId, name: "B", order: 1 } })).id;
    await db.cashFlowSettings.create({ data: { organizationId: orgId, closedThroughMes: "2026-09" } });
  });

  it("Agregar fila: 200 con la fila; 403 en mes cerrado", async () => {
    const ok = await json(await appTx.POST(req(`/api/cashflow/accounts/${a}/transactions`, { method: "POST", body: { date: "2026-10-03", deposit: 50 } }), { params: { id: a } }));
    expect(ok.status).toBe(200);
    expect(ok.body.transaction).toMatchObject({ deposit: 50, order: 0 });
    const closed = await json(await appTx.POST(req(`/api/cashflow/accounts/${a}/transactions`, { method: "POST", body: { date: "2026-09-03", deposit: 50 } }), { params: { id: a } }));
    expect(closed).toEqual({ status: 403, body: { error: "Ese mes está cerrado" } });
  });

  it("lista del mes con saldo corrido, igual que antes", async () => {
    await appTx.POST(req("/x", { method: "POST", body: { date: "2026-10-03", deposit: 50 } }), { params: { id: a } });
    await appTx.POST(req("/x", { method: "POST", body: { date: "2026-10-04", withdrawal: 20 } }), { params: { id: a } });
    const r = await json(await appTx.GET(req(`/api/cashflow/accounts/${a}/transactions?mes=2026-10`), { params: { id: a } }));
    expect(r.body).toMatchObject({ mes: "2026-10", saldoInicial: 100, saldoFinal: 130, closedThroughMes: "2026-09" });
    expect(r.body.transactions.map((t: { balance: number }) => t.balance)).toEqual([150, 130]);
  });

  it("Transferir: 201 {ok, transferGroupId}; 403 en mes cerrado", async () => {
    const ok = await json(await appTransfers.POST(req("/x", { method: "POST", body: { fromAccountId: a, toAccountId: b, amount: 30, date: "2026-10-05" } })));
    expect(ok.status).toBe(201);
    expect(ok.body).toEqual({ ok: true, transferGroupId: expect.stringMatching(/^tr_/) });
    const rows = await db.cashFlowTransaction.findMany({ where: { transferGroupId: ok.body.transferGroupId } });
    expect(rows.every((r) => r.isTransfer && r.concept === null)).toBe(true);
    const closed = await json(await appTransfers.POST(req("/x", { method: "POST", body: { fromAccountId: a, toAccountId: b, amount: 30, date: "2026-09-05" } })));
    expect(closed.status).toBe(403);
  });
});
