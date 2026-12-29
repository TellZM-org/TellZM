import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import type {
  BaseField,
  BaseRecord,
  FieldValue,
  FilterTree,
  ProjectedRecord,
  SortSpec,
  SourceRef,
} from "@axon/shared-types";
import { permittedEntryFieldIds, resolveSpaceBehaviour, resolveStatusField } from "@axon/shared-types";
import { reportError } from "../../lib/instrument.js";
import { publishWorkflowEvents, type EventOrigin, type WorkflowEvent } from "../workflow/events.js";
import { cancelWaitingRuns } from "../workflow/waiting-runs.js";
import { ITEM_DELETED } from "../workflow/run-reasons.js";
import { resolveImportedOptions } from "./import-select-options.js";
import { compileFilterForCustom } from "./filter.js";
import { compileSortForCustom } from "./sort.js";
import { validateValue, fieldFromDb } from "./field-types.js";
import type { DetailedResult, ServiceResult } from "../../lib/service-result.js";
import { inverseOf } from "./base-field.service.js";
import { runRules } from "./base-table-rules.service.js";
import { touchTableVersion } from "./table-version.js";
import { openTableIds } from "./table-access.js";
import { followsProject } from "../linked-entity.service.js";

const MAX_VALUES_PAYLOAD_BYTES = 256 * 1024;

/**
 * For each linked select/multi_select field whose value is being SET, snapshot
 * the current source label into `field.config.cachedLabels[optionId]`. First
 * write wins — once a label is captured for an id it is never overwritten, so
 * existing entries keep their labels even if the source value is later renamed
 * or the linked table is swapped out.
 */
async function snapshotLinkedLabels(
  prisma: PrismaClient,
  fields: BaseField[],
  values: Record<string, FieldValue>,
): Promise<void> {
  type Cfg = {
    optionsMode?: "inline" | "linked";
    sourceTableId?: string;
    sourceLabelFieldId?: string;
    cachedLabels?: Record<string, string>;
  };
  const targets = fields.filter((f) => {
    if (f.type !== "select" && f.type !== "multi_select") return false;
    if (!(f.id in values)) return false;
    const cfg = (f.config ?? {}) as Cfg;
    const linked = cfg.optionsMode === "linked" || (cfg.optionsMode === undefined && !!cfg.sourceTableId);
    return linked && !!cfg.sourceTableId;
  });
  if (targets.length === 0) return;

  for (const f of targets) {
    const cfg = (f.config ?? {}) as Cfg & Record<string, unknown>;
    const value = values[f.id];
    const ids = Array.isArray(value) ? value : value ? [value] : [];
    const stringIds = ids.filter((v): v is string => typeof v === "string");
    if (stringIds.length === 0) continue;

    let labelFieldId = cfg.sourceLabelFieldId ?? null;
    if (!labelFieldId) {
      const sourceTable = await prisma.baseTable.findUnique({
        where: { id: cfg.sourceTableId! },
        select: { primaryFieldId: true },
      });
      labelFieldId = sourceTable?.primaryFieldId ?? null;
    }
    if (!labelFieldId) continue;

    const cachedLabels: Record<string, string> = { ...(cfg.cachedLabels ?? {}) };
    // Only fetch source rows for ids we haven't already snapshotted.
    const missing = stringIds.filter((id) => !cachedLabels[id]);
    if (missing.length === 0) continue;
    const sources = await prisma.baseRecord.findMany({
      where: { id: { in: missing }, tableId: cfg.sourceTableId!, deletedAt: null },
      select: { id: true, values: true },
    });
    let changed = false;
    for (const r of sources) {
      const v = (r.values as Record<string, unknown> | null)?.[labelFieldId];
      if (typeof v === "string" && v.length > 0) {
        cachedLabels[r.id] = v;
        changed = true;
      }
    }
    if (!changed) continue;
    await prisma.baseField.update({
      where: { id: f.id },
      data: { config: { ...cfg, cachedLabels } as object },
    });
  }
}

type RecordRow = {
  id: string;
  tableId: string;
  values: unknown;
  createdById: string;
  sourceType?: string | null;
  sourceEntityId?: string | null;
  sourceEntityName?: string | null;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
};

function toRecord(row: RecordRow): BaseRecord {
  const values = (row.values ?? {}) as Record<string, FieldValue>;
  const { __quarantine, ...rest } = values as Record<string, FieldValue> & {
    __quarantine?: Record<string, FieldValue>;
  };
  // Records are also read without a person (shared views, data APIs). The project or page a form was opened from is not
  // named here (spec 086); the list of submissions asks for the viewer. A process run can bear the name of its project,
  // so its name is left to the run itself.
  const known = !followsProject(row.sourceType ?? "");
  const named = known && row.sourceType !== "form_process";
  return {
    id: row.id,
    tableId: row.tableId,
    values: rest,
    __quarantine: __quarantine ?? undefined,
    createdById: row.createdById,
    sourceType: row.sourceType ?? null,
    sourceEntityId: known ? (row.sourceEntityId ?? null) : null,
    sourceEntityName: named ? (row.sourceEntityName ?? null) : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
  };
}

