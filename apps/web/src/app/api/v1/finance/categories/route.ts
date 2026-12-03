import { NextRequest, NextResponse } from "next/server";
import { db } from "@/server/db";
import { categoriesInUse, financeAuth } from "../_shared";

export const dynamic = "force-dynamic";

// GET /api/v1/finance/categories
//  - categories: the "Tipo de movimiento" values used in Finanzas (Egreso,
//    Servicio Mensual, Pago de TDC…), most used first. `category` in
//    POST /movements must be one of these (or send new_category: true).
//  - classification_columns: the optional income/expense columns (by code).
export async function GET(req: NextRequest) {
  const auth = await financeAuth(req);
  if (auth instanceof NextResponse) return auth;

  const [categories, columns] = await Promise.all([
    categoriesInUse(auth.organizationId),
    db.cashFlowCategory.findMany({
      where: { organizationId: auth.organizationId, isActive: true },
      orderBy: { order: "asc" },
    }),
  ]);

  return NextResponse.json({
    categories,
    classification_columns: columns.map((c) => ({ code: c.code, name: c.name, type: c.type })),
  });
}
