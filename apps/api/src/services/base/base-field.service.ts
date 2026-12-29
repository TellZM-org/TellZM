import type { PrismaClient } from "@prisma/client";
import type { BaseField, FieldType, FieldTypeConfig, FieldValue } from "@axon/shared-types";
import { FieldTypeConfigSchema, fieldFromDb } from "./field-types.js";
import { touchTableVersion } from "./table-version.js";
import type { ServiceError, ServiceResult } from "../../lib/service-result.js";
import { spaceWriteRefusal } from "../space/space-permissions.service.js";

type FieldRow = {
  id: string;
  tableId: string;
  name: string;
  type: string;
  config: unknown;
  position: number;
  isPrimary: boolean;
  deletedAt: Date | null;
};

function toField(row: FieldRow): BaseField {
  return fieldFromDb(row);
}

/**
 * Cross-workspace target check for field configs that reach into ANOTHER
 * table (spec 078, access-control.md §2 item 5). A relation's
 * `config.targetTableId` and a linked select's `config.sourceTableId` name a
 * destination table in the request BODY, so the URL workspace guard never
 * sees them — this is the separate destination-side check, answered 404 when
 * the target is missing or belongs to another workspace. Without it a
 * relation field would write an inverse field INTO another workspace's
 * table, and a linked select would read that workspace's records as option
 * labels.
 *
 * Cross-entity relations are excluded: their `__system_*` target tables are
 * per-workspace by construction (createCrossEntityInverseField looks the
 * system table up within the source table's own workspace).
 */
async function assertFieldTargetInWorkspace(
  prisma: PrismaClient,
  workspaceId: string,
  config: FieldTypeConfig,
): Promise<ServiceError | null> {
  if (!config || typeof config !== "object" || typeof config.type !== "string") return null;
  let targetTableId: string | undefined;
  if (config.type === "relation") {
    if (config.targetTableId.startsWith("__system_")) return null;
    targetTableId = config.targetTableId;
  } else if (config.type === "select" || config.type === "multi_select") {
    const linked =
      config.optionsMode === "linked" ||
      (config.optionsMode === undefined && !!config.sourceTableId);
    if (linked && config.sourceTableId) targetTableId = config.sourceTableId;
  }
  if (!targetTableId) return null;
  const target = await prisma.baseTable.findFirst({
    where: { id: targetTableId, deletedAt: null },
    select: { workspaceId: true },
  });
  if (!target || target.workspaceId !== workspaceId) {
    return { error: "NOT_FOUND", message: "Table not found" };
  }
  return null;
}

/** The column on the other side of a relation is made and named here only: a request that names one could reach any column. */
function withInverse(config: FieldTypeConfig, stored?: FieldTypeConfig): FieldTypeConfig {
  if (config.type !== "relation") return config;
  const { inverseFieldId: _named, ...own } = config;
  const kept = stored?.type === "relation" && stored.targetTableId === config.targetTableId ? stored.inverseFieldId : null;
  return kept ? { ...own, inverseFieldId: kept } : own;
}

/** The column on the other side, when it is a relation of the target table that points back to this one. */
export async function inverseOf(prisma: PrismaClient, field: { id: string; tableId: string; config: unknown }): Promise<{ id: string; tableId: string } | null> {
  const config = field.config as FieldTypeConfig | null;
  if (config?.type !== "relation" || !config.inverseFieldId) return null;
  const inverse = await prisma.baseField.findFirst({ where: { id: config.inverseFieldId, deletedAt: null }, select: { id: true, tableId: true, config: true } });
  const back = inverse?.config as FieldTypeConfig | null | undefined;
  return inverse && back?.type === "relation" && back.inverseFieldId === field.id && back.targetTableId === field.tableId
    ? { id: inverse.id, tableId: inverse.tableId }
    : null;
}

