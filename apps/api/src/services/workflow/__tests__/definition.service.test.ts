/**
 * The atomic definition save (spec 080, T017): validation before any write,
 * the version guard, the round trip, and the reference, placeholder and status
 * checks. Runs against the test database.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { workflowV2 } from "@axon/shared-types";
import { prisma } from "../../../__tests__/setup.js";
import {
  writeWorkflowDefinition,
  type DefinitionProblem,
  type DefinitionWriteResult,
} from "../definition.service.js";
import { seedTwoWorkspaces } from "../../../routes/__tests__/authz-harness.js";
import type { TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";

type Rule = workflowV2.RuleInput;
type Step = workflowV2.Step;
type Save = workflowV2.WorkflowDefinitionSave;

const sfx = (): string => Math.random().toString(36).slice(2, 9);

function rule(overrides: Partial<Rule> = {}): Rule {
  return {
    trigger: { type: "task.created", config: {} },
    conditions: { match: "all", items: [] },
    steps: [],
    layout: {},
    isActive: false,
    runOnWorkflowChanges: false,
    ...overrides,
  };
}

function notify(id: string, userId: string, title = "Created: {{task.title}}"): Step {
  return {
    id,
    kind: "action",
    type: "notification.send",
    config: { recipients: [{ kind: "user", userId }], title },
    stopOnError: true,
  };
}

function setStatus(id: string, status: string): Step {
  return { id, kind: "action", type: "task.set_status", config: { status }, stopOnError: true };
}

function save(version: number, rules: Rule[], projectId: string | null = null): Save {
  return { version, name: "Workflow", projectId, rules };
}

async function newWorkflow(world: TwoWorkspaceWorld): Promise<{ id: string }> {
  return prisma.workflow.create({
    data: {
      workspaceId: world.b.workspace.id,
      name: "Workflow under test",
      createdById: world.b.owner.id,
      ownerId: world.b.owner.id,
    },
  });
}

async function write(workflowId: string, input: Save, actorId: string): Promise<DefinitionWriteResult> {
  return prisma.$transaction((tx) => writeWorkflowDefinition(tx, { workflowId, save: input, actorId }));
}

/** The problem a refused save reports. Fails the test when the save was accepted or refused for another reason. */
function problemOf(result: DefinitionWriteResult): DefinitionProblem {
  if (result.ok || result.code !== "VALIDATION_ERROR") {
    throw new Error(`expected a VALIDATION_ERROR, got ${JSON.stringify(result)}`);
  }
  return result.details;
}

