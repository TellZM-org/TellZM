/**
 * Recipes (spec 080, T110, FR-045, SC-009).
 *
 * - the six recipes are offered, each with its settings;
 * - each recipe, with sample settings, creates a workflow that is off and holds its one rule (saved through the
 *   normal save path), and that rule would run on a sample of its trigger (a dry run through the test service);
 * - settings that do not check (an unknown recipe, a missing project) create nothing.
 */
import { describe, it, expect } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import {
  buildFixture,
  makeTask,
  seedSpaceEntry,
  uniq,
  type Fixture,
} from "../../../__tests__/workflow-triggers.harness.js";
import { createWorkflow, type ServiceFailure } from "../workflow.service.js";
import { dryRunRule } from "../test.service.js";
import { RECIPE_KEYS, recipeNamed, recipeViews } from "../recipes.js";

/** A form of the workspace, with a table and a title field, as the forms suites build them. */
async function seedForm(fx: Fixture): Promise<string> {
  const table = await prisma.baseTable.create({
    data: { workspaceId: fx.workspaceId, name: uniq("form-table"), createdById: fx.ownerId, updatedAt: new Date() },
  });
  const title = await prisma.baseField.create({
    data: { tableId: table.id, name: "Title", type: "text", config: {}, position: 0, isPrimary: true },
  });
  const form = await prisma.form.create({
    data: {
      workspaceId: fx.workspaceId,
      slug: uniq("form"),
      name: uniq("Intake"),
      status: "published",
      tableId: table.id,
      fields: [{ key: "title", type: "text", label: "Title", required: false }],
      fieldMappings: [{ formFieldKey: "title", targetFieldId: title.id }],
      createdById: fx.ownerId,
    },
  });
  return form.id;
}

type Case = {
  key: string;
  inputs: Record<string, unknown>;
  trigger: string;
  /** The item the trigger watches, for an item-based trigger (a task, a form submission, a space entry). */
  item?: { kind: "task" | "submission" | "entry"; id: string };
  sample?: { before?: Record<string, unknown>; after?: Record<string, unknown>; data?: Record<string, unknown> };
};

/** A submission of the form, as a real row: the dry run reads it as the item the form trigger watches. */
async function seedSubmission(formId: string): Promise<string> {
  const row = await prisma.formSubmission.create({
    data: { formId, values: { title: "Hello" }, targetType: "record", targetId: uniq("target") },
  });
  return row.id;
}

/** The six recipes with sample settings, each on the trigger it names, with an item where the trigger watches one. */
async function casesFor(fx: Fixture): Promise<Case[]> {
  const formId = await seedForm(fx);
  const submissionId = await seedSubmission(formId);
  const entry = await seedSpaceEntry(fx, "Entry");
  const space = await prisma.space.findUniqueOrThrow({ where: { id: entry.spaceId }, select: { tableId: true } });
  const field = await prisma.baseField.findFirstOrThrow({ where: { tableId: space.tableId, isPrimary: true } });
  const task = await makeTask(fx, { status: "in_progress" });
  return [
    {
      key: "notify_creator_when_done",
      inputs: { projectId: fx.alpha },
      trigger: "task.completed",
      item: { kind: "task", id: task.id },
      sample: { before: { status: "in_progress" }, after: { status: "done" } },
    },
    {
      key: "remind_assignee_overdue",
      inputs: { projectId: fx.alpha },
      trigger: "task.overdue",
      item: { kind: "task", id: task.id },
    },
    {
      key: "remind_assignee_before_due",
      inputs: { projectId: fx.alpha, days: 2 },
      trigger: "task.due_soon",
      item: { kind: "task", id: task.id },
      sample: { data: { days: 2 } },
    },
    {
      key: "task_from_form_submission",
      inputs: { formId, projectId: fx.alpha },
      trigger: "form.submitted",
      // No sample `data`: the dry run derives the form's id from the picked submission, as the publisher does.
      item: { kind: "submission", id: submissionId },
    },
    {
      key: "set_field_on_status_change",
      inputs: { spaceId: entry.spaceId, toStatus: "done", fieldId: field.id, value: "Closed" },
      trigger: "space_entry.status_changed",
      item: { kind: "entry", id: entry.entryId },
      sample: { before: { status: "open" }, after: { status: "done" } },
    },
    // A schedule has no item: its dry run uses the sample alone.
    { key: "weekly_review_every_monday", inputs: { projectId: fx.alpha }, trigger: "schedule" },
  ];
}

