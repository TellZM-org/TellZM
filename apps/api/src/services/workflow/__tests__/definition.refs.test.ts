/**
 * The reference rules of the definition save (delta 04a, points 2, 8, 9, 11, 12, 14, 15):
 * table fields and records, page templates, soft-deleted projects, endpoint direction,
 * placeholder scope inside branches, the omitted project, parsed configs, unconverted rules.
 *
 * Each refusal is paired with a control that the same shape passes, so a refusal means
 * the rule is doing its job and not rejecting everything.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { workflowV2 } from "@axon/shared-types";
import { prisma } from "../../../__tests__/setup.js";
import { writeWorkflowDefinition, type DefinitionProblem, type DefinitionWriteResult } from "../definition.service.js";
import { getWorkflowDetail, setRuleState, updateWorkflow } from "../workflow.service.js";
import { seedTwoWorkspaces, grantCapability } from "../../../routes/__tests__/authz-harness.js";
import type { TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";

type Rule = workflowV2.RuleInput;
type Step = workflowV2.Step;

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

function action(id: string, type: string, config: Record<string, unknown>): Step {
  return { id, kind: "action", type, config, stopOnError: true };
}

const branch = (id: string, then: Step[], otherwise: Step[]): Step => ({
  id,
  kind: "branch",
  conditions: { match: "all", items: [{ id: `${id}-c`, field: "task.status", op: "is", value: "done" }] },
  then,
  else: otherwise,
});

async function newWorkflow(world: TwoWorkspaceWorld, projectId: string | null = null) {
  return prisma.workflow.create({
    data: {
      workspaceId: world.b.workspace.id,
      name: `wf-${sfx()}`,
      createdById: world.b.owner.id,
      ownerId: world.b.owner.id,
      projectId,
    },
  });
}

async function write(workflowId: string, save: unknown, actorId: string): Promise<DefinitionWriteResult> {
  return prisma.$transaction((tx) => writeWorkflowDefinition(tx, { workflowId, save, actorId }));
}

function problemOf(result: DefinitionWriteResult): DefinitionProblem {
  if (result.ok || result.code !== "VALIDATION_ERROR") {
    throw new Error(`expected a VALIDATION_ERROR, got ${JSON.stringify(result)}`);
  }
  return result.details;
}

let world: TwoWorkspaceWorld;

beforeEach(async () => {
  world = await seedTwoWorkspaces();
});

// ─── Point 2: table fields, records, page templates ──────────────────

describe("record and table-field references (point 2)", () => {
  async function table(workspaceId: string) {
    return prisma.baseTable.create({ data: { workspaceId, name: `t-${sfx()}`, createdById: world.b.owner.id } });
  }
  async function field(tableId: string) {
    return prisma.baseField.create({
      data: { tableId, name: `f-${sfx()}`, type: "text", config: {}, position: 0 },
    });
  }

  it("a record.create value keyed by a field of another table is refused, naming the values field", async () => {
    const t1 = await table(world.b.workspace.id);
    const t2 = await table(world.b.workspace.id);
    const f2 = await field(t2.id);
    const wf = await newWorkflow(world);
    const result = await write(
      wf.id,
      { version: 1, name: "wf", rules: [rule({ steps: [action("rc1", "record.create", { tableId: t1.id, values: { [f2.id]: "x" } })] })] },
      world.b.owner.id,
    );
    const problem = problemOf(result);
    expect(problem).toMatchObject({ ruleIndex: 0, stepId: "rc1", field: "values" });
    expect(problem.problem).toContain("is not a field of this table");
  });

  it("control: a record.create value keyed by a field of its own table is accepted", async () => {
    const t1 = await table(world.b.workspace.id);
    const f1 = await field(t1.id);
    const wf = await newWorkflow(world);
    const result = await write(
      wf.id,
      { version: 1, name: "wf", rules: [rule({ steps: [action("rc1", "record.create", { tableId: t1.id, values: { [f1.id]: "x" } })] })] },
      world.b.owner.id,
    );
    expect(result.ok, JSON.stringify(result)).toBe(true);
  });

  it("a record.update recordId that is a row of another table is refused; a template is accepted", async () => {
    const t1 = await table(world.b.workspace.id);
    const t2 = await table(world.b.workspace.id);
    const f1 = await field(t1.id);
    const foreignRow = await prisma.baseRecord.create({
      data: { tableId: t2.id, values: {}, createdById: world.b.owner.id },
    });
    const wf = await newWorkflow(world);
    const refused = await write(
      wf.id,
      {
        version: 1,
        name: "wf",
        rules: [
          rule({
            steps: [action("ru1", "record.update", { tableId: t1.id, recordId: foreignRow.id, values: { [f1.id]: "x" } })],
          }),
        ],
      },
      world.b.owner.id,
    );
    expect(problemOf(refused)).toMatchObject({ ruleIndex: 0, stepId: "ru1", field: "recordId" });

    // A template is not looked up: the executor resolves it and scopes by the table.
    const accepted = await write(
      wf.id,
      {
        version: 1,
        name: "wf",
        rules: [
          rule({
            steps: [action("ru1", "record.update", { tableId: t1.id, recordId: "{{task.title}}", values: { [f1.id]: "x" } })],
          }),
        ],
      },
      world.b.owner.id,
    );
    expect(accepted.ok, JSON.stringify(accepted)).toBe(true);
  });

  it("a private page template of another workspace is refused; a public published one is accepted", async () => {
    const privateTemplate = await prisma.pageTemplate.create({
      data: {
        workspaceId: world.a.workspace.id,
        name: `private-${sfx()}`,
        visibility: "workspace",
        status: "published",
        authorId: world.a.owner.id,
      },
    });
    const publicTemplate = await prisma.pageTemplate.create({
      data: {
        workspaceId: null,
        name: `public-${sfx()}`,
        visibility: "public",
        status: "published",
        authorId: world.a.owner.id,
      },
    });
    const wf = await newWorkflow(world);
    const refused = await write(
      wf.id,
      { version: 1, name: "wf", rules: [rule({ steps: [action("p1", "page.create", { title: "Hi", templateId: privateTemplate.id })] })] },
      world.b.owner.id,
    );
    expect(problemOf(refused)).toMatchObject({ ruleIndex: 0, stepId: "p1", field: "templateId" });

    const accepted = await write(
      wf.id,
      { version: 1, name: "wf", rules: [rule({ steps: [action("p1", "page.create", { title: "Hi", templateId: publicTemplate.id })] })] },
      world.b.owner.id,
    );
    expect(accepted.ok, JSON.stringify(accepted)).toBe(true);
  });
});

// ─── Point 8: soft-deleted rows, endpoint direction ──────────────────

describe("soft-deleted rows and endpoint direction (point 8)", () => {
  it("a soft-deleted project is refused as the workflow's project", async () => {
    const project = await prisma.project.create({
      data: { workspaceId: world.b.workspace.id, name: "gone", slug: `gone-${sfx()}`, deletedAt: new Date() },
    });
    const wf = await newWorkflow(world);
    const result = await write(wf.id, { version: 1, name: "wf", projectId: project.id, rules: [] }, world.b.owner.id);
    expect(problemOf(result)).toMatchObject({ ruleIndex: null, field: "projectId" });
  });

  it("an outbound endpoint in the inbound trigger is refused; an inbound one is accepted", async () => {
    const outbound = await prisma.webhookEndpoint.create({
      data: { workspaceId: world.b.workspace.id, name: "o", secret: "s", url: "https://hooks.example.net/o", events: [], isInbound: false },
    });
    const inbound = await prisma.webhookEndpoint.create({
      data: { workspaceId: world.b.workspace.id, name: "i", secret: "s", isInbound: true, events: [] },
    });
    const wf = await newWorkflow(world);
    const trigger = (endpointId: string): Rule =>
      rule({ trigger: { type: "webhook.received", config: { endpointId } } });

    const refused = await write(wf.id, { version: 1, name: "wf", rules: [trigger(outbound.id)] }, world.b.owner.id);
    expect(problemOf(refused)).toMatchObject({ ruleIndex: 0, field: "endpointId" });
    expect(problemOf(refused).problem).toContain("is not an inbound endpoint");

    const accepted = await write(wf.id, { version: 1, name: "wf", rules: [trigger(inbound.id)] }, world.b.owner.id);
    expect(accepted.ok, JSON.stringify(accepted)).toBe(true);
  });

  it("an inbound endpoint in webhook.deliver is refused; an outbound one is accepted", async () => {
    const outbound = await prisma.webhookEndpoint.create({
      data: { workspaceId: world.b.workspace.id, name: "o2", secret: "s", url: "https://hooks.example.net/o2", events: [], isInbound: false },
    });
    const inbound = await prisma.webhookEndpoint.create({
      data: { workspaceId: world.b.workspace.id, name: "i2", secret: "s", isInbound: true, events: [] },
    });
    const wf = await newWorkflow(world);
    const deliver = (endpointId: string) => rule({ steps: [action("d1", "webhook.deliver", { endpointId })] });

    const refused = await write(wf.id, { version: 1, name: "wf", rules: [deliver(inbound.id)] }, world.b.owner.id);
    expect(problemOf(refused)).toMatchObject({ ruleIndex: 0, stepId: "d1", field: "endpointId" });
    expect(problemOf(refused).problem).toContain("is not an outbound endpoint");

    const accepted = await write(wf.id, { version: 1, name: "wf", rules: [deliver(outbound.id)] }, world.b.owner.id);
    expect(accepted.ok, JSON.stringify(accepted)).toBe(true);
  });
});

// ─── Point 12: placeholder scope in branches ─────────────────────────

describe("a step reads steps.<id>.* only for steps that always ran before it (point 12)", () => {
  const readsN2 = (id: string, title = "After {{steps.n2.result}}"): Step => notify(id, world.b.owner.id, title);
  const readsN1 = (id: string): Step => notify(id, world.b.owner.id, "After {{steps.n1.result}}");

  it("a step in a branch's then cannot read a step of the branch's else", async () => {
    const wf = await newWorkflow(world);
    const result = await write(
      wf.id,
      {
        version: 1,
        name: "wf",
        rules: [rule({ steps: [branch("b1", [readsN2("n1")], [notify("n2", world.b.owner.id)])] })],
      },
      world.b.owner.id,
    );
    expect(problemOf(result)).toMatchObject({ ruleIndex: 0, stepId: "n1" });
  });

  it("a step after a branch cannot read a step inside one of the branch's lists", async () => {
    const wf = await newWorkflow(world);
    const result = await write(
      wf.id,
      {
        version: 1,
        name: "wf",
        rules: [rule({ steps: [branch("b1", [notify("n2", world.b.owner.id)], []), readsN2("n3")] })],
      },
      world.b.owner.id,
    );
    expect(problemOf(result)).toMatchObject({ ruleIndex: 0, stepId: "n3" });
  });

  it("control: a step inside a branch may read an earlier step of the list around it", async () => {
    const wf = await newWorkflow(world);
    const result = await write(
      wf.id,
      {
        version: 1,
        name: "wf",
        rules: [rule({ steps: [notify("n1", world.b.owner.id), branch("b1", [readsN1("n2")], [])] })],
      },
      world.b.owner.id,
    );
    expect(result.ok, JSON.stringify(result)).toBe(true);
  });
});

// ─── Point 11: the omitted project ───────────────────────────────────

describe("an omitted projectId keeps the project; an explicit null clears it (point 11)", () => {
  it("a save without projectId keeps it, and a save with null clears it", async () => {
    const project = await prisma.project.create({
      data: { workspaceId: world.b.workspace.id, name: "keep", slug: `keep-${sfx()}` },
    });
    const wf = await newWorkflow(world, project.id);

    const kept = await write(wf.id, { version: 1, name: "renamed", rules: [] }, world.b.owner.id);
    expect(kept.ok, JSON.stringify(kept)).toBe(true);
    expect((await prisma.workflow.findUniqueOrThrow({ where: { id: wf.id } })).projectId).toBe(project.id);

    const cleared = await write(wf.id, { version: 2, name: "renamed", projectId: null, rules: [] }, world.b.owner.id);
    expect(cleared.ok, JSON.stringify(cleared)).toBe(true);
    expect((await prisma.workflow.findUniqueOrThrow({ where: { id: wf.id } })).projectId).toBeNull();
  });
});

// ─── Point 9: the parsed configs are what is stored ──────────────────

describe("the configs stored are the parsed ones (point 9)", () => {
  it("a key the trigger's catalogue does not know is not stored", async () => {
    const wf = await newWorkflow(world);
    const result = await write(
      wf.id,
      { version: 1, name: "wf", rules: [rule({ trigger: { type: "task.created", config: { bogus: 1 } } })] },
      world.b.owner.id,
    );
    if (!result.ok) throw new Error(JSON.stringify(result));
    const stored = result.workflow.rules[0]?.trigger as { config: Record<string, unknown> } | undefined;
    expect(stored?.config).not.toHaveProperty("bogus");
  });
});

// ─── Point 15: unconverted rules ─────────────────────────────────────

describe("rules saved before the rebuild (point 15)", () => {
  it("a save is refused with WORKFLOW_NEEDS_CONVERSION while a schema-version-1 rule is left", async () => {
    const wf = await newWorkflow(world);
    await prisma.workflowRule.create({
      data: {
        workflowId: wf.id,
        trigger: { type: "task_created" },
        conditions: [],
        // A rule saved before the rebuild: version 1 is what this test is about.
        schemaVersion: 1,
      },
    });
    const result = await write(wf.id, { version: 1, name: "wf", rules: [] }, world.b.owner.id);
    expect(result.ok).toBe(false);
    if (result.ok || result.code !== "WORKFLOW_NEEDS_CONVERSION") throw new Error(JSON.stringify(result));
    expect(result.details.unconvertedRules).toBe(1);
    expect(await prisma.workflowRule.count({ where: { workflowId: wf.id } })).toBe(1);
  });

  it("the detail lists such a rule read-only, with needsConversion true", async () => {
    const wf = await newWorkflow(world);
    await prisma.workflowRule.create({
      data: {
        workflowId: wf.id,
        trigger: { type: "task_created" },
        conditions: [],
        // A rule saved before the rebuild: version 1 is what this test is about.
        schemaVersion: 1,
      },
    });
    const detail = await getWorkflowDetail(prisma, wf.id, world.b.owner.id);
    if ("error" in detail) throw new Error(detail.message);
    expect(detail.rules).toHaveLength(1);
    expect(detail.rules[0]).toMatchObject({ needsConversion: true });
  });
});

// ─── Point 14: rule state on a rule that is gone ─────────────────────

describe("setRuleState on a rule that no longer exists (point 14)", () => {
  it("answers NOT_FOUND, not an error", async () => {
    const wf = await newWorkflow(world);
    const rowRule = await prisma.workflowRule.create({
      data: {
        workflowId: wf.id,
        trigger: { type: "task.created", config: {} },
        conditions: { match: "all", items: [] },
        steps: [],
        layout: {},
        schemaVersion: 2,
      },
    });
    await prisma.workflowRule.delete({ where: { id: rowRule.id } });
    const result = await setRuleState(prisma, wf.id, rowRule.id, world.b.owner.id, true);
    expect(result).toEqual({ error: "NOT_FOUND", message: "Rule not found" });
  });
});

// ─── Point 6 (service side): the owner rule ──────────────────────────

describe("the owner rule of a header change (point 6)", () => {
  it("the owner change with a non-admin target is accepted for a member; an admin target is refused", async () => {
    // updateWorkflow needs the editor rule; the built-in Member role does not hold it.
    await grantCapability(world.a.workspace.id, world.a.member.id, "manage_workflows");
    const wf = await prisma.workflow.create({
      data: {
        workspaceId: world.a.workspace.id,
        name: `owner-${sfx()}`,
        createdById: world.a.member.id,
        ownerId: world.a.member.id,
      },
    });
    const refused = await updateWorkflow(prisma, wf.id, world.a.member.id, { ownerId: world.a.owner.id });
    expect(refused).toMatchObject({ error: "FORBIDDEN" });

    const accepted = await updateWorkflow(prisma, wf.id, world.a.member.id, { ownerId: world.a.limited.id });
    expect("error" in accepted).toBe(false);
  });
});

// ─── Point 3: space_entry.set_field writes a field of the trigger's space ─

describe("space_entry.set_field — the field must belong to the trigger's space (point 3)", () => {
  /** A space in workspace B with its own table and one text field. */
  async function spaceWithField(label: string) {
    const s = sfx();
    const tbl = await prisma.baseTable.create({
      data: { workspaceId: world.b.workspace.id, name: `${label}-${s}`, createdById: world.b.owner.id },
    });
    const space = await prisma.space.create({
      data: {
        workspaceId: world.b.workspace.id,
        tableId: tbl.id,
        name: `${label}-${s}`,
        slug: `${label}-${s}`,
        createdById: world.b.owner.id,
      },
    });
    const fld = await prisma.baseField.create({
      data: { tableId: tbl.id, name: `status-${s}`, type: "text", config: {}, position: 0 },
    });
    return { space, field: fld };
  }

  const spaceRule = (spaceId: string, steps: Step[]) =>
    rule({ trigger: { type: "space_entry.created", config: { spaceId } }, steps });

  it("a space-entry trigger may set a field of its own space (control)", async () => {
    const own = await spaceWithField("own");
    const wf = await newWorkflow(world);
    const result = await write(
      wf.id,
      {
        version: 1,
        name: "wf",
        rules: [spaceRule(own.space.id, [action("se1", "space_entry.set_field", { fieldId: own.field.id, value: "done" })])],
      },
      world.b.owner.id,
    );
    expect(result.ok, JSON.stringify(result)).toBe(true);
  });

  it("a space-entry trigger may not set a field of another space: refused, naming the field", async () => {
    const watched = await spaceWithField("watched");
    const other = await spaceWithField("other");
    const wf = await newWorkflow(world);
    const result = await write(
      wf.id,
      {
        version: 1,
        name: "wf",
        rules: [spaceRule(watched.space.id, [action("se1", "space_entry.set_field", { fieldId: other.field.id, value: "done" })])],
      },
      world.b.owner.id,
    );
    const problem = problemOf(result);
    expect(problem).toMatchObject({ ruleIndex: 0, stepId: "se1", field: "fieldId" });
    expect(problem.problem).toContain("is not in the chosen space");
  });

  it("a rule whose trigger is not a space-entry trigger refuses the step", async () => {
    const own = await spaceWithField("not-a-space-trigger");
    const wf = await newWorkflow(world);
    const result = await write(
      wf.id,
      {
        version: 1,
        name: "wf",
        rules: [rule({ steps: [action("se1", "space_entry.set_field", { fieldId: own.field.id, value: "done" })] })],
      },
      world.b.owner.id,
    );
    const problem = problemOf(result);
    expect(problem).toMatchObject({ ruleIndex: 0, stepId: "se1", field: "fieldId" });
    expect(problem.problem).toBe("Set entry field needs a space-entry trigger");
  });

  it("the changed fields of a space-entry update must belong to the chosen space: another space's field is refused", async () => {
    const watched = await spaceWithField("upd-watched");
    const other = await spaceWithField("upd-other");
    const wf = await newWorkflow(world);
    const result = await write(
      wf.id,
      {
        version: 1,
        name: "wf",
        rules: [
          rule({
            trigger: { type: "space_entry.updated", config: { spaceId: watched.space.id, fieldIds: [other.field.id] } },
          }),
        ],
      },
      world.b.owner.id,
    );
    const problem = problemOf(result);
    expect(problem).toMatchObject({ ruleIndex: 0, field: "fieldIds" });
    expect(problem.problem).toContain("is not in the chosen space");
  });

  it("control: the changed fields of a space-entry update from the chosen space are accepted", async () => {
    const own = await spaceWithField("upd-own");
    const wf = await newWorkflow(world);
    const result = await write(
      wf.id,
      {
        version: 1,
        name: "wf",
        rules: [
          rule({
            trigger: { type: "space_entry.updated", config: { spaceId: own.space.id, fieldIds: [own.field.id] } },
          }),
        ],
      },
      world.b.owner.id,
    );
    expect(result.ok, JSON.stringify(result)).toBe(true);
  });
});

