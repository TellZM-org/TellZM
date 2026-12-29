/**
 * Per-test-file setup. Exposes a singleton PrismaClient pointed at the
 * test DB (set up by global-setup.ts), and a `resetDb()` helper that
 * empties the application tables between tests.
 *
 * Tests import these from "./setup" directly, e.g.:
 *   import { prisma, resetDb } from "../setup";
 */
import os from "node:os";
import path from "node:path";
import { PrismaClient } from "@prisma/client";
import { Redis } from "ioredis";
import { afterAll, beforeAll, beforeEach } from "vitest";
import { startRightAlarm } from "./right-alarm.js";

// In a hook, not at import: the test file has registered its vi.mock calls by then, so the modules
// the edition brings in see them. Loaded earlier, they would keep the real ones without a word.
beforeAll(async () => {
  const { loadEdition } = await import("../edition/load.js");
  await loadEdition();
});

// The default thumbnail dir (<api-cwd>/data/thumbnails) is root-owned in this
// checkout, so the test user can't write to it and writeThumbnail throws
// EACCES. Redirect the thumbnail storage service to a writable per-run temp
// dir. The service resolves this env lazily on first use, so setting it here
// (setupFiles runs before every test file) guarantees it's in effect before
// any writeThumbnail call. Env-only — does not seed or alter any table.
// Mail counts as set up, so tests can watch the queue. No worker runs here, and the key is not one.
process.env["RESEND_API_KEY"] ??= "re_test_not_a_key";

if (!process.env["THUMBNAIL_DIR"]) {
  process.env["THUMBNAIL_DIR"] = path.join(os.tmpdir(), "axon-thumbnails-test");
}

export const prisma = new PrismaClient({
  datasources: { db: { url: process.env["DATABASE_URL"] } },
});
startRightAlarm(prisma);

/**
 * The root tables: the user and workspace roots and the form-process, master
 * table and data-table API roots. resetDb() clears these and, from them, every
 * table that holds a foreign key leading into them. Nothing else is touched.
 */
const ROOT_TABLES: readonly string[] = [
  "ProcessReviewDocument",
  "FormProcessComment",
  "FormProcessInstance",
  "FormProcessTemplate",
  "FormSubmission",
  "FormApproval",
  "FormAutomation",
  "FormLink",
  "Form",
  "FormulaExecutionLog",
  "FormulaApiKey",
  "FormulaVersion",
  "Formula",
  "DataTableApiAccessLog",
  "DataTableApiKey",
  "DataTableApi",
  "BaseRecord",
  "BaseField",
  "BaseTable",
  "Project",
  "WorkspaceMember",
  "WorkspaceRoleMember",
  "WorkspaceRole",
  "Workspace",
  "User",
  "Company",
  "EmailSuppression",
  // Spec 085: clears the coupons of an offer too; they refer only to it.
  "Offer",
  // Spec 079: no foreign keys, so nothing reaches it from the roots above.
  "PageBlockLegacy",
  // Feature 081: no foreign keys either (the installation's own rows).
  "InstallationState",
  "SecurityEvent",
];

/**
 * Every table in schema `public` that is cleared with the roots: the roots
 * themselves, plus each table with a foreign key into a cleared table, found
 * recursively. Read from pg_constraint at run time, so a new table that refers
 * to any root is cleared without changing this file. UNION (not UNION ALL)
 * ends the recursion if the foreign keys form a cycle.
 */
const CLEARED_TABLES_SQL = `
WITH RECURSIVE cleared(rel) AS (
  SELECT c.oid
  FROM pg_class c
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = 'public'
    AND c.relname::text IN (${ROOT_TABLES.map((name) => `'${name}'`).join(", ")})
  UNION
  SELECT con.conrelid
  FROM pg_constraint con
  JOIN cleared ON con.confrelid = cleared.rel
  WHERE con.contype = 'f'
)
SELECT c.relname::text AS name
FROM cleared
JOIN pg_class c ON c.oid = cleared.rel
ORDER BY c.relname::text
`;

