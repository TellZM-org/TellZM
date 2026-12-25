/**
 * Review round R3 (spec 078 T076, F2) — the sync-apply end of integration
 * mappings. Route-level mapping creation is covered in
 * routes/__tests__/review-r3.authz.route.test.ts; this file drives
 * applyMapping directly to prove the second half of the fix:
 *
 * A mapping STORED BEFORE the fix (config.baseTableId / config.routineId /
 * a field map that lands in `projectId`) must stop writing once the apply
 * functions receive the integration's workspace id:
 *   - applyToBaseTable: the target table must be looked up WITH the workspace
 *     id — a foreign table is skipped, and the failure reason carried into the
 *     sync log names no foreign table/routine.
 *   - applyToRoutine: same for the target routine and today's run.
 *   - the task destination: a projectId arriving through the field map must be
 *     a project of the integration's workspace, or the record is skipped.
 *
 * Two workspaces: A (victim) and B (the integration owner's). applyMapping is
 * called with B's workspace id — exactly what
 * workers/integration-sync.worker.ts passes (integration.workspaceId).
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../../__tests__/setup.js";
import { getProjectAccess } from "../../../services/project-access/index.js";
import { applyMapping, MappingError } from "../field-mapper.js";
import type { ExternalRecord } from "../../../integrations/base/adapter.js";
import { publishTaskChange } from "../../../services/task-events.js";

// Spec 080 T036: a task the sync creates or changes is published. The sinks run for real;
// the spy records the calls.
vi.mock("../../../services/task-events.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../services/task-events.js")>();
  return { ...actual, publishTaskChange: vi.fn(actual.publishTaskChange) };
});

function json(v: unknown): Prisma.InputJsonValue {
  return v as Prisma.InputJsonValue;
}

const sfx = (): string => Math.random().toString(36).slice(2, 9);

type World = {
  attackerId: string;
  victimId: string;
  aWorkspaceId: string;
  bWorkspaceId: string;
  aTableId: string;
  aFieldId: string;
  aTableName: string;
  aRoutineId: string;
  aRoutineName: string;
  aRoutineRunId: string;
  aRoutineTaskId: string;
  aProjectId: string;
  bTableId: string;
  bFieldId: string;
  bRoutineId: string;
  bRoutineRunId: string;
  bRoutineTaskId: string;
  bProjectId: string;
};

let w: World;

const by = async (userId: string) => ({ userId, access: await getProjectAccess(prisma, userId, w.bWorkspaceId) });

beforeEach(async () => {
  const s = sfx();
  const attacker = await prisma.user.create({
    data: { clerkId: `fm_b_${s}`, email: `fm-b-${s}@local`, name: "B Owner" },
  });
  const victim = await prisma.user.create({
    data: { clerkId: `fm_a_${s}`, email: `fm-a-${s}@local`, name: "A Owner" },
  });
  const companyA = await prisma.company.create({ data: { name: `Co A ${s}`, slug: `fm-a-${s}` } });
  const companyB = await prisma.company.create({ data: { name: `Co B ${s}`, slug: `fm-b-${s}` } });
  const wsA = await prisma.workspace.create({
    data: { name: "WS A", slug: `fm-ws-a-${s}`, companyId: companyA.id },
  });
  const wsB = await prisma.workspace.create({
    data: { name: "WS B", slug: `fm-ws-b-${s}`, companyId: companyB.id },
  });
  await prisma.workspaceMember.create({ data: { workspaceId: wsA.id, userId: victim.id, role: "OWNER", isActive: true } });
  await prisma.workspaceMember.create({ data: { workspaceId: wsB.id, userId: attacker.id, role: "OWNER", isActive: true } });

  const aTable = await prisma.baseTable.create({
    data: { workspaceId: wsA.id, name: `SECRET-TABLE-${s}`, createdById: victim.id },
  });
  const aField = await prisma.baseField.create({
    data: { tableId: aTable.id, name: "Name", type: "text", config: json({}), position: 0, isPrimary: true },
  });
  const bTable = await prisma.baseTable.create({
    data: { workspaceId: wsB.id, name: `B-TABLE-${s}`, createdById: attacker.id },
  });
  const bField = await prisma.baseField.create({
    data: { tableId: bTable.id, name: "Name", type: "text", config: json({}), position: 0, isPrimary: true },
  });

  const aRoutine = await prisma.routine.create({
    data: { workspaceId: wsA.id, creatorId: victim.id, name: `SECRET-ROUTINE-${s}`, frequency: "DAILY", startDate: new Date() },
  });
  const aRoutineTask = await prisma.routineTask.create({ data: { routineId: aRoutine.id, title: "Step" } });
  const aRoutineRun = await prisma.routineRun.create({
    data: { routineId: aRoutine.id, scheduledAt: new Date(), status: "IN_PROGRESS" },
  });
  const bRoutine = await prisma.routine.create({
    data: { workspaceId: wsB.id, creatorId: attacker.id, name: `B-ROUTINE-${s}`, frequency: "DAILY", startDate: new Date() },
  });
  const bRoutineTask = await prisma.routineTask.create({ data: { routineId: bRoutine.id, title: "Step" } });
  const bRoutineRun = await prisma.routineRun.create({
    data: { routineId: bRoutine.id, scheduledAt: new Date(), status: "IN_PROGRESS" },
  });

  const aProject = await prisma.project.create({
    data: { workspaceId: wsA.id, name: `SECRET-PROJECT-${s}`, slug: `fm-proj-a-${s}` },
  });
  const bProject = await prisma.project.create({
    data: { workspaceId: wsB.id, name: `B-PROJECT-${s}`, slug: `fm-proj-b-${s}` },
  });

  w = {
    attackerId: attacker.id,
    victimId: victim.id,
    aWorkspaceId: wsA.id,
    bWorkspaceId: wsB.id,
    aTableId: aTable.id,
    aFieldId: aField.id,
    aTableName: aTable.name,
    aRoutineId: aRoutine.id,
    aRoutineName: aRoutine.name,
    aRoutineRunId: aRoutineRun.id,
    aRoutineTaskId: aRoutineTask.id,
    aProjectId: aProject.id,
    bTableId: bTable.id,
    bFieldId: bField.id,
    bRoutineId: bRoutine.id,
    bRoutineRunId: bRoutineRun.id,
    bRoutineTaskId: bRoutineTask.id,
    bProjectId: bProject.id,
  };
});

function externalRecord(fields: Record<string, unknown>): ExternalRecord {
  return { id: `ext-${sfx()}`, entity: "items", fields, rawPayload: {} };
}

// ─── base_table destination ──────────────────────────────────────────────────

describe("applyMapping → base_table (foreign target must be skipped)", () => {
  it("skips a table from another workspace and writes nothing into it", async () => {
    const before = await prisma.baseRecord.findMany({ where: { tableId: w.aTableId } });
    const err = await applyMapping(
      externalRecord({ ext: "v1" }),
      {
        filterConditions: null, transformRules: null,
        fieldMap: { ext: w.aFieldId },
        targetEntity: "base_table",
        config: { baseTableId: w.aTableId, action: "insert" },
      },
      prisma,
      w.bWorkspaceId, // what the worker passes: the INTEGRATION's workspace
      await by(w.attackerId),
    ).catch((e: unknown) => e);

    expect(err, `expected a MappingError, got ${JSON.stringify(err)}`).toBeInstanceOf(MappingError);
    if (err instanceof MappingError) {
      expect(err.reason).not.toContain(w.aTableName);
    }
    const after = await prisma.baseRecord.findMany({ where: { tableId: w.aTableId } });
    expect(after).toEqual(before);
  });

  it("CONTROL — still writes into a table of the integration's own workspace", async () => {
    const result = await applyMapping(
      externalRecord({ ext: "v2" }),
      {
        filterConditions: null, transformRules: null,
        fieldMap: { ext: w.bFieldId },
        targetEntity: "base_table",
        config: { baseTableId: w.bTableId, action: "insert" },
      },
      prisma,
      w.bWorkspaceId,
      await by(w.attackerId),
    );
    expect(result).not.toBeNull();
    expect((result as Record<string, unknown>)["action"]).toBe("inserted");
    const rows = await prisma.baseRecord.findMany({ where: { tableId: w.bTableId } });
    expect(rows).toHaveLength(1);
  });
});

// ─── routine destination ─────────────────────────────────────────────────────

describe("applyMapping → routine (foreign target must be skipped)", () => {
  it("skips a routine from another workspace and leaves its run untouched", async () => {
    const before = await prisma.routineRunTask.findMany({ where: { runId: w.aRoutineRunId } });
    const err = await applyMapping(
      externalRecord({ routineTaskName: "Step", note: "hello" }),
      {
        filterConditions: null, transformRules: null,
        fieldMap: { note: "note", routineTaskName: "routineTaskName" },
        targetEntity: "routine",
        config: { routineId: w.aRoutineId },
      },
      prisma,
      w.bWorkspaceId,
      await by(w.attackerId),
    ).catch((e: unknown) => e);

    expect(err, `expected a MappingError, got ${JSON.stringify(err)}`).toBeInstanceOf(MappingError);
    if (err instanceof MappingError) {
      expect(err.reason).not.toContain(w.aRoutineName);
    }
    const after = await prisma.routineRunTask.findMany({ where: { runId: w.aRoutineRunId } });
    expect(after).toEqual(before);
  });

  it("CONTROL — still appends to a routine of the integration's own workspace", async () => {
    const result = await applyMapping(
      externalRecord({ routineTaskName: "Step", note: "hello" }),
      {
        filterConditions: null, transformRules: null,
        fieldMap: { note: "note", routineTaskName: "routineTaskName" },
        targetEntity: "routine",
        config: { routineId: w.bRoutineId },
      },
      prisma,
      w.bWorkspaceId,
      await by(w.attackerId),
    );
    expect(result).not.toBeNull();
    expect((result as Record<string, unknown>)["routineRunId"]).toBe(w.bRoutineRunId);
    const rows = await prisma.routineRunTask.findMany({ where: { runId: w.bRoutineRunId } });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.routineTaskId).toBe(w.bRoutineTaskId);
  });
});

// ─── task destination (projectId via the field map) ─────────────────────────

describe("applyMapping → task (foreign projectId must be refused)", () => {
  it("refuses a record whose mapped projectId belongs to another workspace", async () => {
    const err = await applyMapping(
      externalRecord({ p: w.aProjectId, t: "Imported row" }),
      {
        filterConditions: null, transformRules: null,
        fieldMap: { p: "projectId", t: "title" },
        targetEntity: "task",
        config: null,
      },
      prisma,
      w.bWorkspaceId,
      await by(w.attackerId),
    ).catch((e: unknown) => e);

    expect(err, `expected a MappingError, got ${JSON.stringify(err)}`).toBeInstanceOf(MappingError);
    const tasks = await prisma.task.findMany({ where: { projectId: w.aProjectId } });
    expect(tasks).toHaveLength(0);
  });

  it("CONTROL — creates the task when the projectId is in the integration's workspace", async () => {
    const result = await applyMapping(
      externalRecord({ p: w.bProjectId, t: "Imported row" }),
      {
        filterConditions: null, transformRules: null,
        fieldMap: { p: "projectId", t: "title" },
        targetEntity: "task",
        config: null,
      },
      prisma,
      w.bWorkspaceId,
      await by(w.attackerId),
    );
    expect(result).not.toBeNull();
    expect((result as Record<string, unknown>)["action"]).toBe("created");
    const tasks = await prisma.task.findMany({ where: { projectId: w.bProjectId } });
    expect(tasks).toHaveLength(1);
    expect(tasks[0]?.workspaceId).toBe(w.bWorkspaceId);
  });
});

describe("applyMapping → task (only the fields the dialog offers)", () => {
  const sync = async (fields: Record<string, unknown>, fieldMap: Record<string, string>) =>
    applyMapping(
      { id: "ext-fields", entity: "items", fields, rawPayload: {} },
      { filterConditions: null, transformRules: null, fieldMap, targetEntity: "task", config: null },
      prisma,
      w.bWorkspaceId,
      await by(w.attackerId),
    );

  it("a record cannot move its task to another workspace or change who made it", async () => {
    await sync({ p: w.bProjectId, t: "First" }, { p: "projectId", t: "title" });
    await sync(
      { ws: w.aWorkspaceId, who: w.victimId, gone: new Date().toISOString(), t: "Second" },
      { ws: "workspaceId", who: "creatorId", gone: "deletedAt", t: "title" },
    );
    const tasks = await prisma.task.findMany({ where: { title: { in: ["First", "Second"] } } });
    expect(tasks).toMatchObject([
      { title: "Second", workspaceId: w.bWorkspaceId, projectId: w.bProjectId, creatorId: w.attackerId, deletedAt: null },
    ]);
  });

  it("a record cannot give a task to somebody outside the workspace, or to a login name; the rest of it still arrives", async () => {
    const map = { p: "projectId", t: "title", a: "assigneeId" };
    for (const [title, a] of [["First", w.victimId], ["Second", "octocat"], ["Third", ""]]) await sync({ p: w.bProjectId, t: title, a }, map);
    const tasks = await prisma.task.findMany({ where: { workspaceId: w.bWorkspaceId }, select: { title: true, assigneeId: true } });
    expect(tasks).toEqual([{ title: "Third", assigneeId: null }]);
  });
});

describe("applyMapping → task destination publishes what it changes (spec 080 T036)", () => {
  // One external record, so a second sync of it finds the task the first one created.
  const record = (title: string): ExternalRecord => ({
    id: "ext-fixed-publish",
    entity: "items",
    fields: { p: w.bProjectId, t: title },
    rawPayload: {},
  });
  const mapping = {
    filterConditions: null,
    transformRules: null,
    fieldMap: { p: "projectId", t: "title" },
    targetEntity: "task",
    config: null,
  };

  it("a created task is published once, as a created change", async () => {
    vi.mocked(publishTaskChange).mockClear();
    const result = await applyMapping(record("First"), mapping, prisma, w.bWorkspaceId, await by(w.attackerId));
    expect((result as Record<string, unknown>)["action"]).toBe("created");
    expect(publishTaskChange).toHaveBeenCalledTimes(1);
    expect(vi.mocked(publishTaskChange).mock.calls[0]?.[1].kind).toBe("created");
  });

  it("a sync that changes a field publishes one updated change naming that field", async () => {
    await applyMapping(record("Before"), mapping, prisma, w.bWorkspaceId, await by(w.attackerId));
    vi.mocked(publishTaskChange).mockClear();

    const result = await applyMapping(record("After"), mapping, prisma, w.bWorkspaceId, await by(w.attackerId));
    expect((result as Record<string, unknown>)["action"]).toBe("updated");
    expect(publishTaskChange).toHaveBeenCalledTimes(1);
    const change = vi.mocked(publishTaskChange).mock.calls[0]?.[1];
    expect(change?.kind).toBe("updated");
    if (change?.kind === "updated") expect(change.changed).toEqual(["title"]);
  });

  it("a sync that changes nothing writes the row but publishes nothing", async () => {
    await applyMapping(record("Same"), mapping, prisma, w.bWorkspaceId, await by(w.attackerId));
    vi.mocked(publishTaskChange).mockClear();

    const result = await applyMapping(record("Same"), mapping, prisma, w.bWorkspaceId, await by(w.attackerId));
    expect((result as Record<string, unknown>)["action"]).toBe("updated");
    expect(publishTaskChange).not.toHaveBeenCalled();
  });

  it("an unchanged due date (a stored Date, a mapped ISO string) publishes nothing; a moved one does", async () => {
    await prisma.task.create({
      data: {
        projectId: w.bProjectId,
        workspaceId: w.bWorkspaceId,
        title: "Due",
        status: "todo",
        creatorId: w.attackerId,
        dueDate: new Date("2026-12-01T00:00:00.000Z"),
        metadata: json({ integrations: { items: { externalId: "ext-due" } } }),
      },
    });
    const dueMapping = { ...mapping, fieldMap: { p: "projectId", t: "title", d: "dueDate" } };
    const dueRecord = (d: string): ExternalRecord => ({
      id: "ext-due",
      entity: "items",
      fields: { p: w.bProjectId, t: "Due", d },
      rawPayload: {},
    });
    vi.mocked(publishTaskChange).mockClear();

    await applyMapping(dueRecord("2026-12-01T00:00:00.000Z"), dueMapping, prisma, w.bWorkspaceId, await by(w.attackerId));
    expect(publishTaskChange).not.toHaveBeenCalled();

    // Control: a date that really moved is published, naming the field.
    await applyMapping(dueRecord("2026-12-02T00:00:00.000Z"), dueMapping, prisma, w.bWorkspaceId, await by(w.attackerId));
    expect(publishTaskChange).toHaveBeenCalledTimes(1);
    const change = vi.mocked(publishTaskChange).mock.calls[0]?.[1];
    if (change?.kind === "updated") expect(change.changed).toEqual(["dueDate"]);
    else throw new Error(`expected an updated change, got ${change?.kind}`);
  });
});