export async function createField(
  prisma: PrismaClient,
  tableId: string,
  input: { name: string; type: FieldType; config: FieldTypeConfig },
  /** Who adds it. A relation to the table of a space puts a column there only for somebody who manages the space. */
  userId: string,
): Promise<ServiceResult<BaseField>> {
  const name = input.name.trim();
  if (!name || name.length > 80)
    return { error: "VALIDATION", message: "name must be 1-80 chars" };

  const configParse = FieldTypeConfigSchema.safeParse(input.config);
  if (!configParse.success) return { error: "VALIDATION", message: "Invalid field config" };
  if (configParse.data.type !== input.type)
    return { error: "VALIDATION", message: "type and config.type mismatch" };
  const config = withInverse(configParse.data);

  const table = await prisma.baseTable.findFirst({ where: { id: tableId, deletedAt: null }, select: { id: true, name: true, workspaceId: true } });
  if (!table) return { error: "NOT_FOUND", message: "Table not found" };

  // Destination-side check: a relation/link config pointing at another
  // workspace's table is refused BEFORE any field or inverse field is written.
  const targetErr = await assertFieldTargetInWorkspace(prisma, table.workspaceId, config);
  if (targetErr) return targetErr;

  const conflict = await prisma.baseField.findFirst({
    where: { tableId, deletedAt: null, name: { equals: name, mode: "insensitive" } },
  });
  if (conflict) return { error: "NAME_CONFLICT", message: "A field with this name already exists" };

  const max = await prisma.baseField.aggregate({
    where: { tableId, deletedAt: null },
    _max: { position: true },
  });
  const position = (max._max.position ?? -1) + 1;

  const created = await prisma.baseField.create({
    data: {
      tableId,
      name,
      type: input.type,
      config: config as unknown as object,
      position,
      isPrimary: false,
    },
  });

  if (config.type === "relation") {
    const { targetTableId } = config;
    const changesTarget = targetTableId !== tableId || config.cardinality === "many_to_many";
    // Without the right the relation goes one way: the table of the space stays as it is.
    if (changesTarget && (await spaceWriteRefusal(prisma, targetTableId, userId, { kind: "structure" })) === null) {
      const inverseResult = await createInverseField(prisma, created, table, config);
      if (inverseResult) {
        await prisma.baseField.update({
          where: { id: created.id },
          data: {
            config: {
              ...config,
              inverseFieldId: inverseResult.id,
            },
          },
        });
        const refreshed = await prisma.baseField.findUnique({ where: { id: created.id } });
        if (refreshed) {
          await appendFieldToAllShowingViews(prisma, tableId, created.id);
          return { data: toField(refreshed) };
        }
      }
    }
  }

  await appendFieldToAllShowingViews(prisma, tableId, created.id);
  return { data: toField(created) };
}

/**
 * After a new field is added to a table, walk every view on the same source
 * and, if the view's `visibleFieldIds` was already showing every existing
 * field (i.e. it was the "show all" set), append the new field id so the
 * new column appears in that view automatically. Views with a hand-picked
 * subset stay untouched. Views with `visibleFieldIds: []` already mean
 * "show all" and need no change.
 */
async function appendFieldToAllShowingViews(
  prisma: PrismaClient,
  tableId: string,
  newFieldId: string,
): Promise<void> {
  try {
    const liveFields = await prisma.baseField.findMany({
      where: { tableId, deletedAt: null },
      select: { id: true },
    });
    const liveIds = new Set(liveFields.map((f) => f.id));
    // Drop the newly created field from the "old" set — we're checking
    // whether each view was showing every field that existed BEFORE the add.
    liveIds.delete(newFieldId);
    if (liveIds.size === 0) return;

    const views = await prisma.baseView.findMany({
      where: { sourceKind: "custom", sourceId: tableId, deletedAt: null },
      select: { id: true, config: true },
    });
    for (const v of views) {
      const cfg = v.config as { visibleFieldIds?: string[] } | null;
      const vis = Array.isArray(cfg?.visibleFieldIds) ? cfg!.visibleFieldIds! : [];
      if (vis.length === 0) continue; // empty = "show all", new field already visible
      if (vis.includes(newFieldId)) continue; // somehow already present
      const showsEveryOldField = liveIds.size === vis.length && vis.every((id) => liveIds.has(id));
      if (!showsEveryOldField) continue;
      await prisma.baseView.update({
        where: { id: v.id },
        data: {
          config: { ...(cfg ?? {}), visibleFieldIds: [...vis, newFieldId] } as unknown as object,
        },
      });
    }
  } catch {
    // Don't block field creation on a view bookkeeping failure.
  }
}

