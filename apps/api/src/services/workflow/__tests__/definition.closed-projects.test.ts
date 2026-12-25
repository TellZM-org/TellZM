import { beforeEach, describe, expect, it } from "vitest";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../../__tests__/setup.js";
import { recordSnapshot, restoreSnapshot } from "../../entity-snapshot/entity-snapshot.service.js";
import { dryRunRule } from "../test.service.js";
import {
  createWorkflow,
  duplicateWorkflow,
  getWorkflowDetail,
  listWorkflows,
  saveWorkflowDefinition,
  updateWorkflow,
} from "../workflow.service.js";
import { closedProjectsWorld, type ClosedProjectsWorld } from "./closed-projects-world.js";

// A definition names only what its owner and the person who saves it can open (spec 086, T036). A closed project is
// refused with the words of a missing one.

const NO_PROJECT = "the project is not in this workspace";

let w: ClosedProjectsWorld;
beforeEach(async () => {
  w = await closedProjectsWorld();
});

type RuleParts = { id?: string; trigger?: unknown; conditions?: unknown; steps?: unknown[] };

function rule(parts: RuleParts = {}) {
  return {
    ...(parts.id === undefined ? {} : { id: parts.id }),
    trigger: parts.trigger ?? { type: "task.created", config: {} },
    conditions: parts.conditions ?? { match: "all", items: [] },
    steps: parts.steps ?? [w.step("s1", "task.set_status", { status: "done" })],
    layout: {},
    isActive: true,
    runOnWorkflowChanges: false,
  };
}

async function save(workflowId: string, actorId: string, rules: unknown[], over: { projectId?: string | null; name?: string } = {}) {
  const { version, name } = await prisma.workflow.findUniqueOrThrow({ where: { id: workflowId } });
  return saveWorkflowDefinition(prisma, { workflowId, actorId, save: { version, name, rules, ...over } });
}

/** The words of a refusal, or "saved". */
const answer = (result: Awaited<ReturnType<typeof save>>) =>
  result.ok ? "saved" : result.code === "VALIDATION_ERROR" ? result.details.problem : result.code;

async function page(projectId: string) {
  return (await prisma.page.create({ data: { workspaceId: w.workspaceId, projectId, ownerId: w.owner, title: "Page" } })).id;
}

