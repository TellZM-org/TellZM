/**
 * Wiring canary. Proves: vitest starts, global-setup ran (DATABASE_URL set,
 * migrations applied), prisma client connects, beforeEach resetDb works.
 *
 * If this fails, no other test will run; debug here first.
 */
import { describe, it, expect } from "vitest";
import { prisma } from "./setup.js";

describe("test infrastructure canary", () => {
  it("DATABASE_URL is set by global-setup", () => {
    expect(process.env["DATABASE_URL"]).toBeTruthy();
  });

  it("prisma client connects to the test DB", async () => {
    const result = await prisma.$queryRawUnsafe<Array<{ ok: number }>>("SELECT 1 AS ok");
    expect(result[0]?.ok).toBe(1);
  });

  it("the form-process tables exist (migration chain applied)", async () => {
    const tables = await prisma.$queryRawUnsafe<Array<{ table_name: string }>>(`
      SELECT table_name FROM information_schema.tables
      WHERE table_schema = 'public'
        AND table_name IN ('FormProcessTemplate', 'FormProcessInstance', 'FormProcessComment')
      ORDER BY table_name
    `);
    expect(tables.map((t: { table_name: string }) => t.table_name)).toEqual([
      "FormProcessComment",
      "FormProcessInstance",
      "FormProcessTemplate",
    ]);
  });

  it("resetDb truncates between tests (state from prior cases is gone)", async () => {
    const count = await prisma.formProcessInstance.count();
    expect(count).toBe(0);
  });
});
