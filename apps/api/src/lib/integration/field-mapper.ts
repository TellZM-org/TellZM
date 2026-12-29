import type { PrismaClient, Prisma } from "@prisma/client";
import type { ExternalRecord } from "../../integrations/base/adapter.js";
import { assigneeRefusal, insertTaskRow, patchTaskRow, sameTaskValue } from "../../services/task.service.js";
import { publishTaskChange } from "../../services/task-events.js";
import { publishRecordWrite } from "../../services/base/base-record.service.js";
import { canOpen, projectWhere, type ProjectAccess } from "../../services/project-access/index.js";
import type { WorkflowEvent } from "../../services/workflow/events.js";
import { makerRefusal } from "../../services/space/maker-right.service.js";

type FilterCondition = {
  field: string;
  operator: string;
  value: unknown;
};

type TransformRule = {
  field: string;
  transform: "uppercase" | "lowercase" | "trim";
};

type MappingConfig = {
  filterConditions: FilterCondition[] | null;
  transformRules: TransformRule[] | null;
  fieldMap: Record<string, string>;
  /** "task" | "project" | "base_table" | "routine" — defaults to "task". */
  targetEntity?: string;
  /** Provider-specific config. For routines: { routineId }. For base_table: { baseTableId }. */
  config?: Record<string, unknown> | null;
};

function getNestedValue(obj: Record<string, unknown>, path: string): unknown {
  const parts = path.split(".");
  let current: unknown = obj;
  for (const part of parts) {
    if (current === null || current === undefined) return undefined;
    current = (current as Record<string, unknown>)[part];
  }
  return current;
}

/** Thrown by destination handlers with a specific failure reason for sync logs. */
export class MappingError extends Error {
  reason: string;
  constructor(reason: string) {
    super(reason);
    this.reason = reason;
    this.name = "MappingError";
  }
}

function evaluateCondition(
  record: ExternalRecord,
  condition: FilterCondition,
): boolean {
  const fieldValue = record.fields[condition.field];

  switch (condition.operator) {
    case "equals":
      return fieldValue === condition.value;
    case "not_equals":
      return fieldValue !== condition.value;
    case "contains": {
      if (typeof fieldValue !== "string" || typeof condition.value !== "string") return false;
      return fieldValue.includes(condition.value);
    }
    case "not_contains": {
      if (typeof fieldValue !== "string" || typeof condition.value !== "string") return false;
      return !fieldValue.includes(condition.value);
    }
    case "is_empty":
      return fieldValue === null || fieldValue === undefined || fieldValue === "";
    case "is_not_empty":
      return fieldValue !== null && fieldValue !== undefined && fieldValue !== "";
    case "greater_than":
      return typeof fieldValue === "number" && typeof condition.value === "number"
        ? fieldValue > condition.value
        : false;
    case "less_than":
      return typeof fieldValue === "number" && typeof condition.value === "number"
        ? fieldValue < condition.value
        : false;
    case "is_in": {
      if (!Array.isArray(condition.value)) return false;
      return (condition.value as unknown[]).includes(fieldValue);
    }
    case "not_in": {
      if (!Array.isArray(condition.value)) return true;
      return !(condition.value as unknown[]).includes(fieldValue);
    }
    default:
      return true;
  }
}

function applyTransforms(
  fields: Record<string, unknown>,
  rules: TransformRule[],
): Record<string, unknown> {
  const result = { ...fields };
  for (const rule of rules) {
    const value = result[rule.field];
    if (typeof value !== "string") continue;

    switch (rule.transform) {
      case "uppercase":
        result[rule.field] = value.toUpperCase();
        break;
      case "lowercase":
        result[rule.field] = value.toLowerCase();
        break;
      case "trim":
        result[rule.field] = value.trim();
        break;
    }
  }
  return result;
}

/** The task fields a mapping may fill, as offered in FieldMappingBuilder.tsx. */
const TASK_FIELDS: ReadonlySet<string> = new Set([
  "title", "description", "status", "priority", "dueDate", "startDate", "assigneeId", "projectId",
]);

/** The integration's creator, in whose name a record is written, and the projects open to them (spec 086). */
export type MappingPerson = { userId: string; access: ProjectAccess };

