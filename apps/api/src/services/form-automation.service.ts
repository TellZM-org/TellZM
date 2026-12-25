import { isDeepStrictEqual } from "node:util";
import type { PrismaClient, Prisma } from "@prisma/client";
import type { ServiceResult } from "../lib/service-result.js";
import type { FieldValue } from "@axon/shared-types";
import { createRecord, publishRecordWrite } from "./base/base-record.service.js";
import { isActiveWorkspaceMember } from "../lib/workspace-guard.js";
import { assigneeRefusal, insertTaskRow } from "./task.service.js";
import { publishTaskChange } from "./task-events.js";
import { openProject } from "./project-access/index.js";
import { namesOfOpen } from "./linked-entity.service.js";
import { createNotification } from "./notification.service.js";

type AutomationAction = {
  type: string;
  config: Record<string, unknown>;
};

/**
 * One action whose resolved recipient/assignee failed the workspace-membership
 * check. Recorded per automation in the run's results as `skipped` — the
 * submission itself never fails (spec 078 R2).
 */
type SkippedAction = { type: string; reason: string };

// ─── The project of a "create task" action (spec 086) ────────
//
// It must be open to the person who saves the action. Whoever fills in the form needs no access and is told nothing
// about the project. A project taken from an answer is asked for that same person when the action runs.

/** The project a "create task" action names itself; null when an answer names it. */
function fixedProjectOf(action: AutomationAction): string | null {
  const projectId = action.type === "create_task" ? action.config?.projectId : undefined;
  return typeof projectId === "string" && !/\{\{\w+\}\}/.test(projectId) ? projectId : null;
}

/** Whether an action names a project itself that is closed to this person. */
async function closedFor(prisma: PrismaClient, workspaceId: string, userId: string, actions: AutomationAction[]) {
  const projects = actions.flatMap((action) => fixedProjectOf(action) ?? []);
  const nameOf = await namesOfOpen(prisma, userId, workspaceId, projects.map((id) => ({ type: "project", id })));
  return (action: AutomationAction): boolean => {
    const id = fixedProjectOf(action);
    return id !== null && nameOf({ type: "project", id }) === null;
  };
}

/** The action as somebody sees it whom its project is closed to. */
function withoutProject(action: AutomationAction): AutomationAction {
  return { ...action, config: { ...action.config, projectId: null, closed: true } };
}

/**
 * Splits the actions somebody sends. One that comes back as `withoutProject` showed it is the stored one, once for each
 * time it is stored: `closed` are the stored actions that are closed to this person. The others are asked for.
 */
function keepClosed(sent: AutomationAction[], closed: AutomationAction[]): { actions: AutomationAction[]; asked: AutomationAction[] } {
  const left = [...closed];
  const asked: AutomationAction[] = [];
  const actions = sent.map((action) => {
    const at = left.findIndex((known) => isDeepStrictEqual(withoutProject(known), action));
    const [kept] = at < 0 ? [] : left.splice(at, 1);
    if (kept === undefined) asked.push(action);
    return kept ?? action;
  });
  return { actions, asked };
}

/** Null when the person may point every "create task" action at its project. Without a project it could never run. */
async function projectRefusal(
  prisma: PrismaClient,
  formId: string,
  userId: string,
  actions: AutomationAction[],
): Promise<{ error: "NOT_FOUND" | "FORBIDDEN"; message: string } | null> {
  const form = await prisma.form.findUnique({ where: { id: formId }, select: { workspaceId: true } });
  if (!form) return { error: "NOT_FOUND", message: "Form not found" };
  const missing = { error: "NOT_FOUND" as const, message: "Project not found" };
  const wanted = new Set<string>();
  for (const action of actions) {
    if (action.type !== "create_task") continue;
    if (typeof action.config?.projectId !== "string") return missing;
    const projectId = fixedProjectOf(action);
    if (projectId !== null) wanted.add(projectId);
  }
  for (const projectId of wanted) {
    const opened = await openProject(prisma, projectId, userId, "change");
    if ("error" in opened) return opened;
    if (opened.project.workspaceId !== form.workspaceId) return missing;
  }
  return null;
}

// ─── CRUD ────────────────────────────────────────────────────

export type FormAutomationDTO = {
  id: string;
  formId: string;
  name: string;
  triggerType: string;
  triggerConfig: Prisma.JsonValue;
  conditions: Prisma.JsonValue;
  /** A closed project of a "create task" action comes as `projectId: null, closed: true`. */
  actions: AutomationAction[];
  isActive: boolean;
  createdAt: string;
};

const actionsOf = (automation: { actions: Prisma.JsonValue }) =>
  (Array.isArray(automation.actions) ? automation.actions : []) as AutomationAction[];

