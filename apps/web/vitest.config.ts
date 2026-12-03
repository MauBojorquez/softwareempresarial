import { defineConfig } from "vitest/config";
import path from "node:path";

// Integration tests: route handlers run against a real Postgres given by
// TEST_DATABASE_URL (never the production DATABASE_URL). See tests/README.md.
export default defineConfig({
  resolve: { alias: { "@": path.resolve(__dirname, "src") } },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    setupFiles: ["tests/setup.ts"],
    fileParallelism: false,
    testTimeout: 20000,
  },
});
