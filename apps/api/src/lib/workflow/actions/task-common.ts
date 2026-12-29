import type { Prisma, PrismaClient, Task } from "@prisma/client";
import { ASSIGNEE_CANNOT_SEE, type MoveTaskInput, type UpdateTaskInput } from "@axon/shared-types";
import { assigneeRefusal, insertTaskRow, moveTask, sectionPlace, updateTask } from "../../../services/task.service.js";
import { publishTaskChange } from "../../../services/task-events.js";
import { reportError } from "../../instrument.js";
import { openProject, openTask } from "../../../services/project-access/index.js";
import { getCapabilityScope } from "../../../services/permission-resolver.service.js";
import { listProjectStatuses } from "../../../services/project.service.js";
import { computeAppendSortOrder } from "../../sort-order.js";
import { isActiveWorkspaceMember } from "../../workspace-guard.js";
import type { AssigneeTarget } from "./config-schemas.js";
import { unlessApproved, type ApprovedAuthority } from "../../../services/workflow/approved-authority.js";
import type { ActionRunContext, Authority, OwnerContext, StepOutcome } from "./registry.js";

// Shared by the task action modules (spec 080, T039, R6). The owner's authority is checked in
// two places. `authority` runs before the step with no item in sight, so it checks that the owner
// holds the capability at some scope. `run` and `plan` then check the scope against the item task,
// through the same rule the other task writes use (decideScopedAccess, with the task's creator as
// its owner).

export const CANNOT_EDIT = "The workflow's owner cannot change tasks";
export const CANNOT_CREATE = "The workflow's owner cannot create tasks";
export const CANNOT_CHANGE_THIS_TASK = "The workflow's owner cannot change this task";
export const CANNOT_CREATE_HERE = "The workflow's owner cannot create tasks in this project";
export const CANNOT_MOVE_TO_PROJECT = "The workflow's owner cannot move tasks to that project";
export const NO_TASK = "This step acts on a task, and the trigger has none";
export const NOT_FOUND_REASON = "The task no longer exists";
export const CHECKLIST_REASON = "Required checklist items are not done";
export const SETTINGS_REASON = "This step's settings are not valid";

/** A step outcome that did not go through: the plain reason, and the details the run history keeps. */
export function failed(plainReason: string, details?: Record<string, unknown>): StepOutcome {
  return details === undefined ? { status: "failed", plainReason } : { status: "failed", plainReason, details };
}

/** A check that either gives its value, or the failed outcome to return. */
export type Prepared<T> = { ok: true; value: T } | { ok: false; outcome: StepOutcome };

/** The owner holds the capability at some scope. The scope against one task is checked when the step runs. */
export async function ownerHolds(owner: OwnerContext, capability: string, reason: string): Promise<Authority> {
  const scope = await getCapabilityScope(owner.prisma, owner.ownerId, owner.workspaceId, capability);
  return scope === "none" ? { allowed: false, reason, requirement: capability, kind: "capability" } : { allowed: true };
}

/** Whether the owner may see the project (VIEW), which every project-scoped task action needs. */
export async function ownerSeesProject(owner: OwnerContext, projectId: string): Promise<boolean> {
  const opened = await openProject(owner.prisma, projectId, owner.ownerId, "read");
  return !("error" in opened) && opened.project.workspaceId === owner.workspaceId;
}

/** Whether the owner may create a task in the project, checked when the step runs (not only at authority). */
export async function ownerCanCreateInProject(
  owner: OwnerContext,
  projectId: string,
  approved?: ApprovedAuthority,
): Promise<boolean> {
  const opened = await openProject(owner.prisma, projectId, owner.ownerId, unlessApproved("create_tasks", approved));
  return !("error" in opened) && opened.project.workspaceId === owner.workspaceId;
}

/**
 * The item task, when the owner may change it: the same question every other way to a task asks (spec 088). Under
 * approved authority (T088) the right is not asked, because an admin approved the step.
 */
export async function itemTaskFor(ctx: ActionRunContext): Promise<Prepared<Task>> {
  const task = ctx.context.task;
  if (task === undefined) return { ok: false, outcome: failed(NO_TASK) };
  if (ctx.approvedAuthority !== undefined) return { ok: true, value: task };
  const opened = await openTask(ctx.prisma, task.id, ctx.ownerId, "edit_tasks");
  if ("error" in opened) return { ok: false, outcome: serviceFailure(opened.error) };
  return { ok: true, value: task };
}

/** What a service is told about the step: the workflow it comes from, and that an admin approved it. */
export function writeOptions(ctx: ActionRunContext) {
  return { source: ctx.source, ...(ctx.approvedAuthority === undefined ? {} : { authority: ctx.approvedAuthority }) };
}

/**
 * A service's refusal, as a plain reason. The codes are the ones task.service.ts returns. A refusal
 * with no code (the service's result has the field optional) is a refusal, not a missing task: the
 * item task itself is checked before the service is called (itemTaskFor), so NOT_FOUND only comes
 * from the service's own lookup.
 */
