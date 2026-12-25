import { beforeEach, describe, expect, it } from "vitest";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../../../__tests__/setup.js";
import { closedProjectsWorld, type ClosedProjectsWorld } from "../../../../services/workflow/__tests__/closed-projects-world.js";
import { runRule } from "../../runner.js";
import "../index.js";

// A step asks for its target when it runs, with the owner's access (spec 086, T036): the definition may be older than
// the last change of the owner's projects.

let w: ClosedProjectsWorld;
beforeEach(async () => {
  w = await closedProjectsWorld();
});

/** Runs one step of Lena's workflow about a task, and says how it ended. */
async function act(taskId: string, projectId: string, type: string, config: Prisma.InputJsonObject) {
  const { ruleId } = await w.workflow(w.lena, [w.step("s1", type, config)]);
  await runRule(prisma, w.job(ruleId, { projectId, item: { kind: "task", id: taskId } }));
  const { steps } = await prisma.workflowRun.findFirstOrThrow({ where: { ruleId } });
  const [step] = steps as { status: string; plainReason?: string | null }[];
  return step?.status === "succeeded" ? "succeeded" : step?.plainReason;
}

describe("the target of a step", () => {
  it("closed to the owner: nothing is written there, and the reason does not say that it exists", async () => {
    const task = await w.task(w.open);
    const parentPageId = (await prisma.page.create({ data: { workspaceId: w.workspaceId, projectId: w.closed, ownerId: w.owner, title: "ZZCLOSED page" } })).id;
    const fieldId = (await prisma.customField.create({ data: { projectId: w.closed, name: "ZZCLOSED field", type: "TEXT" } })).id;
    const cases: [string, Prisma.InputJsonObject, Prisma.InputJsonObject][] = [
      ["task.create", { projectId: w.closed, title: "Copy" }, { projectId: "missing", title: "Copy" }],
      ["task.move_project", { projectId: w.closed }, { projectId: "missing" }],
      ["page.create", { projectId: w.closed, title: "Copy" }, { projectId: "missing", title: "Copy" }],
      ["page.create", { parentPageId, title: "Copy" }, { parentPageId: "missing", title: "Copy" }],
      ["task.set_custom_field", { fieldId, value: "L" }, { fieldId: "missing", value: "L" }],
    ];
    for (const [type, closed, missing] of cases) {
      const reason = await act(task, w.open, type, closed);
      expect(reason, type).toEqual(expect.any(String));
      expect(reason, type).not.toBe("succeeded");
      expect(reason, type).toBe(await act(task, w.open, type, missing));
    }
    expect(await prisma.task.count({ where: { projectId: w.closed } })).toBe(0);
    expect(await prisma.page.count({ where: { title: "Copy" } })).toBe(0);
    expect((await prisma.task.findUniqueOrThrow({ where: { id: task } })).projectId).toBe(w.open);
  });

  it("open to the owner: the step writes there", async () => {
    const task = await w.task(w.open);
    const other = await w.project([w.lena]);
    expect(await act(task, w.open, "page.create", { projectId: w.open, title: "Copy" })).toBe("succeeded");
    expect(await act(task, w.open, "task.create", { projectId: other, title: "Copy" })).toBe("succeeded");
    expect(await act(task, w.open, "task.move_project", { projectId: other })).toBe("succeeded");
    expect((await prisma.task.findUniqueOrThrow({ where: { id: task } })).projectId).toBe(other);
  });
});

it("nobody is given a task whose role shows no projects", async () => {
  const nils = await w.person("Nils", { view: "none" });
  const task = await w.task(w.open);
  const person = { kind: "user", userId: nils };
  for (const [type, config] of [["task.create", { projectId: w.open, title: "Copy", assignee: person }], ["task.set_assignee", { to: person }]] as const) {
    expect(await act(task, w.open, type, config), type).toMatch(/shows no projects, so they cannot be given a task$/);
  }
  expect(await act(task, w.open, "task.assign_round_robin", { userIds: [nils, w.lena] })).toBe("succeeded");
  expect(await prisma.task.findMany({ where: { projectId: w.open }, select: { id: true, assigneeId: true } })).toEqual([{ id: task, assigneeId: w.lena }]);
});

describe("a task assigned to the owner, in a project closed to them", () => {
  it("can be changed and gets a subtask; it stays in its project and section", async () => {
    const task = await w.task(w.closed, { assigneeId: w.lena });
    const sectionId = await w.section(w.closed, "Later");
    expect(await act(task, w.closed, "task.set_status", { status: "done" })).toBe("succeeded");
    expect(await act(task, w.closed, "task.create_subtask", { title: "Part" })).toBe("succeeded");
    expect(await prisma.task.count({ where: { parentTaskId: task, projectId: w.closed, title: "Part" } })).toBe(1);
    expect(await act(task, w.closed, "task.move_project", { projectId: w.open })).not.toBe("succeeded");
    expect(await act(task, w.closed, "task.move_section", { projectId: w.closed, sectionId })).not.toBe("succeeded");
    expect(await prisma.task.findUniqueOrThrow({ where: { id: task } })).toMatchObject({ projectId: w.closed, sectionId: null });
  });
});
