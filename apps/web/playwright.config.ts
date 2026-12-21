/**
 * Browser checks of the page editor against a running local stack (spec 079, Phase 14).
 *
 * Nothing here starts a server: the API, the web app(s), PostgreSQL and Redis are started beforehand (the commands
 * are in the "Run log" of specs/079-pages-single-document-coediting/plan.md). The checks read where they are from
 * the environment:
 *
 *   E2E_WEB_URL            the web app under test (default http://localhost:3179)
 *   E2E_API_URL            its API (default http://localhost:4179)
 *   E2E_BASELINE_WEB_URL   main's web app, for pages-latency.spec.ts
 *   E2E_API_KILL_CMD       shell command that kills the API abruptly (pages-coediting.spec.ts step 8)
 *   E2E_API_TERM_CMD       shell command that stops the API as a deploy does (SIGTERM) and returns when the process is
 *                          gone (pages-coediting.spec.ts, the restart test)
 *   E2E_API_START_CMD      shell command that starts it again
 *   E2E_RESTARTS           how many restarts the restart test makes (default 6)
 *   E2E_RESTART_LATENCY_MS added to every HTTP request of its two tabs, as a real network would (default 150)
 *   E2E_CHROMIUM           Chromium binary (default: the cached chromium-1255)
 *   E2E_OUT_DIR            screenshots, traces and results; outside the repository (default: the OS temp dir)
 *
 * Run: npx playwright test -c apps/web/playwright.config.ts
 */
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "playwright/test";

const outDir = process.env["E2E_OUT_DIR"] ?? join(tmpdir(), "tellzm-e2e");

export default defineConfig({
  testDir: "./e2e",
  testMatch: /.*\.spec\.ts$/,
  outputDir: join(outDir, "results"),
  // One stack, one sandbox per spec: never two specs at once.
  workers: 1,
  fullyParallel: false,
  retries: 0,
  timeout: 15 * 60 * 1000,
  expect: { timeout: 15_000 },
  reporter: [["list"]],
  use: {
    launchOptions: process.env["E2E_CHROMIUM"]
      ? { executablePath: process.env["E2E_CHROMIUM"] }
      : {},
    viewport: { width: 1400, height: 900 },
    actionTimeout: 15_000,
  },
});