describe("writeWorkflowDefinition", () => {
  let world: TwoWorkspaceWorld;

  beforeEach(async () => {
    world = await seedTwoWorkspaces();
  });

  it("a save whose third rule is invalid writes nothing (SC-003)", async () => {
    const wf = await newWorkflow(world);
    const owner = world.b.owner.id;
    const first = await write(
      wf.id,
      save(1, [rule({ steps: [notify("n1", owner)] }), rule()]),
      owner,
    );
    expect(first.ok).toBe(true);
    const before = await prisma.workflowRule.findMany({ where: { workflowId: wf.id }, orderBy: { sortOrder: "asc" } });

    const bad = rule({ steps: [{ id: "x1", kind: "action", type: "nope.run", config: {}, stopOnError: true }] });
    const result = await write(wf.id, save(2, [rule({ steps: [notify("n1", owner)] }), rule(), bad]), owner);

    const problem = problemOf(result);
    expect(problem.ruleIndex).toBe(2);
    expect(problem.stepId).toBe("x1");
    expect(problem.field).toBe("type");

    const after = await prisma.workflowRule.findMany({ where: { workflowId: wf.id }, orderBy: { sortOrder: "asc" } });
    expect(after).toEqual(before);
    const stored = await prisma.workflow.findUniqueOrThrow({ where: { id: wf.id } });
    expect(stored.version).toBe(2);
  });

  it("ids, order, isActive, branch steps and layout survive a save then a load (SC-002)", async () => {
    const wf = await newWorkflow(world);
    const owner = world.b.owner.id;
    const branch: Step = {
      id: "b1",
      kind: "branch",
      conditions: { match: "all", items: [{ id: "c1", field: "task.status", op: "is", value: "done" }] },
      then: [notify("n2", owner)],
      else: [setStatus("s2", "todo")],
    };
    const saved = await write(
      wf.id,
      save(1, [
        rule({ steps: [branch], layout: { b1: { x: 10, y: 20 }, trigger: { x: 0, y: 0 } }, isActive: true }),
        rule({ steps: [setStatus("s3", "done")], runOnWorkflowChanges: true }),
      ]),
      owner,
    );
    if (!saved.ok) throw new Error(saved.message);

    const rows = await prisma.workflowRule.findMany({ where: { workflowId: wf.id }, orderBy: { sortOrder: "asc" } });
    expect(rows.map((row) => row.id)).toEqual(saved.workflow.rules.map((row) => row.id));
    expect(rows[0]?.steps).toEqual([branch]);
    expect(rows[0]?.layout).toEqual({ b1: { x: 10, y: 20 }, trigger: { x: 0, y: 0 } });
    expect(rows[0]?.isActive).toBe(true);
    expect(rows[1]?.isActive).toBe(false);
    expect(rows[1]?.runOnWorkflowChanges).toBe(true);
    expect(rows.every((row) => row.schemaVersion === 2)).toBe(true);

    // Saving the same rules again keeps their ids: update, not create.
    const ids = rows.map((row) => row.id);
    const again = await write(
      wf.id,
      save(2, [
        rule({ id: ids[0], steps: [branch], layout: { b1: { x: 10, y: 20 } }, isActive: true }),
        rule({ id: ids[1], steps: [setStatus("s3", "done")], runOnWorkflowChanges: true }),
      ]),
      owner,
    );
    if (!again.ok) throw new Error(again.message);
    expect(again.workflow.rules.map((row) => row.id)).toEqual(ids);
  });

  it("a stale version answers WORKFLOW_VERSION_CONFLICT with the current version", async () => {
    const wf = await newWorkflow(world);
    const result = await write(wf.id, save(0, [rule()]), world.b.owner.id);
    expect(result.ok).toBe(false);
    if (result.ok || result.code !== "WORKFLOW_VERSION_CONFLICT") throw new Error("expected a version conflict");
    expect(result.details.currentVersion).toBe(1);
    expect((await prisma.workflowRule.count({ where: { workflowId: wf.id } }))).toBe(0);
  });

  it("an id from another workspace is refused, naming the rule, the step and the field", async () => {
    const wf = await newWorkflow(world);
    const result = await write(
      wf.id,
      save(1, [rule({ steps: [notify("n1", world.a.owner.id)] })]),
      world.b.owner.id,
    );
    const problem = problemOf(result);
    expect(problem.ruleIndex).toBe(0);
    expect(problem.stepId).toBe("n1");
    expect(problem.field).toBe("recipients");
    expect(problem.problem).toContain("not an active member of this workspace");
  });

  it("an unknown placeholder is refused, naming the step and the field; a known one is accepted", async () => {
    const wf = await newWorkflow(world);
    const refused = await write(
      wf.id,
      save(1, [rule({ steps: [notify("n1", world.b.owner.id, "Hi {{webhook.nope}}")] })]),
      world.b.owner.id,
    );
    const problem = problemOf(refused);
    expect(problem.stepId).toBe("n1");
    expect(problem.field).toBe("title");
    expect(problem.problem).toContain("{{webhook.nope}}");

    const accepted = await write(
      wf.id,
      save(1, [rule({ steps: [notify("n1", world.b.owner.id, "Hi {{task.title}}")] })]),
      world.b.owner.id,
    );
    expect(accepted.ok).toBe(true);
  });

  it("a placeholder the trigger does not offer is refused; the common paths and a date expression are accepted (T083)", async () => {
    const owner = world.b.owner.id;
    const refused = await write(
      (await newWorkflow(world)).id,
      save(1, [rule({ steps: [notify("n1", owner, "Hi {{task.nonexistent}}")] })]),
      owner,
    );
    expect(problemOf(refused)).toMatchObject({ stepId: "n1", field: "title" });
    expect(problemOf(refused).problem).toContain("{{task.nonexistent}}");

    for (const title of ["{{task.title}}", "{{assignee.name}}", "{{today + 7d}}"]) {
      const accepted = await write((await newWorkflow(world)).id, save(1, [rule({ steps: [notify("n1", owner, title)] })]), owner);
      expect(accepted.ok, title).toBe(true);
    }
  });

  it("a step may read the output of an earlier step, but not of a later one", async () => {
    const wf = await newWorkflow(world);
    const owner = world.b.owner.id;
    const earlier = await write(
      wf.id,
      save(1, [rule({ steps: [notify("n1", owner), notify("n2", owner, "After {{steps.n1.result}}")] })]),
      owner,
    );
    expect(earlier.ok).toBe(true);

    const later = await write(
      wf.id,
      save(2, [rule({ steps: [notify("n1", owner, "Too early {{steps.n2.result}}"), notify("n2", owner)] })]),
      owner,
    );
    expect(problemOf(later).stepId).toBe("n1");
  });

  it("a status the project does not have is refused, naming the step; a valid one is accepted", async () => {
    const project = await prisma.project.create({
      data: { workspaceId: world.b.workspace.id, name: "Project", slug: `p-${sfx()}` },
    });
    const wf = await newWorkflow(world);
    const refused = await write(
      wf.id,
      save(1, [rule({ steps: [setStatus("s1", "bogus")] })], project.id),
      world.b.owner.id,
    );
    const problem = problemOf(refused);
    expect(problem.stepId).toBe("s1");
    expect(problem.field).toBe("status");
    expect(problem.problem).toContain("is not a status of this project");

    const accepted = await write(
      wf.id,
      save(1, [rule({ steps: [setStatus("s1", "done")] })], project.id),
      world.b.owner.id,
    );
    expect(accepted.ok).toBe(true);
  });

  it("a save of 26 rules is refused", async () => {
    const wf = await newWorkflow(world);
    const rules = Array.from({ length: 26 }, () => rule());
    const problem = problemOf(await write(wf.id, save(1, rules), world.b.owner.id));
    expect(problem.ruleIndex).toBeNull();
    expect(problem.field).toBe("rules");
    expect((await prisma.workflowRule.count({ where: { workflowId: wf.id } }))).toBe(0);
  });
});
