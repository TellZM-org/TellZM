/**
 * The workflow cloner (delta 04a, point 4): ids remapped through the registry, the copy
 * off and owned by the person duplicating, and a workflow that cannot be copied skipped
 * with its reason while the rest of the duplication goes on.
 *
 * The test runs the cloner on its own, so it fills the registry the way the cloners that
 * run before it would (projects, sections, tags). What it proves: the copy validates
 * against the target workspace, and a reference with no mapping skips one workflow only.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { workflowV2 } from "@axon/shared-types";
import { prisma } from "../../../__tests__/setup.js";
import workflowsCloner from "../cloners/workflows.cloner.js";
import { writeWorkflowDefinition } from "../../workflow/definition.service.js";
import { seedTwoWorkspaces } from "../../../routes/__tests__/authz-harness.js";
import type { TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";
import type { DuplicateRequest, DuplicationReport, IdRegistry } from "../types.js";

const sfx = (): string => Math.random().toString(36).slice(2, 9);

let world: TwoWorkspaceWorld;

beforeEach(async () => {
  world = await seedTwoWorkspaces();
});

function request(): DuplicateRequest {
  return {
    sourceWorkspaceId: world.a.workspace.id,
    targetCompanyId: world.b.company.id,
    actorId: world.b.owner.id,
    newName: "The Copy",
    entities: {
      roles: "skip",
      members: "skip",
      teams: "skip",
      projects: "skip",
      tables: "skip",
      processes: "skip",
      pages: "skip",
      forms: "skip",
      workflows: "include",
      custom_fields: "skip",
      tags: "skip",
      calendars: "skip",
      apps: "skip",
      whiteboards: "skip",
    },
  };
}

const emptyReport = (): DuplicationReport => ({ skippedMembers: [], droppedLinks: [] });

/** Saves a v2 definition into `workspaceId` (as the app does), with the given rules. */
async function seedWorkflow(workspaceId: string, ownerId: string, name: string, rules: workflowV2.RuleInput[], projectId: string | null) {
  const wf = await prisma.workflow.create({
    data: { workspaceId, name, createdById: ownerId, ownerId, projectId },
  });
  const result = await prisma.$transaction((tx) =>
    writeWorkflowDefinition(tx, { workflowId: wf.id, actorId: ownerId, save: { version: 1, name, projectId, rules } }),
  );
  if (!result.ok) throw new Error(`seed refused: ${result.message}`);
  return wf;
}

const tagRule = (tagId: string): workflowV2.RuleInput => ({
  trigger: { type: "task.created", config: {} },
  conditions: { match: "all", items: [] },
  steps: [{ id: "a1", kind: "action", type: "task.add_tag", config: { tagId }, stopOnError: true }],
  layout: {},
  isActive: true,
  runOnWorkflowChanges: false,
});

