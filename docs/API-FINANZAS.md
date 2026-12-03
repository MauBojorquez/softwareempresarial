# API v1 · Finanzas y Cobranza (StratiuMetrics)

Base: `https://softwareempresarial-web.vercel.app`

**Autenticación (todas):** header `Authorization: Bearer <API_KEY>`. La key se crea en la app en **Configuración → API Keys** y pertenece a una organización: solo ve y escribe datos de esa organización. Sin key o con key inválida → `401`. Límite: 240 peticiones por minuto por key (`429` si se excede).

**Errores:** siempre JSON con `error` (mensaje en español para la persona) y `code` (estable, para decidir por código):

```json
{ "error": "El mes 2026-09 está cerrado en Finanzas; solo se puede reabrir desde la app.", "code": "month_closed", "month": "2026-09" }
```

| Status | Cuándo |
|---|---|
| 400 | Campo faltante o inválido (`code` dice cuál). |
| 401 | Sin API key o inválida. |
| 404 | La cuenta no existe en tu organización (o está dada de baja). |
| 409 | `month_closed` (mes cerrado) o `duplicate` (ese `bank_reference` ya existe en la cuenta). |
| 429 | Demasiadas peticiones. |

**Fechas:** `YYYY-MM-DD` = día calendario en hora de México. **Meses:** `YYYY-MM`. **Montos:** número (o texto numérico), en pesos, se redondean a centavos.

**Reglas de negocio (las mismas que la app):**
- El **saldo nunca se manda**: lo calcula la plataforma (saldo inicial de la cuenta + todos los movimientos anteriores, en orden de fecha).
- Un mes **cerrado** no acepta movimientos (`409 month_closed`). Abrir o cerrar meses **solo se hace desde la app**; la API solo consulta el estado.
- Una **transferencia** son dos filas ligadas (retiro en origen, depósito en destino) que **no cuentan como entrada ni salida del mes**.
- `category` es la columna **Tipo de movimiento** del flujo (Egreso, Servicio Mensual, Evento, Intereses, Pago de TDC, Retraso Transferencia…).

**Flujo recomendado para registrar un estado de cuenta:**
1. `GET /api/v1/finance/accounts` → elegir la cuenta (Nu Mau, TDC NU MAU, DIDI CARD MAU, Mercado Pago…).
2. `GET /api/v1/finance/months?month=YYYY-MM` → si está `closed`, no registrar; avisar a Mau.
3. `GET /api/v1/finance/categories` → usar solo esas categorías.
4. `GET /api/v1/finance/movements?account_id=…&month=…` → comparar fecha + monto + concepto para no duplicar.
5. `POST /api/v1/finance/movements` por cada movimiento nuevo (con `bank_reference` si el banco da folio: así un reintento no duplica). Movimientos entre cuentas propias → `POST /api/v1/finance/transfers` (una sola llamada; no registrar los dos lados como movimientos).
6. Para ligar un depósito con su cliente: `GET /api/v1/cobranza` (cuánto debe cada cliente) y poner el nombre del cliente en `provider`.

---

## 1. GET /api/v1/finance/accounts

Cuentas activas (las pestañas de Flujo de efectivo), en el orden de la app, con su saldo actual.

```bash
curl -H "Authorization: Bearer $STRATIUM_API_KEY" \
  https://softwareempresarial-web.vercel.app/api/v1/finance/accounts
```

**200**
```json
{
  "count": 2,
  "accounts": [
    { "id": "cm4nu001", "name": "Nu Mau", "bank": "Nu", "account_number": "1234", "opening_balance": 1000, "balance": 1250 },
    { "id": "cm4dd002", "name": "DIDI CARD MAU", "bank": "DiDi", "account_number": null, "opening_balance": 0, "balance": 0 }
  ]
}
```

**401**
```json
{ "error": "Falta el API key. Usa el header Authorization: Bearer <key>." }
```

## 2. GET /api/v1/finance/movements?account_id=&month=YYYY-MM

Movimientos de una cuenta en un mes, con saldo corrido, tal como los muestra la pestaña. `month` es opcional (por defecto el mes actual en México).

```bash
curl -H "Authorization: Bearer $STRATIUM_API_KEY" \
  "https://softwareempresarial-web.vercel.app/api/v1/finance/movements?account_id=cm4nu001&month=2026-10"
```

**200**
```json
{
  "account": { "id": "cm4nu001", "name": "Nu Mau", "bank": "Nu" },
  "month": "2026-10",
  "month_status": "open",
  "opening_balance": 800,
  "closing_balance": 1250,
  "count": 2,
  "movements": [
    {
      "id": "cm4tx101", "account_id": "cm4nu001", "date": "2026-10-02",
      "category": "Servicio Mensual", "concept": "Cliente A", "deposit": 500, "withdrawal": null,
      "balance": 1300, "is_transfer": false, "transfer_group_id": null,
      "provider": null, "reference": null, "bank_reference": null, "notes": null,
      "classification": { "income": null, "expense": null },
      "created_at": "2026-10-02T18:00:00.000Z"
    },
    {
      "id": "cm4tx102", "account_id": "cm4nu001", "date": "2026-10-05",
      "category": "Egreso", "concept": "Luz", "deposit": null, "withdrawal": 50,
      "balance": 1250, "is_transfer": false, "transfer_group_id": null,
      "provider": null, "reference": null, "bank_reference": null, "notes": null,
      "classification": { "income": null, "expense": null },
      "created_at": "2026-10-05T18:00:00.000Z"
    }
  ]
}
```