function toProjected(record: BaseRecord, tableId: string): ProjectedRecord {
  return {
    id: record.id,
    sourceRef: { kind: "custom", id: tableId },
    values: record.values,
    isReadOnly: false,
    createdById: record.createdById,
    sourceType: record.sourceType,
    sourceEntityId: record.sourceEntityId,
    sourceEntityName: record.sourceEntityName,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function validatePayloadSize(values: Record<string, FieldValue>): ServiceResult<true> {
  const size = Buffer.byteLength(JSON.stringify(values), "utf8");
  if (size > MAX_VALUES_PAYLOAD_BYTES)
    return { error: "PAYLOAD_TOO_LARGE", message: `values payload exceeds ${MAX_VALUES_PAYLOAD_BYTES} bytes` };
  return { data: true };
}

export async function loadLiveFields(prisma: PrismaClient, tableId: string): Promise<BaseField[]> {
  const rows = await prisma.baseField.findMany({
    where: { tableId, deletedAt: null },
    orderBy: { position: "asc" },
  });
  return rows.map(fieldFromDb);
}

type ContentTypeContext = {
  id: string;
  name: string;
  fieldIds: string[];
} | null;

/**
 * Content-type rules apply only to space entries. A table that belongs to no
 * space returns null and the caller skips them entirely, which is what keeps
 * generic data-table writes unaffected.
 */
type SpaceContext = { id: string; workspaceId: string; config: unknown } | null;

/**
 * The Space owning this table, if any. Loaded once per write and shared by the
 * content-type check and the required-field check — the latter applies even to
 * entries that declare no content type, so it cannot piggyback on
 * resolveContentType's early return.
 */
async function loadSpaceForTable(
  prisma: PrismaClient,
  tableId: string,
): Promise<SpaceContext> {
  return prisma.space.findFirst({
    where: { tableId, deletedAt: null },
    select: { id: true, workspaceId: true, config: true },
  });
}

/** A workflow event with its id made here (contracts/events.md: a uuid made at the source). */
function workflowEvent(event: Omit<WorkflowEvent, "eventId">): WorkflowEvent {
  return { eventId: randomUUID(), ...event };
}

/** The values without the internal `__` keys (the content-type marker, the quarantine). */
function visibleValues(values: Record<string, FieldValue>): Record<string, FieldValue> {
  return Object.fromEntries(Object.entries(values).filter(([key]) => !key.startsWith("__")));
}

/** The field ids whose value differs between two value maps. A missing key counts as null. */
function changedFieldIds(before: Record<string, FieldValue>, after: Record<string, FieldValue>): string[] {
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys].filter(
    (key) =>
      !key.startsWith("__") &&
      JSON.stringify(before[key] ?? null) !== JSON.stringify(after[key] ?? null),
  );
}

/** The named keys of a value map, null where a key is absent. */
function pickValues(values: Record<string, FieldValue>, keys: readonly string[]): Record<string, FieldValue> {
  return Object.fromEntries(keys.map((key) => [key, values[key] ?? null]));
}

/**
 * Publishes the workflow events one record write produced.
 *
 * Called after the write and its table rules have committed (contracts/events.md rule 1). It is not
 * awaited by the write: a slow rule must not hold a save, and the publisher never throws. A bulk path
 * passes `collect` to get its events back in one list and publishes that list once (rule 2).
 */
function publishRecordEvents(
  prisma: PrismaClient,
  events: WorkflowEvent[],
  sink: { origin?: EventOrigin; collect?: WorkflowEvent[] },
): void {
  if (events.length === 0) return;
  if (sink.collect) {
    sink.collect.push(...events);
    return;
  }
  void publishWorkflowEvents(prisma, events, sink.origin).catch((err: unknown) => {
    reportError(err, { tags: { area: "record-publish" } });
  });
}

/** Where a record write happened, shared by its events. */
type RecordScope = {
  workspaceId: string;
  tableId: string;
  recordId: string;
  actorId: string | null;
  space: SpaceContext;
};

/** The events of a record created from `values` (after the table rules): one `record.field_changed`
 *  for any table that set a field, and `space_entry.created` for a space table. */
function createdRecordEvents(scope: RecordScope, values: Record<string, FieldValue>): WorkflowEvent[] {
  const events: WorkflowEvent[] = [];
  const changed = changedFieldIds({}, values);
  if (changed.length > 0) {
    events.push(
      workflowEvent({
        type: "record.field_changed",
        workspaceId: scope.workspaceId,
        projectId: null,
        actorId: scope.actorId,
        item: { kind: "record", id: scope.recordId },
        changed,
        before: {},
        after: pickValues(values, changed),
        data: { tableId: scope.tableId },
      }),
    );
  }
  if (scope.space) {
    events.push(
      workflowEvent({
        type: "space_entry.created",
        workspaceId: scope.workspaceId,
        projectId: null,
        actorId: scope.actorId,
        item: { kind: "entry", id: scope.recordId },
        data: {
          spaceId: scope.space.id,
          tableId: scope.tableId,
          entryId: scope.recordId,
          contentTypeId: contentTypeIdOf(values) ?? null,
          values: visibleValues(values),
        },
      }),
    );
  }
  return events;
}

/** The events of a patch, from the values before and after it and its table rules: one
 *  `record.field_changed` for any table, and for a space table `space_entry.updated` and, when
 *  the status field moved, `space_entry.status_changed`. Nothing when no field changed. */
function patchedRecordEvents(
  scope: RecordScope,
  current: Record<string, FieldValue>,
  final: Record<string, FieldValue>,
  statusFieldId: string | null,
): WorkflowEvent[] {
  const changed = changedFieldIds(current, final);
  if (changed.length === 0) return [];
  const before = pickValues(current, changed);
  const after = pickValues(final, changed);
  const events: WorkflowEvent[] = [
    workflowEvent({
      type: "record.field_changed",
      workspaceId: scope.workspaceId,
      projectId: null,
      actorId: scope.actorId,
      item: { kind: "record", id: scope.recordId },
      changed,
      before,
      after,
      data: { tableId: scope.tableId },
    }),
  ];
  if (scope.space) {
    const data = {
      spaceId: scope.space.id,
      tableId: scope.tableId,
      entryId: scope.recordId,
      contentTypeId: contentTypeIdOf(final) ?? null,
      values: visibleValues(final),
      changed,
    };
    events.push(
      workflowEvent({
        type: "space_entry.updated",
        workspaceId: scope.workspaceId,
        projectId: null,
        actorId: scope.actorId,
        item: { kind: "entry", id: scope.recordId },
        changed,
        before,
        after,
        data,
      }),
    );
    // The status moved when the field changed (`changed` holds only fields whose value differs).
    // The status values sit under `status` on before/after, where the trigger reads them.
    if (statusFieldId !== null && changed.includes(statusFieldId)) {
      const from = current[statusFieldId] ?? null;
      const to = final[statusFieldId] ?? null;
      events.push(
        workflowEvent({
          type: "space_entry.status_changed",
          workspaceId: scope.workspaceId,
          projectId: null,
          actorId: scope.actorId,
          item: { kind: "entry", id: scope.recordId },
          changed,
          before: { ...before, status: from },
          after: { ...after, status: to },
          data: { ...data, statusFieldId, from, to },
        }),
      );
    }
  }
  return events;
}

/**
 * Required-field enforcement, scoped to spaces.
 *
 * `mode` is load-bearing. On create the whole record is in hand, so every
 * required field must be present. On patch only the supplied keys are checked:
 * holding a partial update to fields it does not touch would make every
 * pre-existing entry uneditable the moment a field was marked required —
 * including uneditable for the purpose of filling that very field in.
 */
function validateRequiredFields(
  values: Record<string, FieldValue>,
  fields: BaseField[],
  requiredFieldIds: string[],
  mode: "create" | "patch",
): DetailedResult<true> {
  if (requiredFieldIds.length === 0) return { data: true };
  const byId = new Map(fields.map((f) => [f.id, f]));
  const isBlank = (v: FieldValue | undefined): boolean =>
    v === undefined || v === null || v === "" || (Array.isArray(v) && v.length === 0);

  const missing = requiredFieldIds.filter((id) => {
    if (mode === "patch" && !(id in values)) return false;
    return isBlank(values[id]);
  });
  if (missing.length === 0) return { data: true };

  const names = missing.map((id) => byId.get(id)?.name ?? id).join(", ");
  return {
    error: "REQUIRED_FIELD_MISSING",
    message: `Required: ${names}`,
    details: { fieldId: missing[0]!, fieldIds: missing },
  };
}

async function resolveContentType(
  prisma: PrismaClient,
  space: SpaceContext,
  contentTypeId: string | undefined,
): Promise<ServiceResult<ContentTypeContext>> {
  if (!contentTypeId) return { data: null };
  if (!space) return { data: null }; // not a space table — rule does not apply

  // `spaceId` in the where clause is load-bearing: looking the content type up
  // by id alone would silently accept one belonging to a different space.
  const ct = await prisma.spaceContentType.findFirst({
    where: { id: contentTypeId, spaceId: space.id },
    select: { id: true, name: true, fieldIds: true },
  });
  if (!ct) {
    return {
      error: "CONTENT_TYPE_NOT_IN_SPACE",
      message: `Content type ${contentTypeId} does not belong to this space`,
    };
  }
  return { data: { id: ct.id, name: ct.name, fieldIds: (ct.fieldIds as string[]) ?? [] } };
}

/** Reads the declared content type off a values map. Entries that carry none
 *  are validated by field existence and type only — untyped entries predate
 *  content types and must keep working. */
function contentTypeIdOf(values: Record<string, FieldValue>): string | undefined {
  const raw = values["__contentTypeId"];
  return typeof raw === "string" && raw.length > 0 ? raw : undefined;
}

/** Returns the values as they are stored: a choice given by its name becomes the choice. */
function validateValuesAgainstFields(
  values: Record<string, FieldValue>,
  fields: BaseField[],
  contentType: ContentTypeContext = null,
): DetailedResult<Record<string, FieldValue>> {
  const stored = { ...values };
  const fieldMap = new Map(fields.map((f) => [f.id, f]));
  // fieldId rides along so the error can name WHICH field is wrong — a public
  // form submitter has to be able to fix it without re-reading the whole form
  // (SC-006). Internal callers simply ignore `details`.
  const problems: Array<{ code: string; text: string; fieldId: string }> = [];
  const permitted = permittedEntryFieldIds(contentType, fields);

  for (const [key, value] of Object.entries(values)) {
    if (key.startsWith("__")) continue;
    const field = fieldMap.get(key);
    if (!field) {
      problems.push({ code: "UNKNOWN_FIELD", text: `Field ${key} does not exist`, fieldId: key });
      continue;
    }
    // After the `!field` check on purpose: a key that is not a table field at
    // all reports the more fundamental UNKNOWN_FIELD, not a content-type message.
    //
    // `permitted` is computed from the SHARED rule, not from ct.fieldIds
    // directly. Validating against the raw declared list rejected space-wide
    // fields (Category, Status, Assignee, ...) that the entry form legitimately
    // renders on every content type, which is what broke entry creation.
    if (permitted && !permitted.has(key)) {
      problems.push({
        fieldId: key,
        code: "FIELD_NOT_IN_CONTENT_TYPE",
        text: `Field ${key} ("${field.name}") is not declared on content type "${contentType!.name}"`,
      });
      continue;
    }
    const result = validateValue(field, value);
    if (!result.ok) {
      problems.push({ code: "TYPE_MISMATCH", text: `${field.name}: ${result.reason}`, fieldId: key });
    } else if (field.type === "select" || field.type === "multi_select") {
      stored[key] = result.coerced;
    }
  }

  if (problems.length === 0) return { data: stored };
  // The FIRST problem's code is returned deliberately: route status mappers
  // switch on it, so changing which code surfaces would change an HTTP status.
  // Only the message aggregates.
  return {
    error: problems[0]!.code,
    message: problems.map((p) => p.text).join("; "),
    details: { fieldId: problems[0]!.fieldId, fieldIds: problems.map((p) => p.fieldId) },
  };
}

/** Test-only alias — keeps the validator itself module-private while letting
 *  the aggregation test suite exercise it directly without widening the
 *  public API surface. */
export const validateValuesAgainstFieldsForTest = validateValuesAgainstFields;

async function validateRelationTargets(
  prisma: PrismaClient,
  values: Record<string, FieldValue>,
  fields: BaseField[],
): Promise<DetailedResult<true>> {
  const relationFields = fields.filter(
    (f) => f.type === "relation" && f.config.type === "relation",
  );
  for (const field of relationFields) {
    const raw = values[field.id];
    if (raw === null || raw === undefined) continue;
    const cfg = field.config.type === "relation" ? field.config : null;
    if (!cfg) continue;
    // Skip validation for special relation fields (bucket, workspace, project)
    // — they reference non-BaseTable entities and can't be validated against baseRecord
    const targetType = (cfg as Record<string, unknown>)["targetType"] as string | undefined;
    if (targetType) continue;
    const ids = cfg.cardinality === "single" ? [raw as string] : (raw as string[]);
    if (ids.length === 0) continue;
    const found = await prisma.baseRecord.findMany({
      where: { id: { in: ids }, tableId: cfg.targetTableId, deletedAt: null },
      select: { id: true },
    });
    if (found.length !== new Set(ids).size) {
      const missing = ids.filter((id) => !found.some((r) => r.id === id));
      return {
        error: "RELATION_TARGET_NOT_FOUND",
        message: `${field.name}: referenced records not found: ${missing.join(", ")}`,
        details: { fieldId: field.id },
      };
    }
  }
  return { data: true };
}

async function syncInverseRelations(
  prisma: PrismaClient,
  recordId: string,
  values: Record<string, FieldValue>,
  fields: BaseField[],
  oldValues?: Record<string, FieldValue>,
): Promise<void> {
  for (const field of fields) {
    if (field.type !== "relation" || field.config.type !== "relation") continue;
    const cfg = field.config;
    if ((cfg as Record<string, unknown>)["targetType"]) continue;
    if (cfg.cardinality === "many_to_many") continue;

    const raw = values[field.id];
    if (raw === undefined) continue;

    const newIds: string[] = raw === null ? [] : cfg.cardinality === "single" ? [raw as string] : Array.isArray(raw) ? raw as string[] : [];
    const oldRaw = oldValues?.[field.id];
    const oldIds: string[] = !oldRaw ? [] : cfg.cardinality === "single" ? [oldRaw as string] : Array.isArray(oldRaw) ? oldRaw as string[] : [];

    const toAdd = newIds.filter((id) => !oldIds.includes(id));
    const toRemove = oldIds.filter((id) => !newIds.includes(id));
    if (toAdd.length + toRemove.length === 0) continue;
    const inverse = await inverseOf(prisma, field);
    if (inverse === null) continue;
    const { id: inverseFieldId, tableId } = inverse;

    for (const targetId of toAdd) {
      const target = await prisma.baseRecord.findFirst({ where: { id: targetId, tableId, deletedAt: null } });
      if (!target) continue;
      const tv = (target.values ?? {}) as Record<string, FieldValue>;
      const current = tv[inverseFieldId];
      const currentArr: string[] = Array.isArray(current) ? current as string[] : typeof current === "string" && current ? [current] : [];
      if (!currentArr.includes(recordId)) {
        currentArr.push(recordId);
        await prisma.baseRecord.update({
          where: { id: targetId },
          data: { values: { ...tv, [inverseFieldId]: currentArr } as unknown as object },
        });
      }
    }

    for (const targetId of toRemove) {
      const target = await prisma.baseRecord.findFirst({ where: { id: targetId, tableId, deletedAt: null } });
      if (!target) continue;
      const tv = (target.values ?? {}) as Record<string, FieldValue>;
      const current = tv[inverseFieldId];
      const currentArr: string[] = Array.isArray(current) ? current as string[] : typeof current === "string" && current ? [current] : [];
      const filtered = currentArr.filter((id) => id !== recordId);
      await prisma.baseRecord.update({
        where: { id: targetId },
        data: { values: { ...tv, [inverseFieldId]: filtered.length > 0 ? filtered : null } as unknown as object },
      });
    }
  }
}

/** One write made outside this service's create and patch (a form, an import, an automation). */
export type RecordWrite = {
  tableId: string;
  recordId: string;
  /** The values before the write, or null for a create. */
  before: Record<string, unknown> | null;
  /** The values as stored after the write. */
  after: Record<string, unknown>;
  /** The person making the write; null when nobody is (anonymous, or a system write). */
  actorId: string | null;
  origin?: EventOrigin;
};

/**
 * The workflow events for a write that was made without `createRecord` / `patchRecord`. It builds the
 * same events those two publish: `space_entry.created`, or `space_entry.updated` and
 * `space_entry.status_changed` for a space table, and `record.field_changed` for any table. The caller
 * publishes them (contracts/events.md). Empty when the table does not exist or nothing changed.
 */
export async function recordWriteEvents(prisma: PrismaClient, write: RecordWrite): Promise<WorkflowEvent[]> {
  const table = await prisma.baseTable.findUnique({ where: { id: write.tableId }, select: { workspaceId: true } });
  if (!table) return [];
  const space = await loadSpaceForTable(prisma, write.tableId);
  const scope: RecordScope = {
    workspaceId: table.workspaceId,
    tableId: write.tableId,
    recordId: write.recordId,
    actorId: write.actorId,
    space,
  };
  const after = write.after as Record<string, FieldValue>;
  if (write.before === null) return createdRecordEvents(scope, after);
  const statusField = space ? resolveStatusField(await loadLiveFields(prisma, write.tableId)) : null;
  return patchedRecordEvents(scope, write.before as Record<string, FieldValue>, after, statusField?.id ?? null);
}

/**
 * `recordWriteEvents`, then publish (or collect for a bulk caller). Never refuses the write: a failure
 * is reported. The caller has already committed the write.
 */
export async function publishRecordWrite(
  prisma: PrismaClient,
  write: RecordWrite & { collect?: WorkflowEvent[] },
): Promise<void> {
  try {
    const events = await recordWriteEvents(prisma, write);
    publishRecordEvents(prisma, events, { origin: write.origin, collect: write.collect });
  } catch (err) {
    reportError(err, { tags: { area: "record-publish", kind: "raw-write" } });
  }
}

// ─── public API ─────────────────────────────────────────────

export async function createRecord(
  prisma: PrismaClient,
  input: {
    tableId: string;
    values: Record<string, FieldValue>;
    createdById: string;
    /** 058 US 12 — when set, the activity log emits the variant verb (e.g.
     *  `record.bulk_imported`) so the UI can distinguish import-origin rows. */
    source?: "manual" | "csv_import" | "form_view";
    /**
     * 062 — the origin to persist on the row itself (`sourceType` /
     * `sourceEntityId` / `sourceEntityName`).
     *
     * Separate from `source` above, which only picks an activity verb and is
     * deliberately left alone: adding persistence to it would start stamping
     * `sourceType: "manual"` on every ordinary create, changing existing rows'
     * meaning. Callers that want the origin recorded ask for it explicitly.
     *
     * This is what makes a public submission distinguishable from an entry a
     * member wrote (FR-007). Omitted ⇒ the columns stay null, exactly as today.
     */
    sourceRef?: { type: string; entityId?: string; entityName?: string };
    /**
     * The person who made this write (contracts/events.md, FR-020). It is `createdById` when omitted,
     * which is the editor for every signed-in caller. Public submissions pass null: the form owner is
     * the creator there, not the person writing.
     */
    actorId?: string | null;
    /** The origin of the workflow run that makes this write, if any (contracts/events.md rule 3). */
    origin?: EventOrigin;
    /** A bulk path gives a list here; the events go into it and the caller publishes them once. */
    collect?: WorkflowEvent[];
  },
): Promise<ServiceResult<ProjectedRecord>> {
  const table = await prisma.baseTable.findFirst({
    where: { id: input.tableId, deletedAt: null },
  });
  if (!table) return { error: "NOT_FOUND", message: "Table not found" };

  const fields = await loadLiveFields(prisma, input.tableId);
  const sizeCheck = validatePayloadSize(input.values);
  if ("error" in sizeCheck) return sizeCheck as ServiceResult<ProjectedRecord>;
  // Resolved here rather than by the caller: two of the four callers are
  // generic data-table paths with no space context to supply.
  const space = await loadSpaceForTable(prisma, input.tableId);
  const ctCheck = await resolveContentType(
    prisma,
    space,
    contentTypeIdOf(input.values),
  );
  if ("error" in ctCheck) return ctCheck as ServiceResult<ProjectedRecord>;
  const valCheck = validateValuesAgainstFields(input.values, fields, ctCheck.data);
  if ("error" in valCheck) return valCheck as ServiceResult<ProjectedRecord>;
  input = { ...input, values: valCheck.data };
  if (space) {
    const reqCheck = validateRequiredFields(
      input.values,
      fields,
      resolveSpaceBehaviour(space.config).requiredFieldIds,
      "create",
    );
    if ("error" in reqCheck) return reqCheck as ServiceResult<ProjectedRecord>;
  }
  const relCheck = await validateRelationTargets(prisma, input.values, fields);
  if ("error" in relCheck) return relCheck as ServiceResult<ProjectedRecord>;

  await snapshotLinkedLabels(prisma, fields, input.values);

  const row = await prisma.baseRecord.create({
    data: {
      tableId: input.tableId,
      values: input.values as unknown as object,
      createdById: input.createdById,
      ...(input.sourceRef
        ? {
            sourceType: input.sourceRef.type,
            sourceEntityId: input.sourceRef.entityId ?? null,
            sourceEntityName: input.sourceRef.entityName ?? null,
          }
        : {}),
    },
  });

  // 058 US 12 — emit creation activity entry. Distinguishes csv_import via verb.
  try {
    const { logActivity } = await import("./base-record-activity.service.js");
    const verb = input.source === "csv_import" ? "record.bulk_imported" : "record.created";
    await logActivity(prisma, row.id, input.createdById, verb, {
      fieldsSet: Object.keys(input.values),
      ...(input.source ? { source: input.source } : {}),
    });
  } catch {
    // Don't block the write on activity logging.
  }

  // Anonymous form submissions set the forward relation on the submitted row
  // but must not back-write the inverse pointer on linked records in another
  // table — the submitter is unauthenticated and cannot mutate second-table rows.
  if (input.source !== "form_view") {
    await syncInverseRelations(prisma, row.id, input.values, fields);
  }

  // Fire after-create rules — may set additional fields or soft-delete the record.
  const ruleResult = await runRules(prisma, {
    tableId: input.tableId,
    trigger: "created",
    recordId: row.id,
    values: input.values as Record<string, unknown>,
  });
  let finalRow = row;
  if (ruleResult.deleted) {
    finalRow = await prisma.baseRecord.update({
      where: { id: row.id },
      data: { deletedAt: new Date() },
    });
  } else if (
    JSON.stringify(ruleResult.values) !== JSON.stringify(input.values)
  ) {
    finalRow = await prisma.baseRecord.update({
      where: { id: row.id },
      data: { values: ruleResult.values as unknown as object },
    });
  }

  // Published from the stored values, so a table rule's own writes are part of what a workflow sees.
  const created = toRecord(finalRow);
  publishRecordEvents(
    prisma,
    createdRecordEvents(
      {
        workspaceId: table.workspaceId,
        tableId: input.tableId,
        recordId: finalRow.id,
        actorId: input.actorId !== undefined ? input.actorId : input.createdById,
        space,
      },
      created.values,
    ),
    { origin: input.origin, collect: input.collect },
  );

  await touchTableVersion(prisma, input.tableId);
  return { data: toProjected(created, input.tableId) };
}

export async function getRecord(
  prisma: PrismaClient,
  recordId: string,
): Promise<ServiceResult<ProjectedRecord>> {
  const row = await prisma.baseRecord.findFirst({
    where: { id: recordId, deletedAt: null },
  });
  if (!row) return { error: "NOT_FOUND", message: "Record not found" };
  return { data: toProjected(toRecord(row), row.tableId) };
}

export async function listRecords(
  prisma: PrismaClient,
  source: Extract<SourceRef, { kind: "custom" }>,
  opts: { filter?: FilterTree; sort?: SortSpec; cursor?: string; limit?: number },
): Promise<
  ServiceResult<{ items: ProjectedRecord[]; nextCursor: string | null }>
> {
  const limit = Math.min(Math.max(1, opts.limit ?? 100), 500);
  const fields = await loadLiveFields(prisma, source.id);
  const filter = opts.filter ?? { op: "and", children: [] };
  const sort = opts.sort ?? [{ fieldId: "__createdAt", direction: "desc" as const }];

  const { prismaWhere } = compileFilterForCustom(filter, fields);
  const orderBy = compileSortForCustom(sort);

  const rows = await prisma.baseRecord.findMany({
    where: { tableId: source.id, deletedAt: null, ...prismaWhere },
    orderBy,
    // After the record the last page ended with, whatever the order is.
    ...(opts.cursor ? { cursor: { id: opts.cursor }, skip: 1 } : {}),
    take: limit + 1,
  });

  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit);
  const nextCursor = hasMore ? page[page.length - 1]!.id : null;

  return {
    data: {
      items: page.map((r) => toProjected(toRecord(r), source.id)),
      nextCursor,
    },
  };
}