describe("workflows cloner (point 4)", () => {
  it("remaps the project, section and tag into the copy; the copy is off and owned by the duplicator", async () => {
    const s = sfx();
    const projectA = await prisma.project.create({ data: { workspaceId: world.a.workspace.id, name: "A", slug: `a-${s}` } });
    const sectionA = await prisma.section.create({ data: { projectId: projectA.id, name: "Doing" } });
    const tagA = await prisma.tag.create({ data: { workspaceId: world.a.workspace.id, name: `a-${s}`, color: "#111111" } });
    const projectB = await prisma.project.create({ data: { workspaceId: world.b.workspace.id, name: "B", slug: `b-${s}` } });
    const sectionB = await prisma.section.create({ data: { projectId: projectB.id, name: "Doing" } });
    const tagB = await prisma.tag.create({ data: { workspaceId: world.b.workspace.id, name: `b-${s}`, color: "#222222" } });

    const source = await seedWorkflow(world.a.workspace.id, world.a.owner.id, `wf-${s}`, [
      {
        trigger: { type: "task.created", config: { projectId: projectA.id, sectionId: sectionA.id, includeSubtasks: false } },
        conditions: { match: "all", items: [] },
        steps: [{ id: "a1", kind: "action", type: "task.add_tag", config: { tagId: tagA.id }, stopOnError: true }],
        layout: {},
        isActive: true,
        runOnWorkflowChanges: false,
      },
    ], projectA.id);

    const registry: IdRegistry = new Map([
      [projectA.id, projectB.id],
      [sectionA.id, sectionB.id],
      [tagA.id, tagB.id],
    ]);
    const report = emptyReport();
    await prisma.$transaction((tx) => workflowsCloner.create(tx, request(), registry, world.b.workspace.id, report));

    const copies = await prisma.workflow.findMany({ where: { workspaceId: world.b.workspace.id } });
    expect(copies).toHaveLength(1);
    const copy = copies[0]!;
    expect(copy.name).toBe(source.name);
    expect(copy.isActive).toBe(false);
    expect(copy.ownerId).toBe(world.b.owner.id);
    expect(copy.createdById).toBe(world.b.owner.id);
    expect(copy.projectId).toBe(projectB.id);
    expect(registry.get(source.id)).toBe(copy.id);

    const rules = await prisma.workflowRule.findMany({ where: { workflowId: copy.id }, orderBy: { sortOrder: "asc" } });
    expect(rules).toHaveLength(1);
    expect(rules[0]?.isActive).toBe(false);
    expect(rules[0]?.trigger).toMatchObject({ config: { projectId: projectB.id, sectionId: sectionB.id } });
    expect(rules[0]?.steps).toMatchObject([{ config: { tagId: tagB.id } }]);
    expect(report.droppedLinks).toEqual([]);
  });

  it("a workflow naming a tag that was not copied is skipped with its reason; the rest is copied", async () => {
    const s = sfx();
    const tagOk = await prisma.tag.create({ data: { workspaceId: world.a.workspace.id, name: `ok-${s}`, color: "#333333" } });
    const tagNotCopied = await prisma.tag.create({ data: { workspaceId: world.a.workspace.id, name: `nc-${s}`, color: "#444444" } });
    const tagOkB = await prisma.tag.create({ data: { workspaceId: world.b.workspace.id, name: `okb-${s}`, color: "#555555" } });

    const copied = await seedWorkflow(world.a.workspace.id, world.a.owner.id, `copied-${s}`, [tagRule(tagOk.id)], null);
    const skipped = await seedWorkflow(world.a.workspace.id, world.a.owner.id, `skipped-${s}`, [tagRule(tagNotCopied.id)], null);

    const registry: IdRegistry = new Map([[tagOk.id, tagOkB.id]]);
    const report = emptyReport();
    await prisma.$transaction((tx) => workflowsCloner.create(tx, request(), registry, world.b.workspace.id, report));

    const copies = await prisma.workflow.findMany({ where: { workspaceId: world.b.workspace.id } });
    expect(copies.map((row) => row.name)).toEqual([copied.name]);

    const entry = report.droppedLinks.find((link) => link.sourceId === skipped.id);
    expect(entry).toBeDefined();
    expect(entry?.linkType).toBe("workflow");
    expect(entry?.reason).toContain(`'${skipped.name}' was not copied`);
    expect(entry?.reason).toContain("refers to a tag that was not copied");
    expect(registry.has(skipped.id)).toBe(false);
  });

  it("a workflow the save refuses after remapping is deleted from the copy and skipped with the refusal", async () => {
    const s = sfx();
    const tagA = await prisma.tag.create({ data: { workspaceId: world.a.workspace.id, name: `ref-${s}`, color: "#666666" } });
    // Mapped to a tag of the source workspace: the copy's save looks it up in the target and refuses it.
    const tagStillInSource = await prisma.tag.create({ data: { workspaceId: world.a.workspace.id, name: `src-${s}`, color: "#777777" } });
    const refused = await seedWorkflow(world.a.workspace.id, world.a.owner.id, `refused-${s}`, [tagRule(tagA.id)], null);

    const registry: IdRegistry = new Map([[tagA.id, tagStillInSource.id]]);
    const report = emptyReport();
    await prisma.$transaction((tx) => workflowsCloner.create(tx, request(), registry, world.b.workspace.id, report));

    expect(await prisma.workflow.count({ where: { workspaceId: world.b.workspace.id } })).toBe(0);
    const entry = report.droppedLinks.find((link) => link.sourceId === refused.id);
    expect(entry?.reason).toContain("was not copied");
  });
});

// ─── Point 1 (review): conditions and placeholders carry ids too ─────

/** A condition group of one condition, as a rule's conditions. */
const oneCondition = (id: string, field: string, op: "is" | "contains" | "equals", value: string): workflowV2.RuleInput["conditions"] => ({
  match: "all",
  items: [{ id, field, op, value }],
});

const conditionRule = (conditions: workflowV2.RuleInput["conditions"], steps: workflowV2.Step[] = []): workflowV2.RuleInput => ({
  trigger: { type: "task.created", config: {} },
  conditions,
  steps,
  layout: {},
  isActive: true,
  runOnWorkflowChanges: false,
});