async function createInverseField(
  prisma: PrismaClient,
  sourceField: { id: string; tableId: string; name: string },
  sourceTable: { id: string; name: string; workspaceId?: string },
  sourceConfig: { targetTableId: string; cardinality: "single" | "multi" | "many_to_many"; targetType?: string },
): Promise<{ id: string } | null> {
  // Cross-entity relation: target is a system entity (project/task/section)
  const isCrossEntity =
    sourceConfig.targetTableId.startsWith("__system_") ||
    (sourceConfig.targetType && ["project", "task", "section"].includes(sourceConfig.targetType));

  if (isCrossEntity) {
    return createCrossEntityInverseField(prisma, sourceField, sourceTable, sourceConfig);
  }

  const targetTable = await prisma.baseTable.findFirst({
    where: { id: sourceConfig.targetTableId, deletedAt: null },
  });
  if (!targetTable) return null;

  let inverseName = sourceTable.name;
  const existing = await prisma.baseField.findFirst({
    where: { tableId: targetTable.id, deletedAt: null, name: { equals: inverseName, mode: "insensitive" } },
  });
  if (existing) inverseName = `${sourceTable.name} (${sourceField.name})`;

  const inverseCardinality = sourceConfig.cardinality === "many_to_many" ? "many_to_many" : "multi";

  const max = await prisma.baseField.aggregate({
    where: { tableId: targetTable.id, deletedAt: null },
    _max: { position: true },
  });
  const position = (max._max.position ?? -1) + 1;

  const inverse = await prisma.baseField.create({
    data: {
      tableId: targetTable.id,
      name: inverseName,
      type: "relation",
      config: {
        type: "relation",
        targetTableId: sourceField.tableId,
        cardinality: inverseCardinality,
        inverseFieldId: sourceField.id,
      },
      position,
      isPrimary: false,
    },
  });

  return { id: inverse.id };
}

async function createCrossEntityInverseField(
  prisma: PrismaClient,
  sourceField: { id: string; tableId: string; name: string },
  sourceTable: { id: string; name: string; workspaceId?: string },
  sourceConfig: { targetTableId: string; cardinality: "single" | "multi" | "many_to_many"; targetType?: string },
): Promise<{ id: string } | null> {
  // Determine entity type from targetType or targetTableId
  let entityType = sourceConfig.targetType;
  if (!entityType && sourceConfig.targetTableId.startsWith("__system_")) {
    // e.g. __system_projects -> project
    const suffix = sourceConfig.targetTableId.replace("__system_", "");
    entityType = suffix.endsWith("s") ? suffix.slice(0, -1) : suffix;
  }
  if (!entityType || !["project", "task", "section"].includes(entityType)) return null;

  // Get workspace from source table
  let workspaceId = (sourceTable as { workspaceId?: string }).workspaceId;
  if (!workspaceId) {
    const tbl = await prisma.baseTable.findFirst({ where: { id: sourceField.tableId } });
    if (!tbl) return null;
    workspaceId = tbl.workspaceId;
  }

  const systemTableName = `__system_${entityType}s`;

  // Find-or-create the system table
  let systemTable = await prisma.baseTable.findFirst({
    where: { name: systemTableName, workspaceId, deletedAt: null },
  });
  if (!systemTable) {
    const anyUser = await prisma.user.findFirst({ select: { id: true } });
    systemTable = await prisma.baseTable.create({
      data: {
        name: systemTableName,
        workspaceId,
        createdById: anyUser?.id ?? "",
      },
    });
    // Create a primary "Name" field on the system table
    await prisma.baseField.create({
      data: {
        tableId: systemTable.id,
        name: "Name",
        type: "text",
        config: { type: "text" },
        position: 0,
        isPrimary: true,
      },
    });
  }

  // Create inverse field on the system table
  let inverseName = sourceTable.name;
  const existing = await prisma.baseField.findFirst({
    where: { tableId: systemTable.id, deletedAt: null, name: { equals: inverseName, mode: "insensitive" } },
  });
  if (existing) inverseName = `${sourceTable.name} (${sourceField.name})`;

  const inverseCardinality = sourceConfig.cardinality === "many_to_many" ? "many_to_many" : "multi";

  const max = await prisma.baseField.aggregate({
    where: { tableId: systemTable.id, deletedAt: null },
    _max: { position: true },
  });
  const position = (max._max.position ?? -1) + 1;

  const inverse = await prisma.baseField.create({
    data: {
      tableId: systemTable.id,
      name: inverseName,
      type: "relation",
      config: {
        type: "relation",
        targetTableId: sourceField.tableId,
        cardinality: inverseCardinality,
        inverseFieldId: sourceField.id,
        targetType: entityType,
      },
      position,
      isPrimary: false,
    },
  });

  return { id: inverse.id };
}

