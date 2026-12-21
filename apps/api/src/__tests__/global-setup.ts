/**
 * Vitest global setup — runs ONCE before all tests, tears down ONCE after.
 *
 * Strategy:
 *   - If DATABASE_URL is set in the environment (CI path), use it as-is.
 *     CI provides a Postgres service container; tests connect directly.
 *   - Otherwise (local-dev path), spin up a testcontainers Postgres and
 *     export its DATABASE_URL for the test process. Container is torn down
 *     after the suite. Developers don't need a separate Postgres running.
 *
 * Either way, run `prisma migrate deploy` against whichever DB we end up
 * pointed at, so the schema reflects the committed migration chain.
 *
 * Engine integration tests in src/services/form-process/__tests__/ rely on
 * this — they get a fresh schema once, then truncate between cases.
 */
import { PostgreSqlContainer } from "@testcontainers/postgresql";
import type { StartedPostgreSqlContainer } from "@testcontainers/postgresql";
import { RedisContainer } from "@testcontainers/redis";
import type { StartedRedisContainer } from "@testcontainers/redis";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

let pgContainer: StartedPostgreSqlContainer | undefined;
let redisContainer: StartedRedisContainer | undefined;

const __dirname = dirname(fileURLToPath(import.meta.url));
const SCHEMA_PATH = resolve(__dirname, "../../../../packages/db/prisma/schema.prisma");

export async function setup() {
  if (!process.env["DATABASE_URL"]) {
    pgContainer = await new PostgreSqlContainer("postgres:15")
      .withDatabase("axon_test")
      .withUsername("axon")
      .withPassword("axon")
      .start();
    process.env["DATABASE_URL"] = pgContainer.getConnectionUri();
  } else {
    // SAFETY: refuse to run against any DB that doesn't look like a
    // dedicated test database. resetDb() in setup.ts truncates with
    // CASCADE and would silently destroy production data if pointed at
    // the wrong DB. The April 2026 incident (every workspace + project
    // wiped from the live `axon` DB) proves this can happen — the
    // global-setup happily reused a DATABASE_URL that pointed at prod.
    //
    // Allowed substrings: anything containing "test" in the database name.
    // CI sets DATABASE_URL like .../axon_test or .../ci_test_<runid>.
    // Local devs set it via testcontainers (which use the postgres
    // container's default "test" database).
    const url = process.env["DATABASE_URL"];
    const dbName = url.split("/").pop()?.split("?")[0] ?? "";
    if (!dbName.toLowerCase().includes("test")) {
      throw new Error(
        `REFUSING to run tests against DATABASE_URL=${url} — the database name "${dbName}" doesn't contain "test". ` +
        `resetDb() truncates with CASCADE; this guard exists because it once destroyed live workspace data. ` +
        `Either unset DATABASE_URL (testcontainers will spawn a temp postgres) or use a database with "test" in its name.`,
      );
    }
  }

  // Engine integration tests trip BullMQ's notification-queue add() in
  // notification.service.ts via emailsQueue.add(). Without a reachable
  // Redis, that call hangs forever and every triggerInstance/submitStep
  // test times out. We don't assert notification behavior — the queue
  // just needs to accept the enqueue and not block.
  if (!process.env["REDIS_URL"]) {
    redisContainer = await new RedisContainer("redis:7").start();
    process.env["REDIS_URL"] = redisContainer.getConnectionUrl();
  }

  // Apply the committed migration chain to whichever DB we just pointed at.
  // This is the same gate the CI clean-checkout-build job exercises; if it
  // fails here, it fails there too.
  execSync(`npx prisma migrate deploy --schema=${SCHEMA_PATH}`, {
    stdio: "inherit",
    env: { ...process.env },
  });
}

export async function teardown() {
  if (pgContainer) await pgContainer.stop();
  if (redisContainer) await redisContainer.stop();
}