**Errores:** `400 account_id_required`, `400 invalid_month`, `404 account_not_found`.
```json
{ "error": "La cuenta no existe en tu organización.", "code": "account_not_found" }
```

## 3. POST /api/v1/finance/movements

Agrega un movimiento a una cuenta, igual que "Agregar fila" en la app. El saldo lo calcula la plataforma.

| Campo | Tipo | Obligatorio | Notas |
|---|---|---|---|
| `account_id` | string | sí | De `GET /accounts`. |
| `date` | `YYYY-MM-DD` | sí | Fecha real (rechaza 2026-02-30). |
| `category` | string | sí | Una de `GET /categories` (sin importar mayúsculas; se guarda con su escritura habitual). |
| `deposit` | número | uno de los dos | Mayor a 0. |
| `withdrawal` | número | uno de los dos | Mayor a 0. Manda **solo uno** de `deposit`/`withdrawal`. |
| `concept` | string | no | Descripción del movimiento. |
| `provider` | string | no | Proveedor o cliente (p. ej. el cliente al que corresponde un depósito). |
| `reference` | string | no | Referencia libre. |
| `bank_reference` | string | no | Folio/clave de rastreo del banco. Si ya existe en esa cuenta → `409 duplicate` (evita duplicados al reintentar). |
| `notes` | string | no | Notas. |
| `classification_code` | string | no | Código de columna de clasificación (de `classification_columns`); el monto completo se asigna a esa columna. Debe aplicar a depósito (income/both) o retiro (expense/both). |
| `new_category` | boolean | no | `true` para permitir una categoría que aún no existe. Úsalo solo si Mau lo pidió. |

```bash
curl -X POST -H "Authorization: Bearer $STRATIUM_API_KEY" -H "Content-Type: application/json" \
  https://softwareempresarial-web.vercel.app/api/v1/finance/movements \
  -d '{"account_id":"cm4nu001","date":"2026-10-20","category":"Servicio Mensual","concept":"Pago octubre","provider":"Acme","deposit":1500.50,"bank_reference":"NU-778812"}'
```

**201**
```json
{
  "movement": {
    "id": "cm4tx103", "account_id": "cm4nu001", "date": "2026-10-20",
    "category": "Servicio Mensual", "concept": "Pago octubre", "deposit": 1500.5, "withdrawal": null,
    "balance": 2750.5, "is_transfer": false, "transfer_group_id": null,
    "provider": "Acme", "reference": null, "bank_reference": "NU-778812", "notes": null,
    "classification": { "income": null, "expense": null },
    "created_at": "2026-12-03T17:05:11.000Z"
  },
  "month": "2026-10",
  "month_closing_balance": 2750.5,
  "new_category": false
}
```

**409 mes cerrado** (no se escribe nada)
```json
{ "error": "El mes 2026-09 está cerrado en Finanzas; solo se puede reabrir desde la app.", "code": "month_closed", "month": "2026-09" }
```

**409 duplicado** (regresa el que ya existe)
```json
{ "error": "Ya existe un movimiento con ese bank_reference en esta cuenta.", "code": "duplicate", "movement": { "id": "cm4tx103", "date": "2026-10-20", "deposit": 1500.5, "bank_reference": "NU-778812", "...": "..." } }
```

**400 categoría desconocida**
```json
{
  "error": "La categoría \"Intereses\" no existe en Finanzas. Usa una de la lista o manda new_category: true para crearla.",
  "code": "unknown_category",
  "valid_categories": ["Egreso", "Servicio Mensual"]
}
```

Otros `code` de 400: `invalid_body`, `account_id_required`, `invalid_date`, `category_required`, `one_amount_required` (ninguno o ambos montos), `negative_amount`, `invalid_deposit`, `invalid_withdrawal`, `invalid_classification_code`, `invalid_concept`/`invalid_provider`/`invalid_reference`/`invalid_bank_reference`/`invalid_notes`. `404 account_not_found`.

## 4. POST /api/v1/finance/transfers

Igual que el botón **Transferir**: crea un retiro en la cuenta origen y un depósito en la destino, ligados por `transfer_group_id`; no cuentan como entrada ni salida del mes, solo mueven saldo. Borrar uno desde la app borra ambos lados.

| Campo | Tipo | Obligatorio | Notas |
|---|---|---|---|
| `from_account_id` | string | sí | Cuenta origen. |
| `to_account_id` | string | sí | Cuenta destino (distinta). |
| `amount` | número | sí | Mayor a 0. |
| `date` | `YYYY-MM-DD` | sí | |
| `concept` | string | no | Por defecto `"Transferencia"`. |