export async function patchRecord(
  prisma: PrismaClient,
  recordId: string,
  patch: Record<string, FieldValue>,
  /**
   * `emitEvents: false` suppresses every workflow event for this write (space_entry.* and
   * record.field_changed).
   *
   * `skipInverseSync: true` skips inverse relation back-writes on linked records
   * (used by anonymous public form revisions — forward link only).
   *
   * Automation uses emitEvents. A rule whose action patches the entry that triggered it
   * would otherwise emit space_entry.updated, match its own trigger, patch
   * again — forever. Suppressing the emission breaks that at the source rather
   * than relying on a depth counter to notice afterwards.
   *
   * The deliberate trade: one automated write cannot cascade into another
   * rule. Chaining is possible today via the workflow.run action, which is
   * explicit about it.
   *
   * `actorId` is the person making the change (FR-020). It defaults to null, never to the record's
   * creator. `origin` and `collect` work as on `createRecord`.
   */
  options?: {
    emitEvents?: boolean;
    skipInverseSync?: boolean;
    actorId?: string | null;
    origin?: EventOrigin;
    collect?: WorkflowEvent[];
  },
): Promise<ServiceResult<ProjectedRecord>> {
  const existing = await prisma.baseRecord.findFirst({
    where: { id: recordId, deletedAt: null },
  });
  if (!existing) return { error: "NOT_FOUND", message: "Record not found" };

  const fields = await loadLiveFields(prisma, existing.tableId);
  // The content type comes from the STORED record unless the patch overrides
  // it — otherwise editing one field of a typed entry would be validated as
  // untyped. Only the keys actually supplied are checked, so a record holding
  // a stray undeclared field stays editable on its other fields.
  const storedValues = (existing.values ?? {}) as Record<string, FieldValue>;
  const space = await loadSpaceForTable(prisma, existing.tableId);
  const ctCheck = await resolveContentType(
    prisma,
    space,
    contentTypeIdOf(patch) ?? contentTypeIdOf(storedValues),
  );
  if ("error" in ctCheck) return ctCheck as ServiceResult<ProjectedRecord>;
  const valCheck = validateValuesAgainstFields(patch, fields, ctCheck.data);
  if ("error" in valCheck) return valCheck as ServiceResult<ProjectedRecord>;
  patch = valCheck.data;
  if (space) {
    const reqCheck = validateRequiredFields(
      patch,
      fields,
      resolveSpaceBehaviour(space.config).requiredFieldIds,
      "patch",
    );
    if ("error" in reqCheck) return reqCheck as ServiceResult<ProjectedRecord>;
  }
  const relCheck = await validateRelationTargets(prisma, patch, fields);
  if ("error" in relCheck) return relCheck as ServiceResult<ProjectedRecord>;

  const current = (existing.values ?? {}) as Record<string, FieldValue>;
  const merged: Record<string, FieldValue> = { ...current };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) {
      delete merged[key];
    } else {
      merged[key] = value;
    }
  }
  const sizeCheck = validatePayloadSize(merged);
  if ("error" in sizeCheck) return sizeCheck as ServiceResult<ProjectedRecord>;

  await snapshotLinkedLabels(prisma, fields, patch);

  let updated = await prisma.baseRecord.update({
    where: { id: recordId },
    data: { values: merged as unknown as object },
  });

  // 058 US 12 — emit field-updated activity entry. One per call (per-cell logs
  // would explode on bulk imports). Actor is null at this layer (route adapter
  // could attach userId in a follow-up).
  try {
    const { logActivity, buildChangesMeta } = await import("./base-record-activity.service.js");
    const meta = buildChangesMeta(current as Record<string, unknown>, merged as Record<string, unknown>);
    const changes = meta.changes as Record<string, unknown> | undefined;
    if (changes && Object.keys(changes).length > 0) {
      await logActivity(prisma, recordId, options?.actorId ?? null, "record.field_updated", { ...meta, source: "manual" });
    }
  } catch {
    /* don't block write */
  }

  if (!options?.skipInverseSync) {
    await syncInverseRelations(prisma, recordId, patch, fields, current);
  }

  // Fire after-update rules — may overwrite further fields or soft-delete.
  const ruleResult = await runRules(prisma, {
    tableId: existing.tableId,
    trigger: "updated",
    recordId,
    values: merged as Record<string, unknown>,
  });
  if (ruleResult.deleted) {
    updated = await prisma.baseRecord.update({
      where: { id: recordId },
      data: { deletedAt: new Date() },
    });
  } else if (JSON.stringify(ruleResult.values) !== JSON.stringify(merged)) {
    updated = await prisma.baseRecord.update({
      where: { id: recordId },
      data: { values: ruleResult.values as unknown as object },
    });
  }

  // Published after the table rules (above), from the values as stored. A dedicated status event
  // is part of `patchedRecordEvents`: "did the status move" is the question most rules ask.
  if (options?.emitEvents !== false) {
    const table = await prisma.baseTable.findUnique({
      where: { id: updated.tableId },
      select: { workspaceId: true },
    });
    if (table) {
      const statusField = space ? resolveStatusField(fields) : null;
      publishRecordEvents(
        prisma,
        patchedRecordEvents(
          {
            workspaceId: table.workspaceId,
            tableId: updated.tableId,
            recordId: updated.id,
            actorId: options?.actorId ?? null,
            space,
          },
          current,
          toRecord(updated).values,
          statusField?.id ?? null,
        ),
        { origin: options?.origin, collect: options?.collect },
      );
    }
  }

  await touchTableVersion(prisma, updated.tableId);
  return { data: toProjected(toRecord(updated), updated.tableId) };
}

