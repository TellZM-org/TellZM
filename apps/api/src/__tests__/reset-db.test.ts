/**
 * Checks what resetDb() empties, without reusing its query. The counts come
 * from information_schema plus one count(*) per table, and the allow-list below
 * is written by hand from packages/db/prisma/schema.prisma, so a mistake in the
 * reset's own table discovery cannot hide itself here.
 */
import { describe, it, expect } from "vitest";
import { prisma, resetDb } from "./setup.js";
import { seedTwoWorkspaces } from "../routes/__tests__/authz-harness.js";

/**
 * Tables that resetDb() leaves alone. None of them has a foreign key that
 * leads to one of the 27 root tables (directly or through another table), so
 * nothing ties their rows to the data the reset clears. Each name was checked
 * against the `@relation(fields: ...)` lines of its model in the schema.
 */
const TABLES_KEPT_BY_RESET = new Set<string>([
  "_prisma_migrations", // migration history, not application data (not in the Prisma schema)
  "AppTemplate", // no foreign key in its model
  "AuthPolicyViolation", // no foreign key in its model
  "BillingEvent", // no foreign key in its model
  "BillingPlan", // no foreign key in its model; Company and Subscription refer to it
  "BlogCategory", // no foreign key in its model
  "BlogPost", // its only foreign key leads to BlogCategory, which is also kept
  "BaseTableRule", // no foreign key in its model
  "CommunicationChannel", // no foreign key in its model
  "FunnelDailyVisit", // no foreign key in its model
  "OAuthClient", // no foreign key in its model; AssistantConnection refers to it
  "PageTemplateCategory", // its only foreign key leads back to itself
  "RecurringRule", // no foreign key in its model; Task and ChecklistItem refer to it
  "SystemNotificationMessageTemplate", // no foreign key in its model
  "SystemNotificationRule", // no foreign key in its model
  "SystemSettings", // no foreign key in its model
  "UserArchivalAudit", // no foreign key in its model
]);

/** Tables the harness seeds directly. Each must hold rows before the reset. */
const SEEDED_BY_HARNESS = [
  "User",
  "Company",
  "Workspace",
  "WorkspaceRole",
  "WorkspaceMember",
  // Not a root: a foreign key into Company, so the reset must clear it too.
  "CompanyMember",
];

async function listBaseTables(): Promise<string[]> {
  const rows = await prisma.$queryRawUnsafe<Array<{ table_name: string }>>(`
    SELECT table_name
    FROM information_schema.tables
    WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
    ORDER BY table_name
  `);
  return rows.map((row) => row.table_name);
}

/** Exact row count for every base table in schema public. */
async function rowCounts(): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  for (const table of await listBaseTables()) {
    const rows = await prisma.$queryRawUnsafe<Array<{ n: number }>>(
      `SELECT count(*)::int AS n FROM "${table}"`,
    );
    counts.set(table, rows[0]?.n ?? 0);
  }
  return counts;
}

describe("resetDb", () => {
  it(
    "leaves no rows in any table except the ones it is meant to keep",
    async () => {
      await seedTwoWorkspaces();

      const before = await rowCounts();
      for (const table of SEEDED_BY_HARNESS) {
        expect(
          before.get(table) ?? 0,
          `CONTROL FAILED — the seed left "${table}" empty, so the check below proves nothing about it`,
        ).toBeGreaterThan(0);
      }

      await resetDb();

      const after = await rowCounts();

      const stale = [...TABLES_KEPT_BY_RESET].filter((table) => !after.has(table));
      expect(stale, "allow-list names a table that is not in the database").toEqual([]);

      const leftover = [...after]
        .filter(([table, n]) => n > 0 && !TABLES_KEPT_BY_RESET.has(table))
        .map(([table, n]) => `${table}=${n}`);
      expect(leftover, "tables still holding rows after resetDb()").toEqual([]);
    },
    30_000,
  );
});
