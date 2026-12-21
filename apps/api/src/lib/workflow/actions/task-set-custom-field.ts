import { z } from "zod";
import { setValue } from "../../../services/custom-field.service.js";
import { isActiveWorkspaceMember } from "../../workspace-guard.js";
import { IdSchema, SETTINGS_INVALID, readConfig } from "./config-schemas.js";
import { parseDueDate } from "./task-set-due-date.js";
import { CANNOT_EDIT, dryRunOutcome, failed, itemTaskFor, ownerHolds, serviceFailure } from "./task-common.js";
import type { ActionModule, ActionRunContext, Authority, OwnerContext, StepOutcome } from "./registry.js";

// task.set_custom_field (catalogue "Task actions"): edit_tasks covering the task; runs through customFieldService.setValue
// with the workflow source, so the activity row names the workflow and the task change publishes with the run's origin.
// The value is shaped for the field's type here, where the type is known. A field of another workspace, or of a
// project other than the task's, is refused: the service would answer "not found" for the second, which is not the
// reason a person needs to see.

const ValueSchema = z.union([
  z.string().max(10_000),
  z.number(),
  z.boolean(),
  z.null(),
  z.array(z.string().max(200)).max(50),
]);

const Config = z.object({ fieldId: IdSchema, value: ValueSchema });

const FIELD_ELSEWHERE = "That custom field is not in this workspace";
const FIELD_NOT_IN_PROJECT = "That custom field is not a field of this task's project";

type Shaped = { ok: true; value: unknown } | { ok: false; reason: string };
type ValueIn = z.infer<typeof ValueSchema>;

/**
 * The value as the field's type stores it. Text and links are trimmed (empty clears the value), a number is read
 * from its text, a date is an ISO date or a date expression in the workspace's time zone, a person must be an active
 * member of the workspace, and a file field cannot be set by a workflow.
 */
async function shapeCustomValue(
  ctx: ActionRunContext,
  type: string,
  value: ValueIn,
): Promise<Shaped> {
  if (value === null) return { ok: true, value: null };
  switch (type) {
    case "TEXT":
    case "URL":
    case "SELECT": {
      if (typeof value !== "string") return { ok: false, reason: "This field takes text" };
      const raw = value.trim();
      return { ok: true, value: raw === "" ? null : raw };
    }
    case "MULTI_SELECT": {
      if (Array.isArray(value)) return { ok: true, value: value.map((item) => item.trim()).filter((item) => item !== "") };
      if (typeof value === "string") {
        return { ok: true, value: value.split(",").map((item) => item.trim()).filter((item) => item !== "") };
      }
      return { ok: false, reason: "This field takes a list of options" };
    }
    case "NUMBER": {
      if (typeof value === "number") return { ok: true, value };
      const n = typeof value === "string" ? Number(value.trim()) : Number.NaN;
      return Number.isFinite(n) ? { ok: true, value: n } : { ok: false, reason: "This field takes a number" };
    }
    case "DATE": {
      if (typeof value !== "string") return { ok: false, reason: "This field takes a date" };
      const raw = value.trim();
      if (raw === "") return { ok: true, value: null };
      if (/^\d{4}-\d{2}-\d{2}/.test(raw)) return { ok: true, value: raw };
      const day = parseDueDate(raw, new Date(), ctx.context.timeZone);
      return day === null ? { ok: false, reason: `${raw} is not a date` } : { ok: true, value: day.toISOString() };
    }
    case "CHECKBOX": {
      if (typeof value === "boolean") return { ok: true, value };
      const raw = typeof value === "string" ? value.trim() : "";
      if (raw === "true" || raw === "false") return { ok: true, value: raw === "true" };
      return { ok: false, reason: "This field takes yes or no" };
    }
    case "PERSON": {
      if (typeof value !== "string" || value.trim() === "") return { ok: false, reason: "This field takes a person" };
      const userId = value.trim();
      if (!(await isActiveWorkspaceMember(ctx.prisma, ctx.workspaceId, userId))) {
        return { ok: false, reason: "That person is not a member of this workspace" };
      }
      return { ok: true, value: userId };
    }
    default:
      return { ok: false, reason: "A workflow cannot set a file field" };
  }
}

async function setField(ctx: ActionRunContext, dry: boolean): Promise<StepOutcome> {
  const config = readConfig(Config, ctx.config);
  if (config === null) return failed(SETTINGS_INVALID);

  const found = await itemTaskFor(ctx, "edit_tasks");
  if (!found.ok) return found.outcome;
  const task = found.value;

  const field = await ctx.prisma.customField.findUnique({
    where: { id: config.fieldId },
    select: { type: true, projectId: true, project: { select: { workspaceId: true } } },
  });
  if (field === null || field.project.workspaceId !== ctx.workspaceId) return failed(FIELD_ELSEWHERE);
  if (field.projectId !== task.projectId) return failed(FIELD_NOT_IN_PROJECT);

  const shaped = await shapeCustomValue(ctx, field.type, config.value);
  if (!shaped.ok) return failed(shaped.reason);
  if (dry) return dryRunOutcome({ taskId: task.id, fieldId: config.fieldId, value: shaped.value });

  const result = await setValue(ctx.prisma, task.id, config.fieldId, ctx.ownerId, shaped.value, { source: ctx.source });
  if ("error" in result) return serviceFailure(result.error);
  return { status: "succeeded", details: { taskId: task.id, fieldId: config.fieldId, value: shaped.value } };
}

async function authorityFor(owner: OwnerContext, config: unknown): Promise<Authority> {
  const held = await ownerHolds(owner, "edit_tasks", CANNOT_EDIT);
  if (!held.allowed) return held;
  const target = readConfig(Config, config);
  if (target === null) return { allowed: false, reason: SETTINGS_INVALID, requirement: "edit_tasks", kind: "boundary" };
  const field = await owner.prisma.customField.findUnique({
    where: { id: target.fieldId },
    select: { project: { select: { workspaceId: true } } },
  });
  if (field === null || field.project.workspaceId !== owner.workspaceId) {
    return { allowed: false, reason: FIELD_ELSEWHERE, requirement: "edit_tasks", kind: "boundary" };
  }
  return { allowed: true };
}

export const taskSetCustomField: ActionModule = {
  type: "task.set_custom_field",
  authority: authorityFor,
  plan: (ctx) => setField(ctx, true),
  run: (ctx) => setField(ctx, false),
};