export async function deleteRecord(
  prisma: PrismaClient,
  recordId: string,
): Promise<ServiceResult<{ recordId: string; tableId: string }>> {
  const existing = await prisma.baseRecord.findFirst({
    where: { id: recordId, deletedAt: null },
  });
  if (!existing) return { error: "NOT_FOUND", message: "Record not found" };
  await prisma.baseRecord.update({
    where: { id: recordId },
    data: { deletedAt: new Date() },
  });
  // Spec 080 (M9): a run waiting on this record, or on this space entry (the spaces route deletes entries through
  // here, and their runs carry kind "entry"), is cancelled at once. Runs after the soft-delete has committed; a
  // failure is reported and never fails the delete.
  try {
    await cancelWaitingRuns(
      prisma,
      { itemKind: { in: ["record", "entry"] }, itemId: recordId },
      ITEM_DELETED,
    );
  } catch (err) {
    reportError(err, { tags: { area: "workflow", op: "cancel-waiting-on-record-delete" } });
  }
  // 058 US 12
  try {
    const { logActivity } = await import("./base-record-activity.service.js");
    await logActivity(prisma, recordId, null, "record.deleted");
  } catch { /* don't block */ }
  await touchTableVersion(prisma, existing.tableId);
  return { data: { recordId, tableId: existing.tableId } };
}

