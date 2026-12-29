import { beforeEach, describe, expect, it } from "vitest";
import { BUILT_IN_ROLE_DEFAULTS, type FilterLeaf } from "@axon/shared-types";
import { prisma } from "../../../__tests__/setup.js";
import { closedProjectWorld, type ClosedProjectWorld } from "../../../routes/__tests__/closed-project-world.js";
import { accessWorld } from "../../project-access/__tests__/world.js";
import { queryRecord, queryRecords } from "../query-engine.js";

// The tables "Tasks" and "Projects" show what the person can open; filter and pages are part of the query.

type Ask = { filter?: FilterLeaf[]; cursor?: string; limit?: number };

async function rowsOf(id: "tasks" | "projects", userId: string, workspaceId: string, { filter, ...page }: Ask = {}) {
  const result = await queryRecords(prisma, { kind: "system", id }, {
    userId, workspaceId, ...page, ...(filter ? { filter: { op: "and" as const, children: filter } } : {}),
  });
  if ("error" in result) throw new Error(result.message);
  return { names: result.data.items.map(({ values }) => values["title"] ?? values["name"]), nextCursor: result.data.nextCursor };
}

describe("with closed projects", () => {
  let w: ClosedProjectWorld;
  beforeEach(async () => {
    w = await closedProjectWorld();
  });

  it("shows open projects, their tasks and the assigned task, also when a filter names a closed project", async () => {
    const names = async (id: "tasks" | "projects", userId: string, ask?: Ask) => (await rowsOf(id, userId, w.workspaceId, ask)).names.sort();
    expect(await names("projects", w.lena.id)).toEqual(["ZZOPEN"]);
    expect(await names("tasks", w.lena.id)).toEqual(["ZZOPEN second", "ZZOPEN task", "ZZTASK"]);
    expect(await names("tasks", w.lena.id, { filter: [{ fieldId: "projectId", op: "equals", value: w.b.projectId }] })).toEqual(["ZZTASK"]);
    expect(await names("tasks", w.lena.id, { filter: [{ fieldId: "title", op: "contains", value: "zzclosed" }] })).toEqual([]);
    expect(await names("projects", w.nils.id)).toEqual([]);
    expect(await names("tasks", w.nils.id)).toEqual([]);
    expect(await names("tasks", w.olaf.id)).toContain("ZZCLOSED task");
  });

  it("has no routine runs for people without \"View Routines\" (spec 088)", async () => {
    await prisma.workspaceRole.update({ where: { id: w.nils.roleId }, data: { capabilities: { ...BUILT_IN_ROLE_DEFAULTS.OWNER.capabilities, view_routines: "none" } } });
    const routine = await prisma.routine.create({
      data: { workspaceId: w.workspaceId, creatorId: w.olaf.id, name: "Round", startDate: new Date(), frequency: "DAILY" },
    });
    const run = await prisma.routineRun.create({ data: { routineId: routine.id, scheduledAt: new Date() } });
    const ask = async (userId: string) => {
      const list = await queryRecords(prisma, { kind: "system", id: "routine_runs" }, { userId, workspaceId: w.workspaceId });
      const one = await queryRecord(prisma, { kind: "system", id: "routine_runs" }, run.id, { userId, workspaceId: w.workspaceId });
      return ["data" in list ? list.data.items.map(({ id }) => id) : list, "data" in one ? one.data.id : one.error];
    };
    expect(await ask(w.lena.id)).toEqual([[run.id], run.id]);
    expect(await ask(w.nils.id)).toEqual([[], "NOT_FOUND"]);
    expect(await ask(w.gina.id)).toEqual([[], "NOT_FOUND"]);
  });

  it("opens a single row by the same rule", async () => {
    const open = (id: "tasks" | "projects", recordId: string) =>
      queryRecord(prisma, { kind: "system", id }, recordId, { userId: w.lena.id, workspaceId: w.workspaceId });
    const missing = { error: "NOT_FOUND", message: "Record not found" };
    expect(await open("projects", w.a.projectId)).toMatchObject({ data: { values: { name: "ZZOPEN" } } });
    expect(await open("projects", w.b.projectId)).toEqual(missing);
    expect(await open("tasks", w.b.taskId)).toEqual(missing);
    expect(await open("tasks", w.assignedChildId)).toMatchObject({ data: { values: { parentTaskId: w.assignedId } } });

    await prisma.task.update({ where: { id: w.assignedId }, data: { parentTaskId: w.b.taskId } });
    expect(await open("tasks", w.assignedId)).toMatchObject({ data: { values: { title: "ZZTASK", parentTaskId: null } } });
  });
});

it("pages through all tasks, with and without a due date, and filters before it pages", async () => {
  const w = await accessWorld();
  const lena = await w.person("Lena", { view: "own" });
  const [open, closed] = [await w.project([lena]), await w.project([w.owner])];
  for (const n of [1, 2, 3, 4, 5]) {
    const day = n > 2 ? { dueDate: new Date(`2027-03-0${n}T09:00:00Z`) } : {};
    await prisma.task.create({ data: { workspaceId: w.workspaceId, projectId: open, title: `T${n}`, status: n === 4 ? "done" : "todo", priority: n === 3 ? "HIGH" : "LOW", creatorId: w.owner, sortOrder: n, ...day } });
    await prisma.task.create({ data: { workspaceId: w.workspaceId, projectId: closed, title: `C${n}`, status: "todo", creatorId: w.owner, sortOrder: n, ...day } });
  }
  const walk = async (filter?: FilterLeaf[]) => {
    const pages: unknown[][] = [];
    let cursor: string | undefined;
    do {
      const page = await rowsOf("tasks", lena, w.workspaceId, { limit: 2, ...(cursor ? { cursor } : {}), ...(filter ? { filter } : {}) });
      pages.push(page.names);
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined && pages.length < 9);
    return pages;
  };
  expect(await walk()).toEqual([["T3", "T4"], ["T5", "T1"], ["T2"]]);
  expect(await walk([{ fieldId: "status", op: "is", value: "todo" }])).toEqual([["T3", "T5"], ["T1", "T2"]]);

  const only = async (...filter: FilterLeaf[]) => (await rowsOf("tasks", lena, w.workspaceId, { filter })).names;
  expect(await only({ fieldId: "dueDate", op: "on", value: "2027-03-04" })).toEqual(["T4"]);
  expect(await only({ fieldId: "dueDate", op: "after", value: "2027-03-04" })).toEqual(["T5"]);
  expect(await only({ fieldId: "dueDate", op: "before", value: "2027-03-04" })).toEqual(["T3"]);
  expect(await only({ fieldId: "dueDate", op: "in_range", value: { from: "2027-03-03", to: "2027-03-04" } })).toEqual(["T3", "T4"]);
  expect(await only({ fieldId: "dueDate", op: "is_empty", value: null })).toEqual(["T1", "T2"]);
  expect(await only({ fieldId: "priority", op: "is_not", value: "LOW" })).toEqual(["T3"]);
  expect(await only({ fieldId: "status", op: "is_any_of", value: ["done", "blocked"] })).toEqual(["T4"]);
  expect(await only({ fieldId: "no-such-field", op: "equals", value: "x" })).toEqual([]);
});