/**
 * `collect` is given by a bulk caller (the sync worker): the workflow events of the table writes go
 * into it, and the caller publishes the whole batch once (contracts/events.md rule 2). Without it,
 * each table write publishes its own events.
 */
export async function applyMapping(
  externalRecord: ExternalRecord,
  mapping: MappingConfig,
  prisma: PrismaClient,
  workspaceId: string,
  by: MappingPerson,
  collect?: WorkflowEvent[],
): Promise<Record<string, unknown> | null> {
  const { userId, access } = by;

  // 1. Filter: evaluate conditions
  const conditions = mapping.filterConditions;
  if (conditions && Array.isArray(conditions) && conditions.length > 0) {
    const allMatch = conditions.every((c) => evaluateCondition(externalRecord, c));
    if (!allMatch) return null;
  }

  // 2. Transform: apply rules to fields
  let fields = { ...externalRecord.fields };
  const transforms = mapping.transformRules;
  if (transforms && Array.isArray(transforms) && transforms.length > 0) {
    fields = applyTransforms(fields, transforms);
  }

  // 3. Map: create mapped object from fieldMap. Source fields may use dotted
  // paths to reach into nested API payloads (e.g., "name.first", "login.uuid").
  const mapped: Record<string, unknown> = {};
  for (const [sourceField, axonField] of Object.entries(mapping.fieldMap)) {
    const value = sourceField.includes(".")
      ? getNestedValue(fields as Record<string, unknown>, sourceField)
      : (fields as Record<string, unknown>)[sourceField];
    if (value !== undefined) {
      mapped[axonField] = value;
    }
  }

  const externalId = externalRecord.id;
  const entity = externalRecord.entity;

  // Review R3 (spec 078 T076, F2): a mapped projectId arriving through the
  // field map / record must be a project of the integration's workspace —
  // never a cross-workspace FK — and open to the integration's creator. A
  // closed one gets the reason of a missing one.
  const mappedProjectId = mapped["projectId"];
  if (typeof mappedProjectId === "string" && mappedProjectId.length > 0) {
    const project = await prisma.project.findFirst({
      where: projectWhere(access, { id: mappedProjectId }),
      select: { id: true },
    });
    if (!project) {
      throw new MappingError(
        "The project of this record does not exist in this workspace, or the integration's creator cannot open it — record skipped.",
      );
    }
  }

  // ─── Route by target entity ───────────────────────────────────
  const targetEntity = mapping.targetEntity ?? "task";

  if (targetEntity === "routine") {
    return await applyToRoutine(externalRecord, mapped, mapping.config ?? null, prisma, workspaceId, userId);
  }
  if (targetEntity === "base_table") {
    return await applyToBaseTable(externalRecord, mapped, mapping.config ?? null, prisma, workspaceId, userId, collect);
  }

  // Only what the mapping dialog offers: any other column (the workspace, the creator) would let a record move or
  // change a task past every check.
  for (const field of Object.keys(mapped)) if (!TASK_FIELDS.has(field)) delete mapped[field];
  // The other service often sends a login name. The record is worth more than its assignee.
  const assigneeId = mapped["assigneeId"];
  if (assigneeId !== undefined && assigneeId !== null) {
    const usable = typeof assigneeId === "string" && assigneeId !== "" && (await assigneeRefusal(prisma, workspaceId, assigneeId)) === null;
    if (!usable) delete mapped["assigneeId"];
  }

  // Search for existing task
  const existingTasks = await prisma.task.findMany({
    where: {
      workspaceId,
      metadata: {
        path: ["integrations", entity, "externalId"],
        equals: externalId,
      },
    },
    take: 1,
  });

  const existingTask = existingTasks[0];

  const integrationMetadata = {
    integrations: {
      [entity]: {
        externalId,
        lastSyncedAt: new Date().toISOString(),
      },
    },
  };

  if (existingTask) {
    if (!canOpen(access, { projectId: existingTask.projectId, taskId: existingTask.id })) {
      throw new MappingError("The integration's creator cannot open the task this record belongs to — record skipped.");
    }

    // Update existing task
    const updateData: Record<string, unknown> = { ...mapped };
    // projectId is a relation field on TaskUpdateInput — a raw id from the
    // field map was never applicable here (Prisma rejected it). Drop it after
    // the workspace check above; the matched task's project never changes.
    delete updateData["projectId"];
    const currentMetadata = (existingTask.metadata as Record<string, unknown>) ?? {};
    updateData["metadata"] = {
      ...currentMetadata,
      ...integrationMetadata,
    };
    updateData["updatedAt"] = new Date();

    // Only the fields that really differ are published. Every sync rewrites metadata
    // (lastSyncedAt), so an unchanged record must not send a task.updated event.
    // Compared the way the update path compares (dates by instant, JSON canonically): a stored
    // Date and a mapped ISO string for the same moment are not a change.
    const current = existingTask as Record<string, unknown>;
    const changed = Object.keys(mapped).filter(
      (key) => key !== "projectId" && !sameTaskValue(key, mapped[key], current[key]),
    );
    const change = await patchTaskRow(
      prisma,
      existingTask,
      updateData as Prisma.TaskUpdateInput,
      changed,
      Object.fromEntries(changed.map((key) => [key, mapped[key]])),
      userId,
    );
    if (changed.length > 0) await publishTaskChange(prisma, change);

    return { ...mapped, id: existingTask.id, action: "updated" };
  }

  // Create new task — need a projectId from the mapping, or the first project the creator can open
  const projectId = mapped["projectId"] as string | undefined;
  let targetProjectId = projectId;

  if (!targetProjectId) {
    const firstProject = await prisma.project.findFirst({
      where: projectWhere(access, { status: "ACTIVE" }),
      select: { id: true },
    });
    if (!firstProject) {
      throw new MappingError("The integration's creator can open no active project of this workspace — record skipped.");
    }
    targetProjectId = firstProject.id;
  }

  const title = (mapped["title"] as string) ?? `Imported: ${externalId}`;

  const change = await insertTaskRow(
    prisma,
    {
      projectId: targetProjectId,
      workspaceId,
      title,
      status: (mapped["status"] as string) ?? "todo",
      priority: "MEDIUM",
      creatorId: userId,
      description: mapped["description"] as Prisma.InputJsonValue ?? undefined,
      metadata: integrationMetadata as Prisma.InputJsonValue,
    },
    userId,
  );
  await publishTaskChange(prisma, change);

  return { ...mapped, id: change.task.id, action: "created" };
}