export async function restoreRecord(
  prisma: PrismaClient,
  recordId: string,
): Promise<ServiceResult<ProjectedRecord>> {
  const row = await prisma.baseRecord.findUnique({ where: { id: recordId } });
  if (!row || !row.deletedAt) return { error: "NOT_FOUND", message: "Record not found" };
  const cutoff = new Date(Date.now() - 30 * 86400_000);
  if (row.deletedAt < cutoff) return { error: "EXPIRED", message: "Recovery window expired" };
  const updated = await prisma.baseRecord.update({
    where: { id: recordId },
    data: { deletedAt: null },
  });
  await touchTableVersion(prisma, updated.tableId);
  return { data: toProjected(toRecord(updated), updated.tableId) };
}

/**
 * Find records that reference the given target record via a relation field
 * on another table. Relation fields store either a single string (cardinality "single")
 * or a string[] (cardinality "multi") in `values.<fieldId>`. The JSONB GIN index
 * handles both via the `@>` containment operator.
 */
export async function listInverseLinks(
  prisma: PrismaClient,
  input: {
    targetRecordId: string;
    targetTableId: string;
    /** Records of a table that is closed to this person are left out. */
    viewerId: string;
    fromFieldId?: string; // optional — scope to one specific relation field
    limit?: number;
  },
): Promise<
  ServiceResult<{
    groups: Array<{
      fromTableId: string;
      fromTableName: string;
      fromFieldId: string;
      fromFieldName: string;
      records: ProjectedRecord[];
    }>;
  }>
