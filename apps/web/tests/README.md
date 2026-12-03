# Pruebas

Pruebas de integración de las rutas de API contra un **Postgres desechable** (nunca la base de producción).

```bash
# 1. Base de pruebas vacía (ejemplo local)
createdb stratium_test
# 2. Esquema
cd apps/web
DATABASE_URL=postgresql://postgres@127.0.0.1:5432/stratium_test npx prisma db push --skip-generate
# 3. Correr
TEST_DATABASE_URL=postgresql://postgres@127.0.0.1:5432/stratium_test npm test
```

Cada prueba vacía las tablas que usa (`TRUNCATE`), por eso `TEST_DATABASE_URL` es obligatoria y separada de `DATABASE_URL`.