/**
 * Data table destination: upsert / insert / update a BaseRecord in the
 * configured table. The mapping's fieldMap keys are external source fields;
 * values are BaseField IDs (from the dialog's column picker). Matching for
 * upsert/update is done by `config.keyFieldId` against the JSON `values` map.
 *
 * Review R3 (spec 078 T076, F2): the table lookup is scoped to the
 * integration's workspace (`workspaceId` — the value the sync worker passes).
 * A mapping stored before the fix pointing at another workspace's table is
 * skipped with a reason that names no foreign table, and writes nothing.
 *
 * A table of a space is written with the present role of `userId`, the integration's creator (spec 088).
 */
async function applyToBaseTable(
  _externalRecord: ExternalRecord,
  mapped: Record<string, unknown>,
  cfg: Record<string, unknown> | null,
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  collect?: WorkflowEvent[],
): Promise<Record<string, unknown> | null> {
  const tableId = (cfg ?? {})["baseTableId"];
  if (typeof tableId !== "string" || tableId.length === 0) {
    throw new MappingError(
      `Mapping has targetEntity="base_table" but no config.baseTableId — pick a destination table in the mapping editor.`,
    );
  }

  const action = (((cfg ?? {})["action"] as string | undefined) ?? "upsert") as
    | "upsert"
    | "insert"
    | "update";
  if (action !== "upsert" && action !== "insert" && action !== "update") {
    throw new MappingError(`Unknown table action "${action}". Use upsert, insert, or update.`);
  }

  const keyFieldId = (cfg ?? {})["keyFieldId"] as string | undefined;
  // Key field is required for update / upsert (we need to find the row);
  // optional for insert-only (always creates).
  if ((action === "update" || action === "upsert") && !keyFieldId) {
    throw new MappingError(
      `Action "${action}" needs a key field — pick the column that identifies existing records.`,
    );
  }

  const table = await prisma.baseTable.findFirst({
    where: { id: tableId, workspaceId, deletedAt: null },
    include: { fields: { where: { deletedAt: null } } },
  });
  if (!table) {
    throw new MappingError(
      `Data table ${tableId} not found in this workspace (foreign target or deleted) — mapping skipped.`,
    );
  }

  // The mapped object's keys are field IDs (from the column picker). Drop any
  // pseudo-keys the dialog injects (none today, but keep the door open).
  const validFieldIds = new Set(table.fields.map((f) => f.id));
  const values: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(mapped)) {
    if (validFieldIds.has(k)) values[k] = v;
  }
  if (Object.keys(values).length === 0) {
    throw new MappingError(
      `No mapped values match a column on "${table.name}" — verify the field map points at this table's columns.`,
    );
  }

  // Look up existing row by key field (only when needed).
  let existing: { id: string } | null = null;
  if (keyFieldId) {
    const keyValue = values[keyFieldId];
    if (keyValue === undefined || keyValue === null || keyValue === "") {
      throw new MappingError(
        `Key column has no mapped value for this record — set the field map so the key column always receives a value.`,
      );
    }
    // Postgres JSONB path equality. Cast to text for non-string types if needed;
    // for v1 we match on the raw JSON value.
    existing = await prisma.baseRecord.findFirst({
      where: {
        tableId,
        deletedAt: null,
        values: { path: [keyFieldId], equals: keyValue as Prisma.InputJsonValue },
      },
      select: { id: true },
    });
  }

  if (action === "insert" && existing) {
    // No-op for insert-only when row exists.
    return { action: "skipped_existing", recordId: existing.id, tableId };
  }
  if (action === "update" && !existing) {
    // Skip rather than fail — update-only on a missing row is benign.
    return { action: "skipped_missing", tableId };
  }
  const refusal = await makerRefusal(prisma, {
    tableId,
    makerId: userId,
    write: existing ? { kind: "edit", entryIds: [existing.id] } : { kind: "contribute" },
  });
  if (refusal) throw new MappingError(refusal.message);

  if (action === "insert") {
    const created = await prisma.baseRecord.create({
      data: { tableId, values: values as unknown as Prisma.InputJsonValue, createdById: userId },
    });
    await publishRecordWrite(prisma, { tableId, recordId: created.id, before: null, after: values, actorId: userId, collect });
    return { action: "inserted", recordId: created.id, tableId };
  }

  if (action === "update" && existing) {
    const current = await prisma.baseRecord.findUnique({ where: { id: existing.id }, select: { values: true } });
    const before = (current?.values ?? {}) as Record<string, unknown>;
    const merged = { ...before, ...values };
    await prisma.baseRecord.update({
      where: { id: existing.id },
      data: { values: merged as unknown as Prisma.InputJsonValue },
    });
    await publishRecordWrite(prisma, { tableId, recordId: existing.id, before, after: merged, actorId: userId, collect });
    return { action: "updated", recordId: existing.id, tableId };
  }

  // upsert
  if (existing) {
    const current = await prisma.baseRecord.findUnique({ where: { id: existing.id }, select: { values: true } });
    const before = (current?.values ?? {}) as Record<string, unknown>;
    const merged = { ...before, ...values };
    await prisma.baseRecord.update({
      where: { id: existing.id },
      data: { values: merged as unknown as Prisma.InputJsonValue },
    });
    await publishRecordWrite(prisma, { tableId, recordId: existing.id, before, after: merged, actorId: userId, collect });
    return { action: "updated", recordId: existing.id, tableId };
  }
  const created = await prisma.baseRecord.create({
    data: { tableId, values: values as unknown as Prisma.InputJsonValue, createdById: userId },
  });
  await publishRecordWrite(prisma, { tableId, recordId: created.id, before: null, after: values, actorId: userId, collect });
  return { action: "inserted", recordId: created.id, tableId };
}