> {
  const limit = Math.min(input.limit ?? 50, 200);

  // Find every relation field on any other table that points at the target table.
  const relationFields = await prisma.baseField.findMany({
    where: { type: "relation", deletedAt: null },
    include: { table: true },
  });

  const pointing = relationFields.filter((f) => {
    const cfg = f.config as { type?: string; targetTableId?: string };
    if (cfg?.type !== "relation" || cfg.targetTableId !== input.targetTableId) return false;
    if (input.fromFieldId && f.id !== input.fromFieldId) return false;
    return true;
  });
  const open = await openTableIds(prisma, input.viewerId, pointing.map((f) => f.tableId));
  const matching = pointing.filter((f) => open.has(f.tableId));

  const groups: Array<{
    fromTableId: string;
    fromTableName: string;
    fromFieldId: string;
    fromFieldName: string;
    records: ProjectedRecord[];
  }> = [];

  for (const field of matching) {
    // JSONB containment: `"values"->'fieldId' @> '"targetId"'` for single cardinality,
    // or `"values"->'fieldId' @> '["targetId"]'` for multi.
    // Both forms are valid because `@>` on JSONB accepts a sub-document.
    const rows = await prisma.$queryRaw<
      Array<{
        id: string;
        tableId: string;
        values: unknown;
        createdById: string;
        createdAt: Date;
        updatedAt: Date;
        deletedAt: Date | null;
      }>
    >`
      SELECT id, "tableId", "values", "createdById", "createdAt", "updatedAt", "deletedAt"
      FROM "BaseRecord"
      WHERE "tableId" = ${field.table.id}
        AND "deletedAt" IS NULL
        AND (
          "values"->${field.id} @> ${JSON.stringify(input.targetRecordId)}::jsonb
          OR "values"->${field.id} @> ${JSON.stringify([input.targetRecordId])}::jsonb
        )
      ORDER BY "updatedAt" DESC
      LIMIT ${limit}
    `;

    if (rows.length === 0) continue;

    groups.push({
      fromTableId: field.table.id,
      fromTableName: field.table.name,
      fromFieldId: field.id,
      fromFieldName: field.name,
      records: rows.map((r) => toProjected(toRecord(r), r.tableId)),
    });
  }

  return { data: { groups } };
}

