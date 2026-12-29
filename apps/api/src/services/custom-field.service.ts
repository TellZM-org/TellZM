import type { PrismaClient, Prisma } from "@prisma/client";
import { unlessApproved, type ApprovedAuthority } from "./workflow/approved-authority.js";
import type { CreateCustomFieldInput, UpdateCustomFieldInput } from "@axon/shared-types";
import { asMissing, openProject, openTask, openTasks } from "./project-access/index.js";
import { publishTaskChange, taskState } from "./task-events.js";
import { publishWorkflowEvents } from "./workflow/events.js";
import type { ActionSource } from "../lib/workflow/actions/registry.js";
import { reportError } from "../lib/instrument.js";
import { randomUUID } from "node:crypto";

/**
 * Who set a custom field value, when a workflow action did (spec 080, R6). No source means a person
 * or an assistant did.
 */
export type CustomFieldWriteOptions = {
  source?: ActionSource;
  /** An admin approved the workflow step (spec 080). */
  authority?: ApprovedAuthority;
};

/** The task fields a publish reads (task-events' TaskSnapshot). */
const TASK_SNAPSHOT_SELECT = {
  id: true,
  workspaceId: true,
  projectId: true,
  sectionId: true,
  parentTaskId: true,
  title: true,
  status: true,
  priority: true,
  assigneeId: true,
  creatorId: true,
  dueDate: true,
} satisfies Prisma.TaskSelect;

export async function getFieldsForProject(prisma: PrismaClient, projectId: string, userId: string) {
  const access = await openProject(prisma, projectId, userId, "read");
  if ("error" in access) return access;

  const fields = await prisma.customField.findMany({
    where: { projectId },
    orderBy: { sortOrder: "asc" },
  });
  return { data: fields };
}

export async function createField(prisma: PrismaClient, projectId: string, userId: string, data: CreateCustomFieldInput) {
  const access = await openProject(prisma, projectId, userId, "edit_projects");
  if ("error" in access) return access;

  const field = await prisma.customField.create({
    data: {
      projectId,
      name: data.name,
      type: data.type,
      config: data.config as Prisma.InputJsonValue | undefined,
      isRequired: data.isRequired ?? false,
      sortOrder: data.sortOrder ?? 0,
    },
  });
  return { data: field };
}

export async function updateField(prisma: PrismaClient, fieldId: string, userId: string, data: UpdateCustomFieldInput) {
  const field = await prisma.customField.findUnique({ where: { id: fieldId } });
  if (!field) return { error: "NOT_FOUND" as const, message: "Field not found" };

  const access = await openProject(prisma, field.projectId, userId, "edit_projects");
  if ("error" in access) return asMissing(access, "Field not found");

  const updated = await prisma.customField.update({
    where: { id: fieldId },
    data: {
      name: data.name,
      config: data.config as Prisma.InputJsonValue | undefined,
      isRequired: data.isRequired,
      sortOrder: data.sortOrder,
    },
  });
  return { data: updated };
}

export async function deleteField(prisma: PrismaClient, fieldId: string, userId: string) {
  const field = await prisma.customField.findUnique({ where: { id: fieldId } });
  if (!field) return { error: "NOT_FOUND" as const, message: "Field not found" };

  const access = await openProject(prisma, field.projectId, userId, "edit_projects");
  if ("error" in access) return asMissing(access, "Field not found");

  await prisma.$transaction([
    prisma.customFieldValue.deleteMany({ where: { customFieldId: fieldId } }),
    prisma.customField.delete({ where: { id: fieldId } }),
  ]);
  return { data: { deleted: true } };
}