describe("workflows cloner: condition values and paths are remapped (review point 1)", () => {
  it("section, tag and assignee conditions are remapped; a member of the copy keeps the same user", async () => {
    const s = sfx();
    const projectA = await prisma.project.create({ data: { workspaceId: world.a.workspace.id, name: "A", slug: `ca-${s}` } });
    const sectionA = await prisma.section.create({ data: { projectId: projectA.id, name: "Doing" } });
    const projectB = await prisma.project.create({ data: { workspaceId: world.b.workspace.id, name: "B", slug: `cb-${s}` } });
    const sectionB = await prisma.section.create({ data: { projectId: projectB.id, name: "Doing" } });
    const tagA = await prisma.tag.create({ data: { workspaceId: world.a.workspace.id, name: `ct-${s}`, color: "#111111" } });
    const tagB = await prisma.tag.create({ data: { workspaceId: world.b.workspace.id, name: `ctb-${s}`, color: "#222222" } });
    // The assignee is a member of the copy, so the condition keeps the user.
    await prisma.workspaceMember.create({ data: { workspaceId: world.b.workspace.id, userId: world.a.member.id } });

    await seedWorkflow(world.a.workspace.id, world.a.owner.id, `conds-${s}`, [
      conditionRule({
        match: "all",
        items: [
          { id: "c1", field: "task.sectionId", op: "is", value: sectionA.id },
          { id: "c2", field: "task.tags", op: "contains", value: tagA.id },
          { id: "c3", field: "task.assigneeId", op: "is", value: world.a.member.id },
        ],
      }),
    ], null);

    const registry: IdRegistry = new Map([
      [sectionA.id, sectionB.id],
      [tagA.id, tagB.id],
    ]);
    const report = emptyReport();
    await prisma.$transaction((tx) => workflowsCloner.create(tx, request(), registry, world.b.workspace.id, report));

    const copy = await prisma.workflow.findFirstOrThrow({ where: { workspaceId: world.b.workspace.id } });
    const rule = await prisma.workflowRule.findFirstOrThrow({ where: { workflowId: copy.id } });
    expect(rule.isActive).toBe(false);
    expect(rule.conditions).toMatchObject({
      items: [
        { id: "c1", field: "task.sectionId", op: "is", value: sectionB.id },
        { id: "c2", field: "task.tags", op: "contains", value: tagB.id },
        { id: "c3", field: "task.assigneeId", op: "is", value: world.a.member.id },
      ],
    });
    expect(report.droppedLinks).toEqual([]);
  });

  it("a custom-field path and a placeholder naming a custom field are remapped", async () => {
    const s = sfx();
    const cfA = `cfa${s}`;
    const cfB = `cfb${s}`;
    // The recipient is a member of the copy, so the notification keeps it and only the field ids change.
    await prisma.workspaceMember.create({ data: { workspaceId: world.b.workspace.id, userId: world.a.member.id } });
    await seedWorkflow(world.a.workspace.id, world.a.owner.id, `cf-${s}`, [
      conditionRule(
        oneCondition("c1", `task.customFields.${cfA}`, "equals", "urgent"),
        [
          {
            id: "n1",
            kind: "action",
            type: "notification.send",
            config: {
              recipients: [{ kind: "user", userId: world.a.member.id }],
              title: `Field: {{task.customFields.${cfA}}}`,
            },
            stopOnError: true,
          },
        ],
      ),
    ], null);

    const registry: IdRegistry = new Map([[cfA, cfB]]);
    const report = emptyReport();
    await prisma.$transaction((tx) => workflowsCloner.create(tx, request(), registry, world.b.workspace.id, report));

    const copy = await prisma.workflow.findFirstOrThrow({ where: { workspaceId: world.b.workspace.id } });
    const rule = await prisma.workflowRule.findFirstOrThrow({ where: { workflowId: copy.id } });
    expect(rule.conditions).toMatchObject({ items: [{ id: "c1", field: `task.customFields.${cfB}`, op: "equals", value: "urgent" }] });
    expect(JSON.stringify(rule.steps)).toContain(`{{task.customFields.${cfB}}}`);
    expect(JSON.stringify(rule.steps)).not.toContain(cfA);
  });

  it("a condition on a person the copy does not have is dropped, the rule stays off, and the drop is reported", async () => {
    const s = sfx();
    await seedWorkflow(world.a.workspace.id, world.a.owner.id, `person-${s}`, [
      conditionRule({
        match: "all",
        items: [
          { id: "keep", field: "task.title", op: "equals", value: "Ship" },
          { id: "drop", field: "task.assigneeId", op: "is", value: world.a.owner.id },
        ],
      }),
    ], null);

    const report = emptyReport();
    await prisma.$transaction((tx) => workflowsCloner.create(tx, request(), new Map(), world.b.workspace.id, report));

    const copy = await prisma.workflow.findFirstOrThrow({ where: { workspaceId: world.b.workspace.id } });
    const rule = await prisma.workflowRule.findFirstOrThrow({ where: { workflowId: copy.id } });
    expect(rule.isActive).toBe(false);
    expect(rule.conditions).toMatchObject({ items: [{ id: "keep", field: "task.title" }] });
    const dropped = report.droppedLinks.find((link) => link.linkType === "workflow_member");
    expect(dropped?.reason).toContain("is not a member of the copy");
  });

  it("a condition naming a section that was not copied skips the workflow with its reason", async () => {
    const s = sfx();
    const project = await prisma.project.create({ data: { workspaceId: world.a.workspace.id, name: "Skip", slug: `sk-${s}` } });
    const section = await prisma.section.create({ data: { projectId: project.id, name: "Unmapped" } });
    const skipped = await seedWorkflow(world.a.workspace.id, world.a.owner.id, `unmapped-${s}`, [
      conditionRule(oneCondition("c1", "task.sectionId", "is", section.id)),
    ], null);

    const report = emptyReport();
    await prisma.$transaction((tx) => workflowsCloner.create(tx, request(), new Map(), world.b.workspace.id, report));

    expect(await prisma.workflow.count({ where: { workspaceId: world.b.workspace.id } })).toBe(0);
    const entry = report.droppedLinks.find((link) => link.sourceId === skipped.id);
    expect(entry?.linkType).toBe("workflow");
    expect(entry?.reason).toContain("refers to a section that was not copied");
  });
});
