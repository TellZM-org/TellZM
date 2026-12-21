import { z } from "zod";
import { workflowV2 } from "@axon/shared-types";

// Recipes (spec 080, T110, FR-045, SC-009): the starting points the new-workflow dialog offers.
//
// A recipe is one rule with a few settings (its inputs). `build` checks the settings and returns the
// definition. The workflow service saves that definition through the normal save path, so the references,
// placeholders, authority and approval are checked exactly as for a hand-built rule. A recipe-made workflow
// is created off, and every recipe's rule starts turned off.

export const RECIPE_KEYS = [
  "notify_creator_when_done",
  "remind_assignee_overdue",
  "remind_assignee_before_due",
  "task_from_form_submission",
  "set_field_on_status_change",
  "weekly_review_every_monday",
] as const;

export type RecipeKey = (typeof RECIPE_KEYS)[number];

export type RuleInput = workflowV2.RuleInput;

/** What a recipe builds: the workflow's project scope and its rules. */
export type RecipeDefinition = { projectId: string | null; rules: RuleInput[] };

export type RecipeBuild = { ok: true; definition: RecipeDefinition } | { ok: false; problem: string };

export type Recipe = {
  key: RecipeKey;
  name: string;
  description: string;
  /** The settings the dialog asks for, in the same descriptor the canvas settings form uses. */
  inputs: workflowV2.FieldDescriptor[];
  /** Checks the raw settings and builds the definition. */
  build: (inputs: unknown) => RecipeBuild;
};

const IdSchema = z.string().min(1).max(64);
const TIME_OF_DAY = /^([01]\d|2[0-3]):[0-5]\d$/;

function projectScope(): workflowV2.FieldDescriptor {
  return workflowV2.configField("projectId", "Project (optional)", "project", false);
}

function problemOf(error: z.ZodError): string {
  const issue = error.issues[0];
  if (issue === undefined) return "The recipe's settings are not valid";
  const field = issue.path.join(".");
  return field === "" ? issue.message : `${field}: ${issue.message}`;
}

/** A recipe, its settings schema and the definition its settings build. `T` is the parsed settings. */
function defineRecipe<T>(spec: {
  key: RecipeKey;
  name: string;
  description: string;
  inputs: workflowV2.FieldDescriptor[];
  schema: z.ZodType<T, z.ZodTypeDef, unknown>;
  definition: (settings: T) => RecipeDefinition;
}): Recipe {
  return {
    key: spec.key,
    name: spec.name,
    description: spec.description,
    inputs: spec.inputs,
    build: (inputs) => {
      const parsed = spec.schema.safeParse(inputs);
      if (!parsed.success) return { ok: false, problem: problemOf(parsed.error) };
      return { ok: true, definition: spec.definition(parsed.data) };
    },
  };
}

/**
 * One rule, turned off: its trigger and its steps. No box positions: the canvas places each box
 * itself, one to a row. Fixed positions here once put the first step on top of the conditions box.
 */
function ruleOf(trigger: RuleInput["trigger"], steps: workflowV2.Step[]): RuleInput {
  return {
    trigger,
    conditions: { match: "all", items: [] },
    steps,
    layout: {},
    isActive: false,
    runOnWorkflowChanges: false,
  };
}

const notifyCreatorWhenDone = defineRecipe({
  key: "notify_creator_when_done",
  name: "Notify the creator when a task is done",
  description: "When a task is marked done, send a notification to the person who created it.",
  inputs: [projectScope()],
  schema: z.object({ projectId: IdSchema.nullish() }),
  definition: (settings) => ({
    projectId: settings.projectId ?? null,
    rules: [
      ruleOf({ type: "task.completed", config: {} }, [
        {
          id: "notify",
          kind: "action",
          type: "notification.send",
          config: { recipients: [{ kind: "creator" }], title: "“{{task.title}}” is done" },
          stopOnError: false,
        },
      ]),
    ],
  }),
});

const remindAssigneeOverdue = defineRecipe({
  key: "remind_assignee_overdue",
  name: "Remind the assignee when a task is overdue",
  description: "When a task becomes overdue, send a reminder to the person it is assigned to.",
  inputs: [projectScope()],
  schema: z.object({ projectId: IdSchema.nullish() }),
  definition: (settings) => ({
    projectId: settings.projectId ?? null,
    rules: [
      ruleOf({ type: "task.overdue", config: {} }, [
        {
          id: "remind",
          kind: "action",
          type: "notification.send",
          config: { recipients: [{ kind: "assignee" }], title: "“{{task.title}}” is overdue" },
          stopOnError: false,
        },
      ]),
    ],
  }),
});