/**
 * Routine destination: append the external record as a RoutineRunTask in
 * today's RoutineRun. Throws MappingError with a specific reason when
 * something prevents the sync (no routine, no same-day run, no tasks).
 *
 * Review R3 (spec 078 T076, F2): the routine lookup is scoped to the
 * integration's workspace (`workspaceId` — the value the sync worker passes).
 * A mapping stored before the fix pointing at another workspace's routine is
 * skipped with a reason that names no foreign routine, and writes nothing.
 */
async function applyToRoutine(
  externalRecord: ExternalRecord,
  mapped: Record<string, unknown>,
  cfg: Record<string, unknown> | null,
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
): Promise<Record<string, unknown> | null> {
  const routineId = (cfg ?? {})["routineId"];
  if (typeof routineId !== "string" || routineId.length === 0) {
    throw new MappingError(
      `Mapping has targetEntity="routine" but no config.routineId — assign a routine in the mapping editor.`,
    );
  }

  const routine = await prisma.routine.findFirst({
    where: { id: routineId, workspaceId },
    include: { tasks: { select: { id: true, title: true } } },
  });
  if (!routine || routine.deletedAt) {
    throw new MappingError(
      `Routine ${routineId} not found in this workspace (foreign target or deleted) — mapping skipped.`,
    );
  }
  if (!routine.isActive) {
    throw new MappingError(`Routine "${routine.name}" is inactive — activate it before syncing.`);
  }
  const routineTasks = routine.tasks;
  if (routineTasks.length === 0) {
    throw new MappingError(`Routine "${routine.name}" has no tasks — add at least one routine task before syncing.`);
  }

  // Find today's RoutineRun for this routine. We use the local UTC day window;
  // the schedule itself defines what counts as "today" via scheduledAt.
  const now = new Date();
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 0, 0, 0, 0));
  const dayEnd = new Date(dayStart.getTime() + 24 * 60 * 60 * 1000);

  const run = await prisma.routineRun.findFirst({
    where: {
      routineId,
      deletedAt: null,
      scheduledAt: { gte: dayStart, lt: dayEnd },
    },
    orderBy: { scheduledAt: "asc" },
  });
  if (!run) {
    throw new MappingError(
      `No same-day routine run for "${routine.name}" on ${dayStart.toISOString().slice(0, 10)} — run wasn't scheduled or has been missed.`,
    );
  }

  // Decide which RoutineTask to attach to. Heuristic: if `mapped.routineTaskName`
  // matches a task title (case-insensitive), use it; otherwise default to the
  // first task in the routine. (Future: configurable per-mapping.)
  const wantedName = (mapped["routineTaskName"] as string | undefined)?.toLowerCase().trim();
  const targetTask = wantedName
    ? routineTasks.find((t) => t.title.toLowerCase().trim() === wantedName) ?? routineTasks[0]!
    : routineTasks[0]!;

  // Upsert RoutineRunTask, keyed on (runId, routineTaskId) per the unique
  // index. completionData carries the mapped fields plus the externalId so
  // the same source record updates the same row on subsequent syncs.
  const externalId = externalRecord.id;
  const completionData: Record<string, unknown> = {
    ...mapped,
    _integration: { externalId, entity: externalRecord.entity, syncedAt: new Date().toISOString() },
  };

  const isCompleted =
    typeof mapped["isCompleted"] === "boolean"
      ? (mapped["isCompleted"] as boolean)
      : true; // arrival of an external record implies "happened"

  const upserted = await prisma.routineRunTask.upsert({
    where: { runId_routineTaskId: { runId: run.id, routineTaskId: targetTask.id } },
    create: {
      runId: run.id,
      routineTaskId: targetTask.id,
      isCompleted,
      completedAt: isCompleted ? new Date() : null,
      completedById: isCompleted ? userId : null,
      completionData: completionData as Prisma.InputJsonValue,
      completionStatus: (mapped["completionStatus"] as string) ?? null,
    },
    update: {
      isCompleted,
      completedAt: isCompleted ? new Date() : null,
      completedById: isCompleted ? userId : null,
      completionData: completionData as Prisma.InputJsonValue,
      completionStatus: (mapped["completionStatus"] as string) ?? null,
    },
  });

  return { ...mapped, id: upserted.id, action: "routine_run_task_upserted", routineRunId: run.id, routineTaskId: targetTask.id };
}