export async function updateField(
  prisma: PrismaClient,
  fieldId: string,
  patch: {
    name?: string;
    position?: number;
    type?: FieldType;
    config?: FieldTypeConfig;
    confirm?: boolean;
  },
): Promise<
  ServiceResult<
    | { dryRun: true; affectedRecordCount: number; quarantinedRecordCount: number; willCommit: false }
    | {
        dryRun: false;
        field: BaseField;
        affectedRecordCount: number;
        quarantinedRecordCount: number;
      }
  >
> {
  const existing = await prisma.baseField.findFirst({
    where: { id: fieldId, deletedAt: null },
    include: { table: { select: { workspaceId: true } } },
  });
  if (!existing) return { error: "NOT_FOUND", message: "Field not found" };

  const typeChanged = patch.type !== undefined && patch.type !== existing.type;
  const configChanged = patch.config !== undefined;

  // Validate new config
  let newConfig: FieldTypeConfig | null = null;
  if (configChanged) {
    const parse = FieldTypeConfigSchema.safeParse(patch.config);
    if (!parse.success) return { error: "VALIDATION", message: "Invalid field config" };
    newConfig = withInverse(parse.data, existing.config as unknown as FieldTypeConfig);
    if (patch.type && newConfig.type !== patch.type)
      return { error: "VALIDATION", message: "type and config.type mismatch" };
  }

  // Destination-side check (see assertFieldTargetInWorkspace): a type/config
  // change must not aim the field at another workspace's table. Runs before
  // the coercion pipeline writes anything.
  if (typeChanged || configChanged) {
    const effectiveConfig = (newConfig ?? existing.config) as FieldTypeConfig;
    const targetErr = await assertFieldTargetInWorkspace(
      prisma,
      existing.table.workspaceId,
      effectiveConfig,
    );
    if (targetErr) return targetErr;
  }

  // Name conflict check
  if (patch.name !== undefined) {
    const name = patch.name.trim();
    if (!name || name.length > 80)
      return { error: "VALIDATION", message: "name must be 1-80 chars" };
    const conflict = await prisma.baseField.findFirst({
      where: {
        tableId: existing.tableId,
        deletedAt: null,
        id: { not: fieldId },
        name: { equals: name, mode: "insensitive" },
      },
    });
    if (conflict) return { error: "NAME_CONFLICT", message: "A field with this name already exists" };
  }

  // Simple metadata-only update
  if (!typeChanged && !configChanged) {
    const updated = await prisma.baseField.update({
      where: { id: fieldId },
      data: {
        name: patch.name,
        position: patch.position,
      },
    });
    await touchTableVersion(prisma, updated.tableId);
    return {
      data: {
        dryRun: false,
        field: toField(updated),
        affectedRecordCount: 0,
        quarantinedRecordCount: 0,
      },
    };
  }

  // Type or config change — run coercion pipeline
  const targetType = patch.type ?? (existing.type as FieldType);
  let targetConfig =
    newConfig ?? (existing.config as unknown as FieldTypeConfig);

  // For select/multi_select fields whose link config is changing, capture a
  // snapshot of every existing entry's label using the OLD source BEFORE we
  // overwrite the config. This is what protects the user's entries when they
  // switch linked table / label column / mode.
  if (newConfig && (newConfig.type === "select" || newConfig.type === "multi_select")) {
    type Cfg = {
      options?: Array<{ id: string; label: string; color?: string }>;
      sourceTableId?: string;
      sourceLabelFieldId?: string;
      optionsMode?: "inline" | "linked";
      cachedLabels?: Record<string, string>;
    };
    const existingCfg = (existing.config ?? {}) as Cfg;
    const newCfg = newConfig as Cfg;

    // Any change to the options source (mode toggle, table swap, label-field
    // swap) triggers a label snapshot under the OLD config so entries that
    // reference ids about to disappear keep their displayed labels.
    const sourceChanged =
      newCfg.sourceTableId !== existingCfg.sourceTableId ||
      newCfg.sourceLabelFieldId !== existingCfg.sourceLabelFieldId ||
      (newCfg.optionsMode ?? "inline") !== (existingCfg.optionsMode ?? "inline");

    const carried: Record<string, string> = { ...(existingCfg.cachedLabels ?? {}) };
    if (sourceChanged) {
      const captured = await captureCurrentLabels(prisma, fieldId, existing.tableId, existingCfg);
      for (const [id, label] of Object.entries(captured)) {
        if (!carried[id]) carried[id] = label; // First-write wins
      }
    }
    if (Object.keys(carried).length > 0) {
      targetConfig = { ...newConfig, cachedLabels: carried } as FieldTypeConfig;
    }
  }

  let affected = 0;
  let quarantined = 0;

  // When only the config changes (no type change), entry values are still
  // valid by construction — coerceValue short-circuits on `from === to`.
  // Skip the per-record write loop entirely. Avoids the destructive
  // `values: { [fieldId]: x }` overwrite that was wiping the rest of the
  // record's fields whenever someone toggled options or swapped linked
  // table on a select.
  if (typeChanged) {
    const records = await prisma.baseRecord.findMany({
      where: { tableId: existing.tableId, deletedAt: null },
      select: { id: true, values: true },
    });

    type Mutation = {
      id: string;
      existingValues: Record<string, FieldValue>;
      newValue: FieldValue;
      quarantinedValue?: FieldValue;
    };
    const mutations: Mutation[] = [];

    for (const r of records) {
      const values = (r.values ?? {}) as Record<string, FieldValue>;
      const current = values[fieldId];
      if (current === undefined || current === null) continue;
      affected++;
      const coerced = coerceValue(existing.type as FieldType, targetType, targetConfig, current);
      if (coerced.ok) {
        mutations.push({ id: r.id, existingValues: values, newValue: coerced.value });
      } else {
        quarantined++;
        mutations.push({ id: r.id, existingValues: values, newValue: null, quarantinedValue: current });
      }
    }

    if (!patch.confirm) {
      return {
        data: {
          dryRun: true,
          affectedRecordCount: affected,
          quarantinedRecordCount: quarantined,
          willCommit: false,
        },
      };
    }

    // Single update per record with a JS-merged JSON. Prisma 5 replaces the
    // whole JSON value on update, so we must reconstruct the full object.
    for (let i = 0; i < mutations.length; i += 1000) {
      const batch = mutations.slice(i, i + 1000);
      await prisma.$transaction(
        batch.map((m) => {
          const merged: Record<string, FieldValue> = { ...m.existingValues };
          if (m.newValue === null) delete merged[fieldId];
          else merged[fieldId] = m.newValue;
          if (m.quarantinedValue !== undefined) {
            const q = (merged["__quarantine"] as Record<string, FieldValue>) ?? {};
            q[fieldId] = m.quarantinedValue;
            merged["__quarantine"] = q as unknown as FieldValue;
          }
          return prisma.baseRecord.update({
            where: { id: m.id },
            data: { updatedAt: new Date(), values: merged as unknown as object },
          });
        }),
      );
    }
  } else if (!patch.confirm) {
    return {
      data: {
        dryRun: true,
        affectedRecordCount: 0,
        quarantinedRecordCount: 0,
        willCommit: false,
      },
    };
  }

  const updated = await prisma.baseField.update({
    where: { id: fieldId },
    data: {
      name: patch.name,
      type: targetType,
      config: targetConfig as unknown as object,
      position: patch.position,
    },
  });
  await touchTableVersion(prisma, updated.tableId);

  return {
    data: {
      dryRun: false,
      field: toField(updated),
      affectedRecordCount: affected,
      quarantinedRecordCount: quarantined,
    },
  };
}