export async function bulkOperate(
  prisma: PrismaClient,
  tableId: string,
  createdById: string,
  operations: Array<
    | { op: "create"; values: Record<string, FieldValue> }
    | { op: "update"; id: string; values: Record<string, FieldValue> }
    | { op: "delete"; id: string }
  >,
  options: { source?: "manual" | "csv_import"; autoCreateSelectOptions?: boolean } = {},
): Promise<
  ServiceResult<{
    results: Array<{ op: string; id: string | null; status: "ok" | "error"; error?: string }>;
  }>
> {
  // Service-level cap aligned with the route-level 10k cap (058 US 9 FR-024).
  // Route-level enforcement still rejects > 10,000 first; this is a defence-in-depth.
  if (operations.length > 10_000)
    return { error: "VALIDATION", message: "Max 10,000 operations per bulk request" };

  const fields = await loadLiveFields(prisma, tableId);
  const fieldsById = new Map(fields.map((f) => [f.id, f]));
  const results: Array<{ op: string; id: string | null; status: "ok" | "error"; error?: string }> = [];
  // The events of every write in this batch, published once after the loop (contracts/events.md rule 2).
  const pending: WorkflowEvent[] = [];

  for (const op of operations) {
    try {
      if (op.op === "create") {
        const values = options.autoCreateSelectOptions
          ? await resolveImportedOptions(prisma, op.values, fieldsById)
          : op.values;
        const r = await createRecord(prisma, {
          tableId,
          values,
          createdById,
          collect: pending,
          ...(options.source ? { source: options.source } : {}),
        });
        if ("error" in r) results.push({ op: "create", id: null, status: "error", error: r.message });
        else results.push({ op: "create", id: r.data.id, status: "ok" });
      } else if (op.op === "update") {
        // Ensure target belongs to this table
        const found = await prisma.baseRecord.findFirst({ where: { id: op.id, tableId } });
        if (!found) {
          results.push({ op: "update", id: op.id, status: "error", error: "NOT_FOUND" });
          continue;
        }
        void fields; // fields loaded once for payload validation in patchRecord
        const r = await patchRecord(prisma, op.id, op.values, { actorId: createdById, collect: pending });
        if ("error" in r) results.push({ op: "update", id: op.id, status: "error", error: r.message });
        else results.push({ op: "update", id: op.id, status: "ok" });
      } else {
        const found = await prisma.baseRecord.findFirst({ where: { id: op.id, tableId } });
        if (!found) {
          results.push({ op: "delete", id: op.id, status: "error", error: "NOT_FOUND" });
          continue;
        }
        await deleteRecord(prisma, op.id);
        results.push({ op: "delete", id: op.id, status: "ok" });
      }
    } catch (e) {
      results.push({
        op: op.op,
        id: "id" in op ? op.id : null,
        status: "error",
        error: e instanceof Error ? e.message : "unknown",
      });
    }
  }
  publishRecordEvents(prisma, pending, {});
  await touchTableVersion(prisma, tableId);
  return { data: { results } };
}

