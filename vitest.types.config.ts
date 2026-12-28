import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    typecheck: {
      enabled: true,
      only: true,
      tsconfig: "./tsconfig.typecheck.json",
      include: ["packages/*/tests/types/**/*.test-d.ts"],
    },
  },
});