/**
 * One data-modifying statement that deletes from every cleared table. Each
 * DELETE is its own CTE, and a data-modifying CTE always runs to completion
 * even when the outer SELECT does not read it, so one round trip clears all
 * the tables. Foreign keys are checked at the end of the statement, so the
 * order of the CTEs does not matter.
 */
function buildClearStatement(tableNames: readonly string[]): string {
  const ctes = tableNames.map((name, i) => `d${i} AS (DELETE FROM "${name}" RETURNING 1)`);
  return `WITH ${ctes.join(",\n  ")}\nSELECT count(*)::int AS cleared FROM d0`;
}

let clearStatement: Promise<string> | null = null;

/**
 * Builds the clear statement once per test process. The first call runs the
 * pg_constraint walk; later calls reuse its result. A failed walk is not
 * cached, so the next call tries again.
 */
function getClearStatement(): Promise<string> {
  if (!clearStatement) {
    clearStatement = prisma
      .$queryRawUnsafe<Array<{ name: string }>>(CLEARED_TABLES_SQL)
      .then((rows) => buildClearStatement(rows.map((row) => row.name)))
      .catch((err: unknown) => {
        clearStatement = null;
        throw err;
      });
  }
  return clearStatement;
}

/**
 * SQLSTATEs that mean "retry the same statement later" and nothing else:
 *  - 40P01 deadlock: the reset can deadlock with work the PREVIOUS test left
 *    running. The app detaches some writes on purpose (entity snapshots,
 *    backlink recompute, audit rows), so a request can answer while its
 *    snapshot insert is still waiting for a row lock that the reset already
 *    holds. Postgres aborts one side; once it has, the other writer finishes
 *    or fails on its own.
 *  - 23503 foreign key violation: the same detached writer can insert a child
 *    row while the reset deletes its parent. Once the writer has finished, the
 *    next attempt sees a consistent state.
 * Any other error fails at once.
 */
const RETRYABLE_SQLSTATES: readonly string[] = ["40P01", "23503"];
const RESET_ATTEMPTS = 4;

function isRetryable(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  const meta = (err as { meta?: { code?: string } }).meta;
  return RETRYABLE_SQLSTATES.some((code) => meta?.code === code || err.message.includes(code));
}

/**
 * Empties the application tables so each test starts from an empty database.
 *
 * This uses DELETE, not TRUNCATE. TRUNCATE CASCADE locks every table it
 * touches and rewrites its files, which cost about 1.7 s per test on this
 * schema. A DELETE removes rows in place. On a database that is already empty
 * the reset takes about a millisecond. The schema has no sequences, so the
 * RESTART IDENTITY that the TRUNCATE used to carry had nothing to reset.
 *
 * Tables with no foreign key path to any root are not cleared. The old TRUNCATE
 * did not clear them either.
 */
export async function resetDb(): Promise<void> {
  const sql = await getClearStatement();
  for (let attempt = 1; ; attempt++) {
    try {
      await prisma.$queryRawUnsafe(sql);
      return;
    } catch (err) {
      if (!isRetryable(err) || attempt >= RESET_ATTEMPTS) throw err;
      await new Promise((resolve) => setTimeout(resolve, 50 * attempt));
    }
  }
}


// The test Redis (started by global-setup, REDIS_URL exported to workers) is a
// single shared instance for the whole run. Rate-limit / quota / dedup / cache
// keys written by one test file otherwise leak into later files (the public
// data-table + formula suites assert on counters and cache state), so flush it
// between tests alongside the DB reset.
const testRedis = process.env["REDIS_URL"]
  ? new Redis(process.env["REDIS_URL"], { maxRetriesPerRequest: null, lazyConnect: true })
  : null;

beforeEach(async () => {
  await resetDb();
  if (testRedis) {
    try {
      await testRedis.flushdb();
    } catch {
      /* best-effort — a flaky flush must not fail an unrelated test */
    }
  }
});

afterAll(async () => {
  await prisma.$disconnect();
  if (testRedis) {
    try {
      await testRedis.quit();
    } catch {
      /* ignore */
    }
  }
});
