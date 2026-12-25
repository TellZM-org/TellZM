import { describe, it, expect, beforeEach } from "vitest";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../../__tests__/setup.js";
import { executeAction, type ExecutorContext } from "../action-executor.js";

/**
 * The config value is always a plain string; the runner shapes it for the
 * field. That coercion is where this action can silently do the wrong thing —
 * a user field wants {userId} and rejects a bare id, and a relative date is
 * meaningless unless it resolves when the rule RUNS.
 */

const stubQueues = {} as never;

type Fx = {
  entryId: string;
  statusId: string;
  assigneeId: string;
  dateId: string;
  numberId: string;
  checkId: string;
  userId: string;
  workspaceId: string;
};

async function seed(): Promise<Fx> {
  const user = await prisma.user.create({
    data: {
      clerkId: `c_${Math.random().toString(36).slice(2)}`,
      email: `s${Math.random().toString(36).slice(2, 8)}@local`,
      name: "S",
      updatedAt: new Date(),
    },
  });
  const company = await prisma.company.create({
    data: { name: "Co", slug: `co-${Math.random().toString(36).slice(2, 10)}` },
  });
  const ws = await prisma.workspace.create({
    data: { name: "WS", slug: `ws-${Math.random().toString(36).slice(2, 10)}`, companyId: company.id, updatedAt: new Date() },
  });
  const table = await prisma.baseTable.create({
    data: { workspaceId: ws.id, name: "t", createdById: user.id, updatedAt: new Date() },
  });
  const mk = async (name: string, type: string, config: unknown, pos: number, primary = false) =>
    prisma.baseField.create({
      data: { tableId: table.id, name, type, config: config as Prisma.InputJsonValue, position: pos, isPrimary: primary },
    });

  const title = await mk("Title", "text", { type: "text" }, 0, true);
  const status = await mk("Status", "select", {
    type: "select",
    options: [{ id: "backlog", label: "Backlog" }, { id: "shipped", label: "Shipped" }],
  }, 1);
  const assignee = await mk("Assignee", "user", { type: "user" }, 2);
  const shipped = await mk("Shipped Date", "date", { type: "date" }, 3);
  const estimate = await mk("Estimate", "number", { type: "number" }, 4);
  const done = await mk("Done", "checkbox", { type: "checkbox" }, 5);

  await prisma.space.create({
    data: {
      workspaceId: ws.id, tableId: table.id, name: "S",
      slug: `s-${Math.random().toString(36).slice(2, 10)}`, createdById: user.id, updatedAt: new Date(),
    },
  });
  const entry = await prisma.baseRecord.create({
    data: { tableId: table.id, createdById: user.id, values: { [title.id]: "x" } as Prisma.InputJsonValue },
  });

  return {
    entryId: entry.id, statusId: status.id, assigneeId: assignee.id,
    dateId: shipped.id, numberId: estimate.id, checkId: done.id,
    userId: user.id, workspaceId: ws.id,
  };
}

function ctx(fx: Fx): ExecutorContext {
  return {
    about: { workspaceId: fx.workspaceId },
    task: {},
    workspace: { id: fx.workspaceId, name: "WS" },
    trigger: { type: "space_entry.status_changed", payload: { entryId: fx.entryId, spaceId: "s" } },
    actor: { id: fx.userId, name: "S", email: "s@local" },
    depth: 0,
  } as unknown as ExecutorContext;
}

const run = (fx: Fx, config: Record<string, unknown>) =>
  executeAction(prisma, { type: "space_entry.set_field", config } as never, ctx(fx), false, stubQueues);

const valueOf = async (fx: Fx, fieldId: string) => {
  const r = await prisma.baseRecord.findUnique({ where: { id: fx.entryId } });
  return (r!.values as Record<string, unknown>)[fieldId];
};

describe("space_entry.set_field coercion", () => {
  let fx: Fx;
  beforeEach(async () => { fx = await seed(); });

  it("wraps a user id as {userId} — a bare string fails validation", async () => {
    const r = await run(fx, { fieldId: fx.assigneeId, value: fx.userId });
    expect(r.status).toBe("executed");
    expect(await valueOf(fx, fx.assigneeId)).toEqual({ userId: fx.userId });
  });

  it("resolves a relative date when the rule RUNS", async () => {
    // "set Shipped Date to today" must mean the day it shipped, not the day
    // the rule was written.
    const r = await run(fx, { fieldId: fx.dateId, value: "today" });
    expect(r.status).toBe("executed");
    const stored = await valueOf(fx, fx.dateId) as string;
    expect(stored.slice(0, 10)).toBe(new Date().toISOString().slice(0, 10));
  });

  it("resolves an offset expression", async () => {
    const r = await run(fx, { fieldId: fx.dateId, value: "today+7d" });
    expect(r.status).toBe("executed");
    const stored = new Date(await valueOf(fx, fx.dateId) as string);
    const days = Math.round((stored.getTime() - Date.now()) / 86400000);
    expect(days).toBeGreaterThanOrEqual(6);
    expect(days).toBeLessThanOrEqual(7);
  });

  it("passes a fixed date through unchanged", async () => {
    const r = await run(fx, { fieldId: fx.dateId, value: "2026-12-25" });
    expect(r.status).toBe("executed");
    expect(await valueOf(fx, fx.dateId)).toBe("2026-12-25");
  });

  it("coerces number and checkbox out of their string form", async () => {
    expect((await run(fx, { fieldId: fx.numberId, value: "42" })).status).toBe("executed");
    expect(await valueOf(fx, fx.numberId)).toBe(42);
    expect((await run(fx, { fieldId: fx.checkId, value: "true" })).status).toBe("executed");
    expect(await valueOf(fx, fx.checkId)).toBe(true);
  });

  it("an empty value clears the field rather than writing an empty string", async () => {
    await run(fx, { fieldId: fx.statusId, value: "shipped" });
    expect(await valueOf(fx, fx.statusId)).toBe("shipped");
    const r = await run(fx, { fieldId: fx.statusId, value: "" });
    expect(r.status).toBe("executed");
    // patchRecord DELETES the key on null rather than storing null — an
    // absent key and a null are the same "unset" to every reader, and this
    // keeps the stored JSON free of tombstones.
    expect(await valueOf(fx, fx.statusId)).toBeUndefined();
  });

  it("reports a bad value as a failed action, not a silent no-op", async () => {
    const r = await run(fx, { fieldId: fx.statusId, value: "not_an_option" });
    expect(r.status).toBe("error");
  });

  it("skips when the trigger carries no entry", async () => {
    const noEntry = { ...ctx(fx), trigger: { type: "task.created", payload: {} } } as ExecutorContext;
    const r = await executeAction(prisma, { type: "space_entry.set_field", config: { fieldId: fx.statusId, value: "shipped" } } as never, noEntry, false, stubQueues);
    expect(r.status).toBe("skipped");
  });

  it("a dry run reports without writing", async () => {
    const r = await executeAction(prisma, { type: "space_entry.set_field", config: { fieldId: fx.statusId, value: "shipped" } } as never, ctx(fx), true, stubQueues);
    expect(r.status).toBe("dry_run");
    expect(await valueOf(fx, fx.statusId)).toBeUndefined();
  });
});