describe("saving", () => {
  it("every place that can name a closed project refuses it, and takes an open one", async () => {
    const { workflowId } = await w.workflow(w.lena, [w.step("s1", "task.set_status", { status: "done" })]);
    const places = async (projectId: string): Promise<[string, unknown[], { projectId?: string }][]> => {
      const sectionId = await w.section(projectId, "Section");
      const fieldId = (await prisma.customField.create({ data: { projectId, name: "Size", type: "TEXT" } })).id;
      const parentPageId = await page(projectId);
      const only = (field: string, value: string) => ({ match: "all", items: [{ id: "c1", field, op: "is", value }] });
      return [
        [NO_PROJECT, [rule()], { projectId }],
        [NO_PROJECT, [rule({ trigger: { type: "task.created", config: { projectId } } })], {}],
        [NO_PROJECT, [rule({ steps: [w.step("s1", "task.create", { projectId, title: "Copy" })] })], {}],
        [NO_PROJECT, [rule({ steps: [w.step("s1", "task.move_project", { projectId })] })], {}],
        [NO_PROJECT, [rule({ conditions: only("task.projectId", projectId) })], {}],
        ["the section is not in this workspace", [rule({ conditions: only("task.sectionId", sectionId) })], {}],
        ["the custom field is not in this workspace", [rule({ steps: [w.step("s1", "task.set_custom_field", { fieldId, value: "L" })] })], {}],
        ["the page is not in this workspace", [rule({ steps: [w.step("s1", "page.create", { title: "Copy", parentPageId })] })], {}],
      ];
    };
    for (const [problem, rules, over] of await places(w.closed)) expect(answer(await save(workflowId, w.lena, rules, over))).toBe(problem);
    for (const [, rules, over] of await places(w.open)) expect(answer(await save(workflowId, w.lena, rules, { projectId: null, ...over }))).toBe("saved");
  });

  it("the owner counts too: someone who sees everything cannot point the workflow of a limited owner at a closed project", async () => {
    const { workflowId } = await w.workflow(w.lena, [w.step("s1", "task.set_status", { status: "done" })]);
    const rules = [rule({ trigger: { type: "task.created", config: { projectId: w.closed } } })];
    expect(answer(await save(workflowId, w.owner, rules))).toBe("the workflow's owner cannot open this project");
  });

  it("a rule that names something closed stays when it is left as it is; the rest of the workflow can be changed", async () => {
    const { workflowId, ruleId } = await w.workflow(w.owner, [w.step("s1", "task.create", { projectId: w.closed, title: "Copy" })], {
      trigger: { type: "task.created", config: { projectId: w.closed } },
    });
    const detail = await getWorkflowDetail(prisma, workflowId, w.lena);
    if ("error" in detail) throw new Error(detail.message);
    expect(JSON.stringify(detail)).not.toContain("ZZCLOSED");
    const [seen] = detail.rules;
    if (seen === undefined || seen.needsConversion) throw new Error("the rule is not readable");
    const { trigger, conditions, steps } = seen;

    const added = rule({ steps: [w.step("n1", "task.set_status", { status: "done" })] });
    expect(answer(await save(workflowId, w.lena, [rule({ id: ruleId, trigger, conditions, steps }), added], { name: "New name" }))).toBe("saved");
    const stored = await prisma.workflowRule.findUniqueOrThrow({ where: { id: ruleId } });
    expect(stored.trigger).toMatchObject({ type: "task.created", config: { projectId: w.closed } });

    const more = [...steps, w.step("s2", "task.add_comment", { text: "{{task.title}}" })];
    expect(answer(await save(workflowId, w.lena, [rule({ id: ruleId, trigger, conditions, steps: more })]))).toBe(NO_PROJECT);
    expect(answer(await save(workflowId, w.owner, [rule({ id: ruleId, trigger, conditions, steps: more })]))).toBe("saved");
  });

  it("the workflow of a closed project: its name can be changed, its rules cannot", async () => {
    const { workflowId, ruleId } = await w.workflow(w.owner, [w.step("s1", "task.set_status", { status: "done" })], { projectId: w.closed });
    expect(answer(await save(workflowId, w.lena, [rule({ id: ruleId })], { name: "New name" }))).toBe("saved");
    expect(answer(await save(workflowId, w.lena, [rule({ id: ruleId }), rule()]))).toBe(NO_PROJECT);
  });
});

describe("a saver who sees fewer projects than the owner", () => {
  const state = async (workflowId: string) =>
    (await prisma.workflowApproval.findMany({ where: { workflowId }, orderBy: { requestedAt: "desc" } })).map((row) => row.status);

  it("needs an approval: the item may lie in a project closed to them", async () => {
    const { workflowId } = await w.workflow(w.owner, []);
    const copy = rule({ steps: [w.step("s1", "task.create", { projectId: w.open, title: "{{task.title}}" })] });
    expect(answer(await save(workflowId, w.lena, [copy]))).toBe("saved");
    expect(await state(workflowId)).toContain("PENDING");
  });

  it("needs none in a workflow of a project they can open, nor in their own", async () => {
    const tied = await w.workflow(w.owner, [], { projectId: w.open });
    expect(answer(await save(tied.workflowId, w.lena, [rule()]))).toBe("saved");
    const own = await w.workflow(w.lena, []);
    expect(answer(await save(own.workflowId, w.lena, [rule()]))).toBe("saved");
    expect([...(await state(tied.workflowId)), ...(await state(own.workflowId))]).not.toContain("PENDING");
  });
});