/**
 * Find-or-create-or-patch. `match` is a set of scalar field/value pairs
 * combined with AND (only scalar-equality types are supported — text,
 * long_text, number, date, datetime, url, email, select, user). If exactly
 * one live record matches, it's patched with `values` (shallow merge, same
 * semantics as patchRecord). If zero match, a record is created with
 * `{ ...match, ...values }`. If 2+ match, returns VALIDATION — the caller
 * must narrow the match.
 */
export async function upsertRecord(
  prisma: PrismaClient,
  input: {
    tableId: string;
    match: Record<string, FieldValue>;
    values: Record<string, FieldValue>;
    createdById: string;
    /** Asked before a record that was found is changed: the reason it may not be, or null. */
    refuseUpdate?: (recordId: string) => Promise<string | null>;
  },
): Promise<ServiceResult<{ record: ProjectedRecord; created: boolean }>> {
  const matchKeys = Object.keys(input.match);
  if (matchKeys.length === 0)
    return { error: "VALIDATION", message: "match must include at least one fieldId" };

  const table = await prisma.baseTable.findFirst({
    where: { id: input.tableId, deletedAt: null },
    select: { id: true },
  });
  if (!table) return { error: "NOT_FOUND", message: "Table not found" };

  const fields = await loadLiveFields(prisma, input.tableId);
  const fieldsById = new Map(fields.map((f) => [f.id, f]));
  for (const fid of matchKeys) {
    const f = fieldsById.get(fid);
    if (!f) return { error: "VALIDATION", message: `Unknown match fieldId: ${fid}` };
    // Reject types where JSON-path equality is ambiguous or array-shaped.
    if (f.type === "multi_select" || f.type === "attachment" || f.type === "relation" || f.type === "checklist" || f.type === "rich_text" || f.type === "long_text") {
      return { error: "VALIDATION", message: `match field ${fid} (${f.type}) is not a scalar-equality type` };
    }
    const v = input.match[fid];
    if (v === null || v === undefined) {
      return { error: "VALIDATION", message: `match value for ${fid} must not be null` };
    }
  }

  const andClauses = matchKeys.map((fid) => ({
    values: { path: [fid], equals: input.match[fid] as Prisma.InputJsonValue },
  }));
  const matches = await prisma.baseRecord.findMany({
    where: { tableId: input.tableId, deletedAt: null, AND: andClauses },
    select: { id: true },
    take: 2,
  });

  if (matches.length > 1) {
    return { error: "VALIDATION", message: "match is ambiguous — >1 record matches; narrow the match" };
  }

  if (matches.length === 1) {
    const refusal = await input.refuseUpdate?.(matches[0]!.id);
    if (refusal) return { error: "FORBIDDEN", message: refusal };
    const patched = await patchRecord(prisma, matches[0]!.id, input.values, { actorId: input.createdById });
    if ("error" in patched) return patched;
    return { data: { record: patched.data, created: false } };
  }

  const merged: Record<string, FieldValue> = { ...input.match, ...input.values };
  const created = await createRecord(prisma, {
    tableId: input.tableId,
    values: merged,
    createdById: input.createdById,
  });
  if ("error" in created) return created;
  return { data: { record: created.data, created: true } };
}
