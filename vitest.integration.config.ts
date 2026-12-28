import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/tests/integration/**/*.integration.test.ts"],
    environment: "node",
    testTimeout: 60_000,
    passWithNoTests: false,
  },
});