export async function reorderFields(prisma: PrismaClient, projectId: string, userId: string, fields: { id: string; sortOrder: number }[]) {
  const access = await openProject(prisma, projectId, userId, "edit_projects");
  if ("error" in access) return access;

  // Spec 078: every field id in the body must belong to the URL's project —
  // membership of the project says nothing about the fields being touched.
  // A foreign or missing id answers the standard not-found, before any write.
  const ids = fields.map((f) => f.id);
  const owned = await prisma.customField.findMany({
    where: { id: { in: ids } },
    select: { id: true, projectId: true },
  });
  if (owned.length !== new Set(ids).size || owned.some((f) => f.projectId !== projectId))
    return { error: "NOT_FOUND" as const, message: "Field not found in project" };

  await prisma.$transaction(
    fields.map((f) => prisma.customField.update({ where: { id: f.id }, data: { sortOrder: f.sortOrder } })),
  );
  return { data: { reordered: true } };
}

export async function setValue(
  prisma: PrismaClient,
  taskId: string,
  fieldId: string,
  userId: string,
  value: unknown,
  opts: CustomFieldWriteOptions = {},
) {
  const access = await openTask(prisma, taskId, userId, unlessApproved("edit_tasks", opts.authority));
  if ("error" in access) return access;

  // Spec 078: the field and the task must belong to the same project — a value
  // row may never hang off another project's field. Foreign or missing field
  // ids answer the standard not-found.
  const field = await prisma.customField.findUnique({
    where: { id: fieldId },
    select: { projectId: true },
  });
  if (!field || field.projectId !== access.task.projectId)
    return { error: "NOT_FOUND" as const, message: "Field not found on this task's project" };

  const prior = await prisma.customFieldValue.findUnique({
    where: { customFieldId_taskId: { customFieldId: fieldId, taskId } },
    select: { value: true },
  });

  const result = await prisma.customFieldValue.upsert({
    where: { customFieldId_taskId: { customFieldId: fieldId, taskId } },
    update: { value: value as Prisma.InputJsonValue },
    create: { customFieldId: fieldId, taskId, value: value as Prisma.InputJsonValue },
  });

  // An unchanged value is neither logged nor published, as an unchanged task field is not (task.service).
  const beforeValue: unknown = prior?.value ?? null;
  const next: unknown = value ?? null;
  if (JSON.stringify(beforeValue) === JSON.stringify(next)) return { data: result };

  await prisma.activityLog.create({
    data: {
      taskId,
      actorId: userId,
      type: "custom_field_changed",
      before: { fieldId, value: beforeValue as Prisma.InputJsonValue },
      after: { fieldId, value: next as Prisma.InputJsonValue },
      ...(opts.source ? { workflowId: opts.source.workflowId } : {}),
    },
  }).catch(() => {});

  // The task's update event: the socket and the outbound sinks, as a task field write sends them.
  // No field key is in `changed` here; the field's own workflow event follows below (task.field_changed).
  const task = await prisma.task.findUnique({ where: { id: taskId }, select: TASK_SNAPSHOT_SELECT });
  if (task) {
    // M4: the value is saved above. A failed publish is reported and never fails the save (as the submission
    // status publish does).
    try {
      await publishTaskChange(
        prisma,
        {
          kind: "updated",
          task,
          before: task,
          changed: [],
          changes: { customFields: { [fieldId]: next } },
          actorId: userId,
        },
        {
          deferSinks: opts.source === undefined,
          ...(opts.source ? { origin: opts.source.origin } : {}),
        },
      );
    } catch (err) {
      reportError(err, { tags: { area: "custom-field" }, extra: { taskId, fieldId } });
    }

    // task.field_changed (spec 080, T115): the value changed and is committed. The before and after values ride
    // on the task's state, under customFields, and the field's id is in data for the trigger's filter.
    // Same M4 rule as the publish above: a failure is reported and the saved value stands.
    try {
      await publishWorkflowEvents(prisma, [{
        eventId: randomUUID(),
        type: "task.field_changed",
        workspaceId: task.workspaceId,
        projectId: task.projectId,
        actorId: userId,
        item: { kind: "task", id: taskId },
        before: { ...taskState(task), customFields: { [fieldId]: beforeValue } },
        after: { ...taskState(task), customFields: { [fieldId]: next } },
        changed: [`customFields.${fieldId}`],
        data: { fieldId },
      }], opts.source?.origin);
    } catch (err) {
      reportError(err, { tags: { area: "custom-field" }, extra: { taskId, fieldId } });
    }
  }
  return { data: result };
}