export async function listAutomations(
  prisma: PrismaClient,
  formId: string,
  viewerId: string,
): Promise<ServiceResult<FormAutomationDTO[]>> {
  const items = await prisma.formAutomation.findMany({
    where: { formId },
    orderBy: { createdAt: "asc" },
    include: { form: { select: { workspaceId: true } } },
  });
  const [first] = items;
  if (!first) return { data: [] };
  const isClosed = await closedFor(prisma, first.form.workspaceId, viewerId, items.flatMap(actionsOf));
  return {
    data: items.map((a) => ({
      id: a.id, formId: a.formId, name: a.name,
      triggerType: a.triggerType, triggerConfig: a.triggerConfig,
      conditions: a.conditions,
      actions: actionsOf(a).map((action) => (isClosed(action) ? withoutProject(action) : action)),
      isActive: a.isActive,
      createdAt: a.createdAt.toISOString(),
    })),
  };
}

export async function createAutomation(
  prisma: PrismaClient,
  formId: string,
  userId: string,
  input: {
    name: string;
    triggerType: string;
    triggerConfig?: Record<string, unknown>;
    conditions?: unknown[];
    actions: unknown[];
  },
): Promise<ServiceResult<{ id: string }>> {
  const refusal = await projectRefusal(prisma, formId, userId, input.actions as AutomationAction[]);
  if (refusal) return refusal;
  const auto = await prisma.formAutomation.create({
    data: {
      formId,
      name: input.name,
      triggerType: input.triggerType,
      triggerConfig: (input.triggerConfig ?? {}) as Prisma.InputJsonValue,
      conditions: (input.conditions ?? []) as Prisma.InputJsonValue,
      actions: input.actions as Prisma.InputJsonValue,
      createdById: userId,
    },
  });
  return { data: { id: auto.id } };
}

export async function updateAutomation(
  prisma: PrismaClient,
  automationId: string,
  userId: string,
  input: Record<string, unknown>,
): Promise<ServiceResult<{ updated: boolean }>> {
  const auto = await prisma.formAutomation.findUnique({ where: { id: automationId }, include: { form: { select: { workspaceId: true } } } });
  if (!auto) return { error: "NOT_FOUND", message: "Automation not found" };

  const data: Record<string, unknown> = {};
  for (const k of ["name", "triggerType", "triggerConfig", "conditions", "actions", "isActive"]) {
    if (input[k] !== undefined) data[k] = input[k];
  }
  if (Array.isArray(input.actions)) {
    const isClosed = await closedFor(prisma, auto.form.workspaceId, userId, actionsOf(auto));
    const { actions, asked } = keepClosed(input.actions as AutomationAction[], actionsOf(auto).filter(isClosed));
    const refusal = await projectRefusal(prisma, auto.formId, userId, asked);
    if (refusal) return refusal;
    data.actions = actions;
    // A project that an answer names is asked for this person now, not for whoever saved the actions before.
    data.createdById = userId;
  }
  await prisma.formAutomation.update({ where: { id: automationId }, data });
  return { data: { updated: true } };
}

export async function deleteAutomation(
  prisma: PrismaClient,
  automationId: string,
): Promise<ServiceResult<{ deleted: boolean }>> {
  await prisma.formAutomation.delete({ where: { id: automationId } }).catch(() => {});
  return { data: { deleted: true } };
}

// ─── Executor ────────────────────────────────────────────────

export async function executeFormAutomations(
  prisma: PrismaClient,
  formId: string,
  triggerType: string,
  context: {
    submissionId?: string;
    values: Record<string, unknown>;
    /** The creator of records the automation writes (the form owner for a public form). */
    userId: string;
    /**
     * The person who submitted: the actor of the events the automation publishes (FR-020). Null for a
     * public submission. Omitted, it is `userId`, which is the signed-in submitter for every caller that
     * has one.
     */
    actorId?: string | null;
    workspaceId: string;
  },
): Promise<{ executed: number; results: { automationId: string; status: string; error?: string; skipped?: SkippedAction[] }[] }> {
  const actorId = context.actorId !== undefined ? context.actorId : context.userId;
  const automations = await prisma.formAutomation.findMany({
    where: { formId, triggerType, isActive: true },
  });

  const results: { automationId: string; status: string; error?: string; skipped?: SkippedAction[] }[] = [];

  for (const auto of automations) {
    try {
      const actions = auto.actions as AutomationAction[];
      const skipped: SkippedAction[] = [];
      for (const action of actions) {
        const skipReason = await executeAction(prisma, action, { ...context, actorId, savedById: auto.createdById });
        if (skipReason) skipped.push({ type: action.type, reason: skipReason });
      }
      results.push({ automationId: auto.id, status: "ok", ...(skipped.length > 0 ? { skipped } : {}) });
    } catch (err) {
      results.push({ automationId: auto.id, status: "error", error: err instanceof Error ? err.message : "Unknown error" });
    }
  }

  return { executed: results.length, results };
}