function isFailure(value: unknown): value is ServiceFailure {
  return typeof value === "object" && value !== null && "error" in value;
}

describe("workflow recipes", () => {
  it("offers the six recipes of FR-045, in order, each with its settings", () => {
    expect(recipeViews().map((view) => view.key)).toEqual([...RECIPE_KEYS]);
    expect(RECIPE_KEYS).toHaveLength(6);
    for (const view of recipeViews()) {
      expect(view.inputs.length, `${view.key} has settings`).toBeGreaterThan(0);
    }
  });

  it("each recipe builds a valid rule, is created off, and its rule would run on its sample (SC-009)", async () => {
    const fx = await buildFixture();
    for (const testCase of await casesFor(fx)) {
      const recipe = recipeNamed(testCase.key);
      if (recipe === undefined) throw new Error(`no recipe ${testCase.key}`);

      const built = recipe.build(testCase.inputs);
      if (!built.ok) throw new Error(`${testCase.key} does not build: ${built.problem}`);
      expect(built.definition.rules, testCase.key).toHaveLength(1);

      const created = await createWorkflow(prisma, fx.workspaceId, fx.ownerId, {
        name: `Recipe ${testCase.key}`,
        recipe: { key: testCase.key, inputs: testCase.inputs },
      });
      if (isFailure(created)) throw new Error(`${testCase.key} was refused: ${created.message}`);
      expect(created.isActive, `${testCase.key} starts off`).toBe(false);
      expect(created.rules, testCase.key).toHaveLength(1);
      const rule = created.rules[0];
      if (rule === undefined || rule.needsConversion) throw new Error(`${testCase.key} rule did not save`);
      expect(rule.trigger.type, testCase.key).toBe(testCase.trigger);
      expect(rule.isActive, `${testCase.key} rule starts off`).toBe(false);

      const dry = await dryRunRule(prisma, created.id, fx.ownerId, {
        rule: built.definition.rules[0],
        item: testCase.item ?? null,
        ...(testCase.sample === undefined ? {} : { sample: testCase.sample }),
      });
      if (!("data" in dry)) throw new Error(`${testCase.key} dry run refused: ${dry.message}`);
      expect(dry.data.wouldRun, `${testCase.key} would run on its sample`).toBe(true);
    }
  });

  // A stored position overrides the canvas's own placement. Fixed positions written here once
  // placed the step on top of the conditions box, which has none: the canvas lays a recipe out.
  it("stores no box positions, so the canvas places every box itself", async () => {
    const fx = await buildFixture();
    for (const testCase of await casesFor(fx)) {
      const built = recipeNamed(testCase.key)?.build(testCase.inputs);
      if (built === undefined || !built.ok) throw new Error(`${testCase.key} does not build`);
      for (const rule of built.definition.rules) expect(rule.layout, testCase.key).toEqual({});
    }
  });

  it("refuses an unknown recipe and settings that do not check, and creates no workflow", async () => {
    const fx = await buildFixture();
    const before = await prisma.workflow.count({ where: { workspaceId: fx.workspaceId } });

    const unknown = await createWorkflow(prisma, fx.workspaceId, fx.ownerId, {
      name: "Nothing",
      recipe: { key: "no_such_recipe", inputs: {} },
    });
    expect(isFailure(unknown) && unknown.error).toBe("VALIDATION");

    // The weekly review needs a project: the settings are refused before the workflow is written.
    const noProject = await createWorkflow(prisma, fx.workspaceId, fx.ownerId, {
      name: "Weekly",
      recipe: { key: "weekly_review_every_monday", inputs: {} },
    });
    expect(isFailure(noProject) && noProject.error).toBe("VALIDATION");

    const after = await prisma.workflow.count({ where: { workspaceId: fx.workspaceId } });
    expect(after).toBe(before);
  });
});