const remindAssigneeBeforeDue = defineRecipe({
  key: "remind_assignee_before_due",
  name: "Remind the assignee before the due date",
  description: "A set number of days before a task is due, send a reminder to the person it is assigned to.",
  inputs: [
    projectScope(),
    workflowV2.configField("days", "Days before the due date", "number", false),
  ],
  schema: z.object({
    projectId: IdSchema.nullish(),
    days: z.number().int().min(1).max(30).optional(),
  }),
  definition: (settings) => ({
    projectId: settings.projectId ?? null,
    rules: [
      ruleOf({ type: "task.due_soon", config: { days: settings.days ?? 2 } }, [
        {
          id: "remind",
          kind: "action",
          type: "notification.send",
          config: { recipients: [{ kind: "assignee" }], title: "“{{task.title}}” is due soon" },
          stopOnError: false,
        },
      ]),
    ],
  }),
});

const taskFromFormSubmission = defineRecipe({
  key: "task_from_form_submission",
  name: "Create a task from a form submission",
  description: "When someone submits a form, create a task in a chosen project.",
  inputs: [
    workflowV2.configField("formId", "Form", "form", true),
    workflowV2.configField("projectId", "Project for the new task", "project", true),
  ],
  schema: z.object({ formId: IdSchema, projectId: IdSchema }),
  definition: (settings) => ({
    projectId: settings.projectId,
    rules: [
      ruleOf({ type: "form.submitted", config: { formId: settings.formId } }, [
        {
          id: "create",
          kind: "action",
          type: "task.create",
          config: { projectId: settings.projectId, title: "Follow up on a form submission" },
          stopOnError: true,
        },
      ]),
    ],
  }),
});

const setFieldOnStatusChange = defineRecipe({
  key: "set_field_on_status_change",
  name: "Set a field when an entry's status changes",
  description: "When an entry in a space moves to a chosen status, set one of its fields.",
  inputs: [
    workflowV2.configField("spaceId", "Space", "space", true),
    workflowV2.configField("toStatus", "Status the entry moves to", "text", true),
    workflowV2.configField("fieldId", "Field to set", "spaceField", true, "spaceId"),
    workflowV2.configField("value", "Value", "templateText", true),
  ],
  schema: z.object({
    spaceId: IdSchema,
    toStatus: IdSchema,
    fieldId: IdSchema,
    value: z.string().min(1).max(1000),
  }),
  definition: (settings) => ({
    projectId: null,
    rules: [
      ruleOf({ type: "space_entry.status_changed", config: { spaceId: settings.spaceId, toStatus: settings.toStatus } }, [
        {
          id: "set",
          kind: "action",
          type: "space_entry.set_field",
          config: { fieldId: settings.fieldId, value: settings.value },
          stopOnError: true,
        },
      ]),
    ],
  }),
});

const weeklyReviewEveryMonday = defineRecipe({
  key: "weekly_review_every_monday",
  name: "Create a weekly review task every Monday",
  description: "Every Monday at the chosen time, create a review task in a project.",
  inputs: [
    workflowV2.configField("projectId", "Project for the review task", "project", true),
    workflowV2.configField("time", "Time (24-hour, HH:mm)", "text", false),
    workflowV2.configField("timeZone", "Time zone", "text", false),
  ],
  schema: z.object({
    projectId: IdSchema,
    time: z.string().regex(TIME_OF_DAY).optional(),
    timeZone: z.string().min(1).max(64).optional(),
  }),
  definition: (settings) => ({
    projectId: settings.projectId,
    rules: [
      ruleOf(
        {
          type: "schedule",
          config: {
            frequency: "weekly",
            days: [1],
            time: settings.time ?? "09:00",
            timeZone: settings.timeZone ?? "UTC",
          },
        },
        [
          {
            id: "create",
            kind: "action",
            type: "task.create",
            config: { projectId: settings.projectId, title: "Weekly review" },
            stopOnError: true,
          },
        ],
      ),
    ],
  }),
});

/** The six recipes of FR-045, in the order the dialog shows them. */
export const RECIPES: readonly Recipe[] = [
  notifyCreatorWhenDone,
  remindAssigneeOverdue,
  remindAssigneeBeforeDue,
  taskFromFormSubmission,
  setFieldOnStatusChange,
  weeklyReviewEveryMonday,
];

/** The recipe with this key, or undefined. */
export function recipeNamed(key: string): Recipe | undefined {
  return RECIPES.find((recipe) => recipe.key === key);
}

/** The recipes as the dialog reads them: no build function. */
export function recipeViews(): workflowV2.WorkflowRecipeView[] {
  return RECIPES.map((recipe) => ({
    key: recipe.key,
    name: recipe.name,
    description: recipe.description,
    inputs: recipe.inputs,
  }));
}