/**
 * Executes one action. Returns a skip reason when the action's resolved
 * recipient/assignee is not an active member of the form's workspace — the
 * action is skipped (no notification, no task) rather than executed against a
 * user outside the workspace, and the submission never fails. Returns null
 * when the action ran (or had nothing to do).
 */
async function executeAction(
  prisma: PrismaClient,
  action: AutomationAction,
  ctx: { submissionId?: string; values: Record<string, unknown>; userId: string; actorId: string | null; savedById: string; workspaceId: string },
): Promise<string | null> {
  const cfg = action.config;

  switch (action.type) {
    case "create_task": {
      const projectId = resolveTemplate(cfg.projectId as string, ctx.values);
      const title = resolveTemplate(cfg.title as string, ctx.values);
      const description = resolveTemplate(cfg.description as string | undefined, ctx.values);
      const priority = ((cfg.priority as string) ?? "MEDIUM") as any;
      const assigneeField = cfg.assigneeField as string | undefined;
      const assigneeId = assigneeField ? (ctx.values[assigneeField] as string) : undefined;
      const dueDateField = cfg.dueDateField as string | undefined;
      const dueDate = dueDateField ? (ctx.values[dueDateField] as string) : undefined;

      // The task is created under THIS form's workspace, so the project must be one of that workspace's. A fixed one
      // was open to the person who saved the action; one from an answer is asked for them now.
      const project = await prisma.project.findFirst({
        where: { id: projectId, workspaceId: ctx.workspaceId, deletedAt: null },
        select: { id: true },
      });
      const opens =
        project !== null &&
        (fixedProjectOf(action) !== null || !("error" in (await openProject(prisma, projectId, ctx.savedById, "change"))));
      if (!opens) throw new Error("create_task: project not found in this workspace");

      // The resolved assignee must be an active member of the form's workspace
      // (spec 078 R2) — otherwise the whole action is skipped.
      if (assigneeId && !(await isActiveWorkspaceMember(prisma, ctx.workspaceId, assigneeId))) {
        return "create_task: assignee is not an active member of this workspace";
      }
      // Somebody whose role shows no projects could not open it: the task is made for nobody, not lost (spec 086).
      const assignable = assigneeId && (await assigneeRefusal(prisma, ctx.workspaceId, assigneeId)) === null;

      const change = await insertTaskRow(
        prisma,
        {
          projectId,
          workspaceId: ctx.workspaceId,
          title,
          description: description ? { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: description }] }] } : undefined,
          priority,
          status: "todo",
          assigneeId: assignable ? assigneeId : undefined,
          dueDate: dueDate ? new Date(dueDate) : undefined,
          creatorId: ctx.userId,
          sortOrder: 0,
        },
        ctx.userId,
      );
      await publishTaskChange(prisma, change);
      return null;
    }

    case "send_notification": {
      const recipientField = cfg.recipientField as string | undefined;
      const recipientId = recipientField ? (ctx.values[recipientField] as string) : (cfg.recipientId as string);
      const title = resolveTemplate(cfg.title as string, ctx.values);
      const body = resolveTemplate(cfg.body as string, ctx.values);

      // The resolved recipient must be an active member of the form's
      // workspace (spec 078 R2): free-form config, `$field` references and
      // `role:*` templates all resolve to a user id HERE, so the membership
      // check belongs at execution time — otherwise the action is skipped.
      if (recipientId && !(await isActiveWorkspaceMember(prisma, ctx.workspaceId, recipientId))) {
        return "send_notification: recipient is not an active member of this workspace";
      }
      if (recipientId) {
        await createNotification(prisma, {
          userIds: [recipientId],
          type: "form_action",
          title,
          body,
          data: { submissionId: ctx.submissionId },
          about: { workspaceId: ctx.workspaceId },
        });
      }
      return null;
    }

    case "set_submission_status": {
      if (!ctx.submissionId) return null;
      const status = resolveTemplate(cfg.status as string, ctx.values);
      await prisma.formSubmission.update({
        where: { id: ctx.submissionId },
        data: { sourceType: status }, // Reuse sourceType field for status (or add a new status column)
      });
      return null;
    }

    case "create_space_entry": {
      // config: {
      //   spaceId:        string (template),
      //   contentTypeId?: string   — type the entry (Story/Bug/…); validated
      //                              against that type's permitted fields,
      //   fieldMap?:      { [spaceFieldIdOrName]: template-against-form-values },
      //   title?:         string (template) — back-compat; maps to the primary field.
      // }
      const spaceId = resolveTemplate(cfg.spaceId as string, ctx.values);
      if (!spaceId) return null;
      // Scoped to the FORM's workspace: `spaceId` is config/template text, so a
      // lookup by id alone would let an automation write entries into any
      // workspace's space.
      const space = await prisma.space.findFirst({
        where: { id: spaceId, workspaceId: ctx.workspaceId, deletedAt: null },
        select: { tableId: true, table: { select: { primaryFieldId: true } } },
      });
      if (!space) return null;

      // Live fields of the space's backing table — lets the config address a
      // space field by NAME as well as id (ids are opaque cuids to the author).
      const fields = await prisma.baseField.findMany({
        where: { tableId: space.tableId, deletedAt: null },
        select: { id: true, name: true },
      });
      const idSet = new Set(fields.map((f) => f.id));
      const byName = new Map<string, string>();
      for (const f of fields) byName.set(f.name.trim().toLowerCase(), f.id);
      const resolveFieldId = (key: string): string | undefined =>
        idSet.has(key) ? key : byName.get(key.trim().toLowerCase());

      const values: Record<string, FieldValue> = {};

      const contentTypeId = typeof cfg.contentTypeId === "string" ? cfg.contentTypeId : undefined;
      if (contentTypeId) values["__contentTypeId"] = contentTypeId as unknown as FieldValue;

      // fieldMap wins; each value is a template resolved against the submission.
      const fieldMap = (cfg.fieldMap ?? {}) as Record<string, string>;
      for (const [key, tpl] of Object.entries(fieldMap)) {
        const fieldId = resolveFieldId(key);
        if (!fieldId) continue; // unknown field — skip, don't poison the record
        values[fieldId] = resolveTemplate(tpl, ctx.values);
      }

      // Back-compat: a bare `title` maps to the primary field (previously it was
      // written under a literal "title" key, so the Title column rendered blank).
      const title = resolveTemplate(cfg.title as string, ctx.values);
      const primaryId = space.table?.primaryFieldId ?? undefined;
      if (title && primaryId && values[primaryId] === undefined) values[primaryId] = title;

      // Reuse the validated create path (field coercion + content-type
      // permitted-field check), same as the MCP create_space_entry tool.
      const result = await createRecord(prisma, {
        tableId: space.tableId,
        values,
        createdById: ctx.userId,
        actorId: ctx.actorId,
        sourceRef: { type: "form", entityId: ctx.submissionId },
      });
      if ("error" in result) throw new Error(`create_space_entry: ${result.message}`);
      return null;
    }

    case "create_gtd_item": {
      const title = resolveTemplate(cfg.title as string, ctx.values);
      const assigneeField = cfg.assigneeField as string | undefined;
      // The record's creator comes from a submitted field when one is
      // configured — a value the submitter controls (on a public form, anyone).
      // It is used only when it names an active member of this workspace;
      // otherwise the submitter is the creator, as without the setting.
      const submittedId = assigneeField ? ctx.values[assigneeField] : undefined;
      const userId =
        typeof submittedId === "string" &&
        submittedId !== "" &&
        (await isActiveWorkspaceMember(prisma, ctx.workspaceId, submittedId))
          ? submittedId
          : ctx.userId;

      // Find or create the user's GTD table
      const gtdTable = await prisma.baseTable.findFirst({
        where: { workspaceId: ctx.workspaceId, isSystemGtd: true, deletedAt: null },
        select: { id: true, fields: { where: { name: "Title", deletedAt: null }, select: { id: true }, take: 1 } },
      });
      if (gtdTable && gtdTable.fields[0]) {
        const values = { [gtdTable.fields[0].id]: title };
        const row = await prisma.baseRecord.create({
          data: {
            tableId: gtdTable.id,
            values: values as Prisma.InputJsonValue,
            createdById: userId,
            sourceType: "form",
            sourceEntityId: ctx.submissionId,
          },
        });
        // The actor is the submitter (null for a public submission), not the assignee the item may name.
        await publishRecordWrite(prisma, {
          tableId: gtdTable.id,
          recordId: row.id,
          before: null,
          after: values,
          actorId: ctx.actorId,
        });
      }
      return null;
    }

    default:
      return null;
  }
}

function resolveTemplate(template: string | undefined, values: Record<string, unknown>): string {
  if (!template) return "";
  return template.replace(/\{\{(\w+)\}\}/g, (_, key) => {
    const v = values[key];
    return v !== undefined && v !== null ? String(v) : "";
  });
}