export async function reorderFields(
  prisma: PrismaClient,
  tableId: string,
  fieldIds: string[],
): Promise<ServiceResult<BaseField[]>> {
  const existing = await prisma.baseField.findMany({
    where: { tableId, deletedAt: null },
    select: { id: true },
  });
  const existingIds = new Set(existing.map((f) => f.id));
  if (fieldIds.length !== existingIds.size || !fieldIds.every((id) => existingIds.has(id))) {
    return { error: "VALIDATION", message: "fieldIds must contain every live field exactly once" };
  }
  await prisma.$transaction(
    fieldIds.map((id, index) =>
      prisma.baseField.update({ where: { id }, data: { position: index } }),
    ),
  );
  const rows = await prisma.baseField.findMany({
    where: { tableId, deletedAt: null },
    orderBy: { position: "asc" },
  });
  return { data: rows.map(toField) };
}

export async function deleteField(
  prisma: PrismaClient,
  fieldId: string,
): Promise<ServiceResult<{ fieldId: string; tableId: string }>> {
  const existing = await prisma.baseField.findFirst({
    where: { id: fieldId, deletedAt: null },
  });
  if (!existing) return { error: "NOT_FOUND", message: "Field not found" };
  if (existing.isSystem) return { error: "FORBIDDEN", message: "System fields cannot be deleted" };
  if (existing.isPrimary) {
    const others = await prisma.baseField.count({
      where: { tableId: existing.tableId, deletedAt: null, id: { not: fieldId } },
    });
    if (others > 0) return { error: "PRIMARY_REQUIRED", message: "Cannot delete primary field while other fields exist" };
  }
  await prisma.baseField.update({ where: { id: fieldId }, data: { deletedAt: new Date() } });

  const inverse = await inverseOf(prisma, existing);
  if (inverse) await prisma.baseField.update({ where: { id: inverse.id }, data: { deletedAt: new Date() } });

  await touchTableVersion(prisma, existing.tableId);
  return { data: { fieldId, tableId: existing.tableId } };
}

