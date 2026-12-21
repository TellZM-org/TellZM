import { defineConfig } from "vitest/config";
import path from "node:path";

export default defineConfig({
  resolve: {
    alias: {
      // Resolve the workspace packages relative to THIS checkout. Without
      // this, a git worktree (which has no node_modules of its own) walks up
      // to the main checkout's node_modules symlink and tests the main
      // checkout's built dist instead of the one under test — a change is
      // then invisible to its own tests. In the main checkout this points at
      // exactly what the symlink already resolved to, so it changes nothing.
      "@axon/shared-types": path.resolve(__dirname, "../../packages/shared-types/dist/index.js"),
      "@axon/page-doc": path.resolve(__dirname, "../../packages/page-doc/dist/index.js"),
    },
  },
  test: {
    // Hermetic, sequential by default — engine integration tests share the
    // same test database via truncation between cases. Concurrency would race.
    pool: "forks",
    poolOptions: {
      forks: { singleFork: true },
    },
    // `singleFork` runs everything in one child process, but vitest still
    // interleaves test FILES within that process by default. With multiple
    // files all calling the shared `beforeEach` truncate, that interleaving
    // races (latent until the third test file landed). Force one file at a
    // time so the truncate-then-seed pattern in setup.ts stays correct.
    fileParallelism: false,
    globalSetup: ["./src/__tests__/global-setup.ts"],
    setupFiles: ["./src/__tests__/setup.ts"],
    include: ["src/**/__tests__/**/*.test.ts"],
    testTimeout: 30000, // testcontainers can take a few seconds to start
    hookTimeout: 60000,
  },
});