// ─── Point 2 (review): a disabled endpoint or an archived process template is refused ─

describe("a disabled endpoint or an archived process template is refused (review point 2)", () => {
  async function endpoint(disabled: boolean) {
    return prisma.webhookEndpoint.create({
      data: {
        workspaceId: world.b.workspace.id,
        name: `out-${sfx()}`,
        secret: "wbk_test",
        url: "https://hooks.example.net/out",
        events: [],
        isInbound: false,
        disabledAt: disabled ? new Date() : null,
      },
    });
  }

  /** A process template in workspace B, its trigger form and master table, in the given status. */
  async function template(status: string, archivedAt: Date | null) {
    const s = sfx();
    const tbl = await prisma.baseTable.create({
      data: { workspaceId: world.b.workspace.id, name: `pt-${s}`, createdById: world.b.owner.id },
    });
    const form = await prisma.form.create({
      data: {
        workspaceId: world.b.workspace.id,
        slug: `pf-${s}`,
        name: "Trigger",
        tableId: tbl.id,
        fields: [],
        fieldMappings: {},
        createdById: world.b.owner.id,
      },
    });
    return prisma.formProcessTemplate.create({
      data: {
        workspaceId: world.b.workspace.id,
        name: `process-${s}`,
        status,
        archivedAt,
        triggerFormId: form.id,
        triggerFormRef: "trigger",
        masterTableId: tbl.id,
        nodes: [],
        edges: [],
        createdById: world.b.owner.id,
      },
    });
  }

  const deliverTo = (endpointId: string) =>
    rule({ steps: [action("d1", "webhook.deliver", { endpointId })] });

  it("a disabled outbound endpoint in webhook.deliver is refused, naming the endpoint field", async () => {
    const off = await endpoint(true);
    const wf = await newWorkflow(world);
    const result = await write(wf.id, { version: 1, name: "wf", rules: [deliverTo(off.id)] }, world.b.owner.id);
    const problem = problemOf(result);
    expect(problem).toMatchObject({ ruleIndex: 0, stepId: "d1", field: "endpointId" });
    expect(problem.problem).toBe("is disabled");
  });

  it("control: an enabled outbound endpoint of this workspace is accepted", async () => {
    const on = await endpoint(false);
    const wf = await newWorkflow(world);
    const result = await write(wf.id, { version: 1, name: "wf", rules: [deliverTo(on.id)] }, world.b.owner.id);
    expect(result.ok, JSON.stringify(result)).toBe(true);
  });

  it("an archived process template (status ARCHIVED) is refused in form_process.start", async () => {
    const archived = await template("ARCHIVED", null);
    const wf = await newWorkflow(world);
    const result = await write(
      wf.id,
      { version: 1, name: "wf", rules: [rule({ steps: [action("p1", "form_process.start", { templateId: archived.id })] })] },
      world.b.owner.id,
    );
    const problem = problemOf(result);
    expect(problem).toMatchObject({ ruleIndex: 0, stepId: "p1", field: "templateId" });
    expect(problem.problem).toBe("is archived");
  });

  it("an archived process template (archivedAt set) is refused too", async () => {
    const archived = await template("PUBLISHED", new Date());
    const wf = await newWorkflow(world);
    const result = await write(
      wf.id,
      { version: 1, name: "wf", rules: [rule({ steps: [action("p1", "form_process.start", { templateId: archived.id })] })] },
      world.b.owner.id,
    );
    expect(problemOf(result).problem).toBe("is archived");
  });

  it("control: a published template is accepted", async () => {
    const live = await template("PUBLISHED", null);
    const wf = await newWorkflow(world);
    const result = await write(
      wf.id,
      { version: 1, name: "wf", rules: [rule({ steps: [action("p1", "form_process.start", { templateId: live.id })] })] },
      world.b.owner.id,
    );
    expect(result.ok, JSON.stringify(result)).toBe(true);
  });
});