export async function restoreField(
  prisma: PrismaClient,
  fieldId: string,
): Promise<ServiceResult<BaseField>> {
  const row = await prisma.baseField.findUnique({ where: { id: fieldId } });
  if (!row || !row.deletedAt) return { error: "NOT_FOUND", message: "Field not found" };
  const cutoff = new Date(Date.now() - 30 * 86400_000);
  if (row.deletedAt < cutoff) return { error: "EXPIRED", message: "Recovery window expired" };
  const updated = await prisma.baseField.update({
    where: { id: fieldId },
    data: { deletedAt: null },
  });
  return { data: toField(updated) };
}

// ─── coercion matrix (research.md Decision 3) ──────────────────

type CoerceResult = { ok: true; value: FieldValue } | { ok: false };

/**
 * Snapshot every option label currently visible to entries on the field,
 * using the OLD config. Handles both inline mode (read labels from
 * `oldCfg.options`) and linked mode (look them up in the source table).
 * Returns `{ optionId -> label }`. Called from updateField right before a
 * mode / source-table swap so entries don't lose their displayed labels.
 */
async function captureCurrentLabels(
  prisma: PrismaClient,
  fieldId: string,
  ownerTableId: string,
  oldCfg: {
    options?: Array<{ id: string; label: string }>;
    sourceTableId?: string;
    sourceLabelFieldId?: string;
    optionsMode?: "inline" | "linked";
  },
): Promise<Record<string, string>> {
  const records = await prisma.baseRecord.findMany({
    where: { tableId: ownerTableId, deletedAt: null },
    select: { values: true },
  });
  const ids = new Set<string>();
  for (const r of records) {
    const v = (r.values as Record<string, FieldValue> | null)?.[fieldId];
    if (typeof v === "string" && v.length > 0) ids.add(v);
    else if (Array.isArray(v)) for (const x of v) if (typeof x === "string" && x.length > 0) ids.add(x);
  }
  if (ids.size === 0) return {};

  const oldLinked =
    oldCfg.optionsMode === "linked" ||
    (oldCfg.optionsMode === undefined && !!oldCfg.sourceTableId);

  const out: Record<string, string> = {};

  if (oldLinked && oldCfg.sourceTableId) {
    let labelFieldId: string | null = oldCfg.sourceLabelFieldId ?? null;
    if (!labelFieldId) {
      const t = await prisma.baseTable.findUnique({
        where: { id: oldCfg.sourceTableId },
        select: { primaryFieldId: true },
      });
      labelFieldId = t?.primaryFieldId ?? null;
    }
    if (labelFieldId) {
      const sources = await prisma.baseRecord.findMany({
        where: { id: { in: [...ids] }, tableId: oldCfg.sourceTableId, deletedAt: null },
        select: { id: true, values: true },
      });
      for (const r of sources) {
        const lbl = (r.values as Record<string, unknown> | null)?.[labelFieldId];
        if (typeof lbl === "string" && lbl.length > 0) out[r.id] = lbl;
      }
    }
  } else {
    // Inline mode — pull labels straight from the saved option list.
    const byId = new Map((oldCfg.options ?? []).map((o) => [o.id, o.label]));
    for (const id of ids) {
      const lbl = byId.get(id);
      if (lbl) out[id] = lbl;
    }
  }

  return out;
}

