import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // Some tests go through hundreds of documents; a busy computer needs more than the default 5 s.
    testTimeout: 30_000,
    include: ["src/**/__tests__/**/*.test.ts"],
  },
});