describe("new, copied, handed over", () => {
  it("a new workflow for a closed project answers like one for a missing project", async () => {
    const missing = await createWorkflow(prisma, w.workspaceId, w.lena, { name: "New", projectId: "missing" });
    expect(await createWorkflow(prisma, w.workspaceId, w.lena, { name: "New", projectId: w.closed })).toEqual(missing);
    expect(missing).toMatchObject({ error: "NOT_FOUND" });
    expect(await createWorkflow(prisma, w.workspaceId, w.lena, { name: "New", projectId: w.open })).toMatchObject({ projectId: w.open });
  });

  it("a copy of a workflow that names a closed project is refused, and nothing is left behind", async () => {
    const closed = await w.workflow(w.owner, [w.step("s1", "task.create", { projectId: w.closed, title: "Copy" })]);
    const open = await w.workflow(w.owner, [w.step("s1", "task.create", { projectId: w.open, title: "Copy" })]);
    const before = await prisma.workflow.count({ where: { workspaceId: w.workspaceId } });
    expect(await duplicateWorkflow(prisma, closed.workflowId, w.lena, {})).toMatchObject({ error: "VALIDATION", details: { problem: NO_PROJECT } });
    expect(await prisma.workflow.count({ where: { workspaceId: w.workspaceId } })).toBe(before);
    expect(await duplicateWorkflow(prisma, open.workflowId, w.lena, {})).toMatchObject({ owner: { id: w.lena } });
  });

  it("a workflow goes only to an owner who can open what it names; one that names a deleted project can still be handed over", async () => {
    const closed = await w.workflow(w.owner, [w.step("s1", "task.create", { projectId: w.closed, title: "Copy" })]);
    expect(await updateWorkflow(prisma, closed.workflowId, w.owner, { ownerId: w.lena })).toMatchObject({
      error: "VALIDATION",
      message: "The new owner cannot open a project or page this workflow names",
    });
    const deleted = await w.project([], { deletedAt: new Date() });
    for (const projectId of [w.open, deleted]) {
      const other = await w.workflow(w.owner, [w.step("s1", "task.create", { projectId, title: "Copy" })]);
      expect(await updateWorkflow(prisma, other.workflowId, w.owner, { ownerId: w.lena })).toMatchObject({ owner: { id: w.lena } });
    }
  });
});

describe("an earlier version", () => {
  it("that names a closed project is restored by somebody who can open it, and refused to others", async () => {
    const { workflowId, ruleId } = await w.workflow(w.owner, [w.step("s1", "task.create", { projectId: w.closed, title: "Copy" })]);
    const version = await recordSnapshot(prisma, { entityType: "WORKFLOW", entityId: workflowId, authorId: w.owner, source: "USER", force: true });
    if (version === null) throw new Error("no version was written");
    expect(answer(await save(workflowId, w.owner, [rule({ id: ruleId })]))).toBe("saved");

    await expect(restoreSnapshot(prisma, version.id, w.lena)).rejects.toThrow(NO_PROJECT);
    await restoreSnapshot(prisma, version.id, w.owner);
    const [restored] = await prisma.workflowRule.findMany({ where: { workflowId } });
    expect(restored?.steps).toMatchObject([{ config: { projectId: w.closed } }]);
  });
});

describe("list and test", () => {
  it("the list asked for a closed project is empty; without it the workflow stands there, without a name of the project", async () => {
    const { workflowId } = await w.workflow(w.owner, [], { projectId: w.closed, name: "Reminder" });
    expect(await listWorkflows(prisma, w.workspaceId, w.lena, { projectId: w.closed })).toEqual({ data: [] });
    const all = await listWorkflows(prisma, w.workspaceId, w.lena, {});
    expect(all).toMatchObject({ data: [{ id: workflowId, name: "Reminder" }] });
    expect(JSON.stringify(all)).not.toContain("ZZCLOSED");
    expect(await listWorkflows(prisma, w.workspaceId, w.owner, { projectId: w.closed })).toMatchObject({ data: [{ id: workflowId }] });
  });

  it("a test with a task the owner cannot open says that the workflow would not run, and why", async () => {
    const { workflowId } = await w.workflow(w.lena, [w.step("s1", "task.set_status", { status: "done" })]);
    const test = async (projectId: string, userId: string) =>
      dryRunRule(prisma, workflowId, userId, { rule: rule(), item: { kind: "task", id: await w.task(projectId) } } as Parameters<typeof dryRunRule>[3]);
    expect(await test(w.closed, w.owner)).toEqual({
      data: { wouldRun: false, conditionResults: [], steps: [], reason: "The workflow's owner cannot open this project" },
    });
    expect(await test(w.closed, w.lena)).toMatchObject({ error: "NOT_FOUND" });
    expect(await test(w.open, w.owner)).toMatchObject({ data: { wouldRun: true } });
  });

  it("a test of a rule that names a project closed to the person who tests is refused like a save", async () => {
    const { workflowId } = await w.workflow(w.owner, []);
    const draft = rule({ steps: [w.step("s1", "task.create", { projectId: w.closed, title: "Copy" }) as Prisma.InputJsonObject] });
    const result = await dryRunRule(prisma, workflowId, w.lena, { rule: draft, item: { kind: "task", id: await w.task(w.open) } } as Parameters<typeof dryRunRule>[3]);
    expect(result).toMatchObject({ error: "VALIDATION_ERROR", details: { problem: NO_PROJECT } });
  });
});