function coerceValue(
  from: FieldType,
  to: FieldType,
  toConfig: FieldTypeConfig,
  value: FieldValue,
): CoerceResult {
  if (from === to) return { ok: true, value };

  const asString = (v: FieldValue): string => {
    if (v === null) return "";
    if (typeof v === "object") return JSON.stringify(v);
    return String(v);
  };

  if (to === "text" || to === "long_text") return { ok: true, value: asString(value) };

  if (to === "number") {
    const n = typeof value === "number" ? value : Number(asString(value));
    if (!Number.isFinite(n)) return { ok: false };
    return { ok: true, value: n };
  }

  if (to === "checkbox") {
    const s = asString(value).toLowerCase();
    if (["true", "1", "yes"].includes(s)) return { ok: true, value: true };
    if (["false", "0", "no"].includes(s)) return { ok: true, value: false };
    return { ok: false };
  }

  if (to === "date" || to === "datetime") {
    const s = asString(value);
    const ts = Date.parse(s);
    if (Number.isNaN(ts)) return { ok: false };
    return { ok: true, value: new Date(ts).toISOString() };
  }

  if (to === "select") {
    if (toConfig.type !== "select") return { ok: false };
    const s = asString(value);
    if (toConfig.options.some((o) => o.id === s)) return { ok: true, value: s };
    return { ok: false };
  }

  if (to === "multi_select") {
    if (toConfig.type !== "multi_select") return { ok: false };
    const ids = new Set(toConfig.options.map((o) => o.id));
    if (typeof value === "string") {
      return ids.has(value) ? { ok: true, value: [value] } : { ok: false };
    }
    if (Array.isArray(value)) {
      const filtered = (value as string[]).filter((v) => ids.has(v));
      if (filtered.length === (value as string[]).length) return { ok: true, value: filtered };
      return { ok: false };
    }
    return { ok: false };
  }

  // attachment / user / relation — not auto-coercible
  return { ok: false };
}