export function serviceFailure(error: string | undefined): StepOutcome {
  switch (error) {
    case "CHECKLIST_BLOCKED":
      return failed(CHECKLIST_REASON);
    case "FORBIDDEN":
      return failed(CANNOT_CHANGE_THIS_TASK);
    case "NOT_FOUND":
      return failed(NOT_FOUND_REASON);
    case ASSIGNEE_CANNOT_SEE:
      return failed("This person cannot be given a task: they are no active member, or their role shows no projects");
    default:
      return failed("The change was refused");
  }
}

/**
 * A plain text as the rich-text document a task description is stored as (the shape the editor
 * reads, as the other workflow-made documents are). Empty text has no description.
 */
export function richTextOf(text: string | undefined): Prisma.InputJsonObject | undefined {
  if (text === undefined || text.trim() === "") return undefined;
  return { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] };
}

/** The status is one of the project's statuses (the standard five, and those its tasks use). */
export async function statusProblem(prisma: PrismaClient, projectId: string, status: string): Promise<string | null> {
  const known = await listProjectStatuses(prisma, projectId);
  return known.some((option) => option.value === status) ? null : `${status} is not a status of this project`;
}

async function displayName(prisma: PrismaClient, userId: string): Promise<string> {
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
  const name = user?.name?.trim();
  return name ? name : "That person";
}

/**
 * The user an assignment names, or null for "unassigned". A person who is not an active member of
 * the workspace is refused with their name. `creator` is the item task's creator.
 */
export async function resolveAssignee(
  ctx: ActionRunContext,
  target: AssigneeTarget,
  task: Task | undefined,
): Promise<Prepared<string | null>> {
  let userId: string;
  switch (target.kind) {
    case "unassigned":
      return { ok: true, value: null };
    case "user":
      userId = target.userId;
      break;
    case "creator": {
      const creator = task?.creatorId;
      if (!creator) return { ok: false, outcome: failed("The task has no creator") };
      userId = creator;
      break;
    }
    case "triggering_person": {
      const actor = ctx.context.actorId;
      if (!actor) return { ok: false, outcome: failed("No one made the change that started this run") };
      userId = actor;
      break;
    }
  }
  if (!(await isActiveWorkspaceMember(ctx.prisma, ctx.workspaceId, userId))) {
    const name = await displayName(ctx.prisma, userId);
    return { ok: false, outcome: failed(`${name} is not a member of this workspace`) };
  }
  if ((await assigneeRefusal(ctx.prisma, ctx.workspaceId, userId)) !== null) {
    const name = await displayName(ctx.prisma, userId);
    return { ok: false, outcome: failed(`The role of ${name} shows no projects, so they cannot be given a task`) };
  }
  return { ok: true, value: userId };
}

/** The sort order that puts a task last in a project's section (or unsectioned), as createTask does. */
export async function appendSortOrder(
  prisma: PrismaClient,
  where: { projectId: string; sectionId: string | null },
): Promise<number> {
  const { projectId, sectionId } = where;
  // The section can be a milestone: its tasks name it beside the section above it.
  const inside = sectionId === null ? { sectionId } : { OR: [{ sectionId }, { subSectionId: sectionId }] };
  const max = await prisma.task.aggregate({ where: { projectId, ...inside }, _max: { sortOrder: true } });
  return computeAppendSortOrder(max._max.sortOrder);
}

/** Outcome of a dry run: the same checks, nothing written. */
export function dryRunOutcome(details: Record<string, unknown>): StepOutcome {
  return { status: "succeeded", details: { dryRun: true, ...details } };
}

/** A field change to the item task. `prepare` checks the change against the task and says what to write. */
export type TaskUpdate = { data: UpdateTaskInput; details: Record<string, unknown> };

/** Runs (or dry-runs) one field change to the item task through `updateTask`, as the owner. */
export async function applyTaskUpdate(
  ctx: ActionRunContext,
  dry: boolean,
  prepare: (task: Task) => Promise<Prepared<TaskUpdate>>,
): Promise<StepOutcome> {
  const found = await itemTaskFor(ctx);
  if (!found.ok) return found.outcome;
  const update = await prepare(found.value);
  if (!update.ok) return update.outcome;
  const taskId = found.value.id;
  if (dry) return dryRunOutcome({ taskId, ...update.value.details });
  const result = await updateTask(ctx.prisma, taskId, ctx.ownerId, update.value.data, writeOptions(ctx));
  if ("error" in result) return serviceFailure(result.error);
  return { status: "succeeded", details: { taskId, ...update.value.details }, chainStopped: result.publish.chainStopped };
}

/** A move of the item task through `moveTask`, as the owner. */
export async function applyTaskMove(
  ctx: ActionRunContext,
  dry: boolean,
  prepare: (task: Task) => Promise<Prepared<{ data: MoveTaskInput; details: Record<string, unknown> }>>,
): Promise<StepOutcome> {
  const found = await itemTaskFor(ctx);
  if (!found.ok) return found.outcome;
  // A task that is open only because it is assigned to the owner stays where it is.
  if (!(await ownerSeesProject(ctx, found.value.projectId))) return failed(CANNOT_CHANGE_THIS_TASK);
  const move = await prepare(found.value);
  if (!move.ok) return move.outcome;
  const taskId = found.value.id;
  if (dry) return dryRunOutcome({ taskId, ...move.value.details });
  const result = await moveTask(ctx.prisma, taskId, ctx.ownerId, move.value.data, writeOptions(ctx));
  if ("error" in result) return serviceFailure(result.error);
  return { status: "succeeded", details: { taskId, ...move.value.details }, chainStopped: result.publish.chainStopped };
}

