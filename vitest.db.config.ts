import { defineConfig } from "vitest/config";
import path from "node:path";

/** `npm run test:db`: migrations and SQL functions against a throwaway local Postgres. */
export default defineConfig({
  test: {
    environment: "node",
    include: ["tests/db/**/*.dbtest.ts"],
    globalSetup: ["tests/db/global-setup.ts"],
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "."),
    },
  },
});