export async function bulkSetValues(
  prisma: PrismaClient,
  fieldId: string,
  userId: string,
  values: { taskId: string; value?: unknown }[],
) {
  const field = await prisma.customField.findUnique({ where: { id: fieldId } });
  if (!field) return { error: "NOT_FOUND" as const, message: "Field not found" };

  const access = await openProject(prisma, field.projectId, userId, "read");
  if ("error" in access) return asMissing(access, "Field not found");

  // Spec 078: every task id in the body must belong to the field's project —
  // membership of the field's project says nothing about the tasks being
  // written to. A foreign or missing task id answers the standard not-found.
  const taskIds = values.map((v) => v.taskId);
  const tasks = await prisma.task.findMany({
    where: { id: { in: taskIds } },
    select: TASK_SNAPSHOT_SELECT,
  });
  if (tasks.length !== new Set(taskIds).size || tasks.some((t) => t.projectId !== field.projectId))
    return { error: "NOT_FOUND" as const, message: "Task not found in this project" };
  // All or nothing, like the write below.
  for (const opened of (await openTasks(prisma, taskIds, userId, "edit_tasks")).values()) {
    if ("error" in opened) return asMissing(opened, "Task not found in this project");
  }

  // The prior values are read before the write, so each task's task.field_changed carries its own before value.
  const priorRows = await prisma.customFieldValue.findMany({
    where: { customFieldId: fieldId, taskId: { in: taskIds } },
    select: { taskId: true, value: true },
  });
  const priorByTask = new Map<string, unknown>(priorRows.map((r): [string, unknown] => [r.taskId, r.value]));

  const results = await prisma.$transaction(
    values.map((v) =>
      prisma.customFieldValue.upsert({
        where: { customFieldId_taskId: { customFieldId: fieldId, taskId: v.taskId } },
        update: { value: v.value as Prisma.InputJsonValue },
        create: { customFieldId: fieldId, taskId: v.taskId, value: v.value as Prisma.InputJsonValue },
      }),
    ),
  );

  // I4 (spec 080, task.field_changed): one event per task whose value changed, in one publish call after the
  // commit. A task given two values in one call ends at the last one. An unchanged value publishes nothing.
  // As in setValue, a failed publish is reported and the saved values stand.
  const finalByTask = new Map<string, unknown>();
  for (const v of values) finalByTask.set(v.taskId, v.value ?? null);
  const snapshotById = new Map(tasks.map((t) => [t.id, t]));
  const events: Parameters<typeof publishWorkflowEvents>[1] = [];
  for (const [taskId, next] of finalByTask) {
    const beforeValue: unknown = priorByTask.get(taskId) ?? null;
    if (JSON.stringify(beforeValue) === JSON.stringify(next)) continue;
    const task = snapshotById.get(taskId);
    if (!task) continue;
    events.push({
      eventId: randomUUID(),
      type: "task.field_changed",
      workspaceId: task.workspaceId,
      projectId: task.projectId,
      actorId: userId,
      item: { kind: "task", id: taskId },
      before: { ...taskState(task), customFields: { [fieldId]: beforeValue } },
      after: { ...taskState(task), customFields: { [fieldId]: next } },
      changed: [`customFields.${fieldId}`],
      data: { fieldId },
    });
  }
  if (events.length > 0) {
    try {
      await publishWorkflowEvents(prisma, events);
    } catch (err) {
      reportError(err, { tags: { area: "custom-field" }, extra: { fieldId, count: events.length } });
    }
  }

  return { data: results };
}