```bash
curl -X POST -H "Authorization: Bearer $STRATIUM_API_KEY" -H "Content-Type: application/json" \
  https://softwareempresarial-web.vercel.app/api/v1/finance/transfers \
  -d '{"from_account_id":"cm4nu001","to_account_id":"cm4dd002","amount":400,"date":"2026-10-10","concept":"Pago de TDC"}'
```

**201**
```json
{
  "transfer_group_id": "tr_m3k9x2_a8f3kq",
  "date": "2026-10-10",
  "amount": 400,
  "from": { "id": "cm4tx201", "account_id": "cm4nu001", "date": "2026-10-10", "category": "Transferencia → DIDI CARD MAU", "concept": "Pago de TDC", "deposit": null, "withdrawal": 400, "is_transfer": true, "transfer_group_id": "tr_m3k9x2_a8f3kq", "...": "..." },
  "to":   { "id": "cm4tx202", "account_id": "cm4dd002", "date": "2026-10-10", "category": "Transferencia ← Nu Mau", "concept": "Pago de TDC", "deposit": 400, "withdrawal": null, "is_transfer": true, "transfer_group_id": "tr_m3k9x2_a8f3kq", "...": "..." }
}
```

**Errores:** `400 accounts_required`, `400 same_account`, `400 invalid_amount`, `400 invalid_date`, `400 invalid_concept`, `404 account_not_found`, `409 month_closed`.
```json
{ "error": "La cuenta origen y destino deben ser distintas.", "code": "same_account" }
```

## 5. GET /api/v1/finance/categories

- `categories`: valores de **Tipo de movimiento** que ya se usan en Finanzas (sin transferencias), los más usados primero. Son los válidos para `category`.
- `classification_columns`: columnas opcionales de clasificación de ingresos/gastos (para `classification_code`).

**200**
```json
{
  "categories": [
    { "name": "Egreso", "uses": 42 },
    { "name": "Servicio Mensual", "uses": 18 },
    { "name": "Pago de TDC", "uses": 6 },
    { "name": "Intereses", "uses": 3 }
  ],
  "classification_columns": [
    { "code": "MK", "name": "Marketing", "type": "both" },
    { "code": "VT", "name": "Ventas", "type": "income" }
  ]
}
```

## 6. Clientes y Cobranza (solo lectura)

### GET /api/v1/clientes (ya existía)
Cartera: `id`, `nombre`, `contacto`, `estatus`, `salud`, `montoMensual`, `diaDePago`, `diaReporte`, `fechaAlta`. Filtro opcional `?estatus=ACTIVO|ESPERA|VENCIDO|BAJA`.

### GET /api/v1/cobranza?month=YYYY-MM&status=&cliente_id=
Lo mismo que muestra Cobranza en la app. `month` por defecto el actual; `status` opcional `PENDIENTE|PAGADA|VENCIDA`; `cliente_id` opcional.
- `invoices`: facturas del mes. `previous_unpaid`: no pagadas de meses anteriores.
- `por_cliente`: cuánto debe cada cliente (mes + anteriores), de mayor a menor. Úsalo para ligar un depósito con su cliente.

**200**
```json
{
  "month": "2026-12",
  "totals": { "cobrado": 2000, "por_cobrar": 10000, "vencido": 0, "pagadas": 1, "pendientes": 1, "vencidas": 0 },
  "invoices": [
    { "id": "cm4rv1", "cliente_id": "cm4cl1", "cliente": "Acme", "tipo": "RECURRENTE", "folio": "A-120", "concept": "Iguala diciembre", "amount": 10000, "issue_date": "2026-12-01", "status": "PENDIENTE", "pagado": false, "fecha_pago": null, "por_cobrar": 10000, "vendedor": "Ana" }
  ],
  "previous_unpaid": [
    { "id": "cm4rv0", "cliente_id": "cm4cl1", "cliente": "Acme", "tipo": "UNICA", "folio": null, "concept": "Taller", "amount": 5000, "issue_date": "2026-11-03", "status": "VENCIDA", "pagado": false, "fecha_pago": null, "por_cobrar": 5000, "vendedor": null }
  ],
  "por_cliente": [ { "cliente_id": "cm4cl1", "cliente": "Acme", "por_cobrar": 15000, "facturas": 2 } ]
}
```

**400**
```json
{ "error": "status inválido. Usa uno de: PENDIENTE, PAGADA, VENCIDA", "code": "invalid_status" }
```

## 7. GET /api/v1/finance/months?month=YYYY-MM

Estado del mes (por defecto el actual). Solo lectura: no hay endpoint para abrir ni cerrar.

**200**
```json
{ "month": "2026-09", "status": "closed", "closed_through": "2026-09" }
```
```json
{ "month": "2026-10", "status": "open", "closed_through": "2026-09" }
```
`closed_through` es el último mes cerrado (ese y los anteriores están cerrados); `null` si no hay ninguno.

**400**
```json
{ "error": "month debe tener el formato YYYY-MM.", "code": "invalid_month" }
```
