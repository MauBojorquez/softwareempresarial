// Point Prisma at the throwaway test database before any app module loads.
const url = process.env.TEST_DATABASE_URL;
if (!url) throw new Error("Define TEST_DATABASE_URL (a disposable Postgres) para correr las pruebas.");
process.env.DATABASE_URL = url;