/**
 * Creates a task through `createTask`, once per run step (spec 080, R8). A step that already
 * created its task (the run resumed after a lost job) returns that task and creates nothing.
 * The id is kept in WorkflowStepEffect, keyed by (runId, stepId).
 */
/** What a workflow creates a task with (the catalogue's fields, already checked by the module). */
export type NewTaskInput = {
  projectId: string;
  sectionId?: string;
  parentTaskId?: string;
  title: string;
  status: string;
  priority?: "URGENT" | "HIGH" | "MEDIUM" | "LOW" | "NONE";
  assigneeId?: string;
  dueDate?: string;
  /** A rich-text document, from richTextOf. */
  description?: Prisma.InputJsonObject;
};

export async function createOnce(
  ctx: ActionRunContext,
  dry: boolean,
  input: NewTaskInput,
  details: Record<string, unknown>,
): Promise<StepOutcome> {
  const key = { runId_stepId: { runId: ctx.source.runId, stepId: ctx.stepId } };
  const prior = await ctx.prisma.workflowStepEffect.findUnique({ where: key });
  if (prior !== null) {
    return { status: "succeeded", details: { taskId: prior.itemId, reused: true }, outputs: { taskId: prior.itemId } };
  }

  // The same checks createTask makes: the owner can open the project, or the task above, and is no guest. A dry run
  // makes them too (R16), so a refusal in the test is the refusal the run would give; only the write is left out.
  // (createTask itself is unchanged; this is its write-side core, run inside the step's transaction.)
  const access =
    input.parentTaskId === undefined
      ? await openProject(ctx.prisma, input.projectId, ctx.ownerId, unlessApproved("create_tasks", ctx.approvedAuthority))
      : await openTask(ctx.prisma, input.parentTaskId, ctx.ownerId, unlessApproved("create_tasks", ctx.approvedAuthority));
  if ("error" in access) return failed(CANNOT_CREATE_HERE);
  const place = await sectionPlace(ctx.prisma, input.projectId, { sectionId: input.sectionId }, null);
  if ("error" in place) return failed("That section is not in that project");
  if (dry) return dryRunOutcome(details);

  const sortOrder = await appendSortOrder(ctx.prisma, {
    projectId: input.projectId,
    sectionId: input.sectionId ?? null,
  });

  // The row, its activity entry and the step's effect commit together, or none of them does, so a
  // retry after a lost job finds either all three or none. The change is published after the commit.
  const written = await ctx.prisma.$transaction(async (tx) => {
    const already = await tx.workflowStepEffect.findUnique({ where: key });
    if (already !== null) return { taskId: already.itemId, change: null };
    const change = await insertTaskRow(
      tx,
      {
        projectId: input.projectId,
        workspaceId: ctx.workspaceId,
        ...place,
        parentTaskId: input.parentTaskId ?? null,
        title: input.title,
        description: input.description,
        status: input.status,
        priority: input.priority ?? "MEDIUM",
        assigneeId: input.assigneeId ?? null,
        creatorId: ctx.ownerId,
        dueDate: input.dueDate ? new Date(input.dueDate) : null,
        sortOrder,
      },
      ctx.ownerId,
    );
    await tx.activityLog.create({
      data: {
        taskId: change.task.id,
        actorId: ctx.ownerId,
        type: "created",
        after: { title: change.task.title, status: change.task.status, priority: change.task.priority },
        workflowId: ctx.source.workflowId,
      },
    });
    await tx.workflowStepEffect.create({
      data: { runId: ctx.source.runId, stepId: ctx.stepId, itemKind: "task", itemId: change.task.id },
    });
    return { taskId: change.task.id, change };
  });

  if (written.change === null) {
    return { status: "succeeded", details: { taskId: written.taskId, reused: true }, outputs: { taskId: written.taskId } };
  }
  // The task is committed. A failure to publish its change is reported and does not fail the step: a temporary
  // error here would retry the job and the retry would find the task already made (SC-008).
  let chainStopped: StepOutcome["chainStopped"];
  try {
    const published = await publishTaskChange(ctx.prisma, written.change, ctx.source.origin ? { origin: ctx.source.origin } : {});
    chainStopped = published.chainStopped;
  } catch (err) {
    reportError(err, {
      tags: { area: "workflow-effects", reason: "publish-after-create" },
      extra: { taskId: written.taskId, runId: ctx.source.runId, stepId: ctx.stepId },
    });
  }
  return {
    status: "succeeded",
    details: { taskId: written.taskId },
    outputs: { taskId: written.taskId },
    ...(chainStopped === undefined ? {} : { chainStopped }),
  };
}
