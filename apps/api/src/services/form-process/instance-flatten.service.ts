/**
 * Cross-instance flattening service (PR-O Phase C).
 *
 * Turns a list of FormProcessInstance rows + their templates + master records
 * + per-stage submissions into a flat row-per-instance grid that powers:
 *   - the on-screen InstanceTable component (?format=table on the list endpoint)
 *   - the bulk CSV export (/export.csv)
 *
 * Column model (in this order, all stable across instances regardless of skips):
 *   1. Frozen leftmost columns (always first):
 *        Master record name | [Template — workspace-wide only] | Status
 *        | Current stage(s) | Triggered at | Time to complete
 *   2. Master columns:    one per BaseField on the master table (in `position`)
 *   3. Stage columns:     for each node in template order, one per form field
 *                         in that node's form (in form.fields order). Column
 *                         label is `[<stageNumber> <stageLabel>] <fieldLabel>`.
 *                         When the workspace-wide view spans multiple templates
 *                         the stage prefix becomes
 *                         `[<TemplateName> · Stage X StageLabel] FieldLabel`
 *                         to disambiguate same-shape stages across templates.
 *
 * Cell-flattening rules (see PR-O spec):
 *   - text/email/url/phone/number/textarea/date → raw stringified value
 *   - checkbox → boolean
 *   - single-select → resolved option label (fallback: raw value)
 *   - multi-select → comma-separated option labels
 *   - relation → referenced record's primary field; `<deleted: ID>` if missing
 *   - table_group → row count as integer
 *   - file → filename
 *   - approval → "Approved by X" / "Rejected by X"
 *   - empty/unset → "" (NOT "—" or "N/A")
 *
 * Skipped stages: every stage column still exists; cell values are blank,
 * with the FIRST column of that stage carrying "(skipped)" as its value.
 *
 * Revisions: only the highest-revision submission per node feeds the row.
 * If any instance in the result has > 1 revision on a given stage, a synthetic
 * `Revisions: Stage X` integer column is appended (skipped if no instance has
 * more than 1 revision on that stage).
 */

import type { PrismaClient } from "@prisma/client";
import { followsProject } from "../linked-entity.service.js";
import type { ServiceResult } from "../../lib/service-result.js";
import { csvCell, type FormProcessNodeDef, type NodeState, type CompletedNodeEntry, type TransitionLogEntry } from "@axon/shared-types";
import { formatDistanceStrict } from "date-fns";
import * as engineService from "./engine.service.js";
import { PERSON } from "../../lib/person-select.js";

// ─── Public types ───────────────────────────────────────────

export type FlattenedRow = {
  instanceId: string;
  cells: Record<string, unknown>;
};

export type FlattenedColumns = {
  frozen: Array<{ key: string; label: string; type: string }>;
  master: Array<{ key: string; label: string; type: string; fieldId: string }>;
  stages: Array<{
    stageRef: string;
    stageNumber: number;
    stageLabel: string;
    templateId?: string;
    templateName?: string;
    columns: Array<{ key: string; label: string; type: string; fieldKey: string }>;
  }>;
  /** Synthetic columns: `Revisions: Stage N` integers, only when > 1 revision occurred */
  revisions: Array<{ key: string; label: string; type: "number" }>;
};

export type FlattenedFilters = {
  templateId?: string;
  statuses?: string[];
  search?: string;
  assigneeId?: string;
  ids?: string[];
  /** Hard cap, defaults to 1000 (used by CSV export) */
  limit?: number;
};

// ─── Internal: simple form/field shape (mirrors form.fields JSON) ────

type FormField = {
  key: string;
  type: string;
  label: string;
  options?: unknown[];
  optionSourceId?: string;
  tableGroupConfig?: unknown;
};

type FormShape = { id: string; fields: FormField[] };

type TemplateShape = {
  id: string;
  name: string;
  masterTableId: string;
  nodes: FormProcessNodeDef[];
  /** Holds the rendered name of a run. */
  primaryFieldId: string | null;
};

type MasterField = {
  id: string;
  name: string;
  type: string;
  position: number;
  config: unknown;
};

// ─── Main entrypoint ────────────────────────────────────────

export async function flattenInstancesForTable(
  prisma: PrismaClient,
  workspaceId: string,
  viewerId: string,
  filters: FlattenedFilters = {},
): Promise<ServiceResult<{ columns: FlattenedColumns; rows: FlattenedRow[]; total: number; truncated: boolean }>> {
  const limit = Math.min(filters.limit ?? 1000, 1000);

  // Fetch the instances using the same path the list endpoint uses (so
  // search/status/assignee filters mean the same thing). We pull a wide
  // page to feed the table; the API caller decides whether to paginate.
  const listResult = await engineService.listInstances(prisma, workspaceId, viewerId, {
    templateId: filters.templateId,
    statuses: filters.statuses,
    search: filters.search,
    assigneeId: filters.assigneeId,
    limit,
  });
  if ("error" in listResult) return listResult;

  let items = listResult.data.items as Array<{
    id: string;
    templateId: string;
    templateName: string;
    status: string;
    activeNodeRefs: string[];
    triggeredAt: string;
    slaDeadline: string | null;
    completedAt: string | null;
    masterName: string;
    activeStageLabels: string[];
  }>;

  // Allow a hard `ids` filter (used by bulk CSV export with selected rows).
  if (filters.ids && filters.ids.length > 0) {
    const idSet = new Set(filters.ids);
    items = items.filter((i) => idSet.has(i.id));
  }

  const total = items.length;
  const truncated = items.length >= limit;

  // ─── Batch loads ──────────────────────────────────────────
  // Resolve every distinct templateId in the result so we can read its
  // node list + master-table id; then load the underlying forms and master
  // fields. Single round-trip per entity type — no per-row lookups.
  const distinctTemplateIds = Array.from(new Set(items.map((i) => i.templateId)));
  const templateRows = distinctTemplateIds.length
    ? await prisma.formProcessTemplate.findMany({
        where: { id: { in: distinctTemplateIds } },
        select: { id: true, name: true, masterTableId: true, nodes: true, masterTable: { select: { primaryFieldId: true } } },
      })
    : [];

  const templates: Record<string, TemplateShape> = {};
  for (const t of templateRows) {
    templates[t.id] = {
      id: t.id,
      name: t.name,
      masterTableId: t.masterTableId,
      nodes: (t.nodes as FormProcessNodeDef[]) ?? [],
      primaryFieldId: t.masterTable.primaryFieldId,
    };
  }

  // Forms referenced by any template's nodes (skipping the trigger node — its
  // values live on the master record so we don't render them as stage columns).
  // Scoped to the workspace (spec 078 R2): a template stored before the spec-id
  // tenancy fix may reference a foreign form — its fields must contribute no
  // columns and no values.
  const formIds = Array.from(new Set(
    Object.values(templates).flatMap((t) =>
      t.nodes.map((n) => n.formId).filter((id): id is string => Boolean(id)),
    ),
  ));
  const formRows = formIds.length
    ? await prisma.form.findMany({
        where: { id: { in: formIds }, workspaceId },
        select: { id: true, fields: true },
      })
    : [];
  const formsById: Record<string, FormShape> = {};
  for (const f of formRows) {
    formsById[f.id] = {
      id: f.id,
      fields: (f.fields as FormField[] | null) ?? [],
    };
  }

  // Master tables → fields map
  const masterTableIds = Array.from(new Set(
    Object.values(templates).map((t) => t.masterTableId).filter(Boolean),
  ));
  const masterFieldRows = masterTableIds.length
    ? await prisma.baseField.findMany({
        where: { tableId: { in: masterTableIds }, deletedAt: null, table: { workspaceId } },
        select: { id: true, tableId: true, name: true, type: true, position: true, config: true },
        orderBy: { position: "asc" },
      })
    : [];
  const masterFieldsByTable: Record<string, MasterField[]> = {};
  for (const f of masterFieldRows) {
    (masterFieldsByTable[f.tableId] ??= []).push({
      id: f.id,
      name: f.name,
      type: f.type,
      position: f.position,
      config: f.config,
    });
  }

  // Pull the full instance rows (we need nodeStates + completedNodes).
  const instanceIds = items.map((i) => i.id);
  const instanceRows = instanceIds.length
    ? await prisma.formProcessInstance.findMany({
        where: { id: { in: instanceIds } },
        select: {
          id: true, templateId: true, masterRecordId: true,
          nodeStates: true, completedNodes: true, transitionLog: true,
        },
      })
    : [];
  const instancesById: Record<string, {
    id: string;
    templateId: string;
    masterRecordId: string;
    nodeStates: NodeState[];
    completedNodes: CompletedNodeEntry[];
    transitionLog: TransitionLogEntry[];
  }> = {};
  for (const i of instanceRows) {
    instancesById[i.id] = {
      id: i.id,
      templateId: i.templateId,
      masterRecordId: i.masterRecordId,
      nodeStates: (i.nodeStates as unknown as NodeState[]) ?? [],
      completedNodes: (i.completedNodes as unknown as CompletedNodeEntry[]) ?? [],
      transitionLog: (i.transitionLog as unknown as TransitionLogEntry[]) ?? [],
    };
  }

  // Master records (one batch). Their `values` blob is keyed by BaseField.id.
  const masterRecordIds = items.map((i) => instancesById[i.id]?.masterRecordId).filter((id): id is string => Boolean(id));
  const masterRecordRows = masterRecordIds.length
    ? await prisma.baseRecord.findMany({
        where: { id: { in: masterRecordIds }, table: { workspaceId } },
        select: { id: true, values: true, sourceEntityName: true, tableId: true },
      })
    : [];
  const masterRecordsById: Record<string, { values: Record<string, unknown>; sourceEntityName: string | null; tableId: string }> = {};
  for (const r of masterRecordRows) {
    masterRecordsById[r.id] = {
      values: (r.values as Record<string, unknown> | null) ?? {},
      sourceEntityName: r.sourceEntityName ?? null,
      tableId: r.tableId,
    };
  }

  // Submissions referenced by any node's highest revision in any instance.
  // We only render the latest revision per (instance, node), so we collect
  // those submissionIds first and load them in a single query.
  const submissionIdSet = new Set<string>();
  for (const inst of instanceRows) {
    const ns = (inst.nodeStates as unknown as NodeState[]) ?? [];
    for (const s of ns) {
      const subs = s.submissions ?? [];
      if (subs.length === 0) continue;
      const latest = subs.reduce((a, b) => (b.revisionNumber > a.revisionNumber ? b : a));
      if (latest.submissionId && latest.submissionId !== "trigger") {
        submissionIdSet.add(latest.submissionId);
      }
    }
  }
  // Scoped to the workspace (spec 078 R2): a submission stored before the
  // submit-time tenancy check may reference another workspace's submission —
  // it contributes no values.
  const submissionRows = submissionIdSet.size
    ? await prisma.formSubmission.findMany({
        where: { id: { in: Array.from(submissionIdSet) }, form: { workspaceId } },
        select: { id: true, values: true, status: true, submitter: { select: PERSON } },
      })
    : [];
  const submissionsById: Record<string, { values: Record<string, unknown>; status: string; submitterName: string }> = {};
  for (const r of submissionRows) {
    submissionsById[r.id] = {
      values: (r.values as Record<string, unknown> | null) ?? {},
      status: r.status,
      submitterName: r.submitter?.name ?? "Unknown",
    };
  }

  // Relation resolver: any value that *looks like* a CUID-ish ID gets a single
  // batched lookup against BaseRecord. We collect candidates from every cell
  // we'll render, then query once.
  const relationCandidateIds = new Set<string>();
  const collectIds = (v: unknown) => {
    if (typeof v === "string" && looksLikeId(v)) {
      relationCandidateIds.add(v);
    } else if (Array.isArray(v)) {
      for (const item of v) collectIds(item);
    }
  };

  for (const item of items) {
    const inst = instancesById[item.id];
    if (!inst) continue;
    const tpl = templates[inst.templateId];
    if (!tpl) continue;

    // Relation candidates from master values
    const master = masterRecordsById[inst.masterRecordId];
    if (master) {
      for (const f of masterFieldsByTable[tpl.masterTableId] ?? []) {
        if (f.type === "relation" || f.type === "link" || f.type === "lookup") {
          collectIds(master.values[f.id]);
        }
      }
    }

    // Relation candidates from each stage's submission values
    for (const node of tpl.nodes) {
      if (node.ref === (tpl.nodes[0]?.ref) && (tpl.nodes[0]?.formId ?? "") === node.formId) {
        // Trigger (first node): its values are on the master record, skip
      }
      const state = inst.nodeStates.find((s) => s.ref === node.ref);
      const sub = state ? latestSubmissionId(state) : null;
      if (!sub || sub === "trigger") continue;
      const subRow = submissionsById[sub];
      if (!subRow) continue;
      const form = formsById[node.formId];
      if (!form) continue;
      for (const ff of form.fields) {
        if (ff.type === "relation" || ff.type === "link" || ff.type === "lookup") {
          collectIds(subRow.values[ff.key]);
        }
      }
    }
  }

  // Loaded with the owning table's workspace so ids that resolve OUTSIDE this
  // workspace can be told apart from genuinely-deleted ones: a foreign record
  // renders as EMPTY (spec 078 R2 — stored foreign ids must not leak, not even
  // their id inside a `<deleted: id>` marker), a missing one keeps today's
  // `<deleted: id>` rendering.
  const relationRows = relationCandidateIds.size
    ? await prisma.baseRecord.findMany({
        where: { id: { in: Array.from(relationCandidateIds) }, deletedAt: null },
        select: { id: true, values: true, sourceType: true, sourceEntityName: true, tableId: true, table: { select: { workspaceId: true } } },
      })
    : [];
  const relationLabelsById: Record<string, string> = {};
  const foreignRecordIds = new Set<string>();
  // Resolve each referenced record's primary field. We need its table's
  // primaryFieldId, batched.
  const relationTableIds = Array.from(new Set(relationRows.map((r) => r.tableId)));
  const relationTables = relationTableIds.length
    ? await prisma.baseTable.findMany({
        where: { id: { in: relationTableIds }, workspaceId },
        select: { id: true, primaryFieldId: true },
      })
    : [];
  const primaryFieldByTable = new Map(relationTables.map((t) => [t.id, t.primaryFieldId]));
  for (const r of relationRows) {
    if (r.table.workspaceId !== workspaceId) {
      foreignRecordIds.add(r.id);
      continue;
    }
    const pid = primaryFieldByTable.get(r.tableId);
    const values = (r.values as Record<string, unknown> | null) ?? {};
    const primary = pid && values[pid] ? String(values[pid]) : null;
    // The name of the project or page a form was opened from is no label (spec 086).
    const source = followsProject(r.sourceType ?? "") ? null : r.sourceEntityName;
    relationLabelsById[r.id] = primary ?? source ?? `<deleted: ${r.id}>`;
  }
  const isForeignRecord = (id: string): boolean => foreignRecordIds.has(id);

  // ─── Column descriptors ──────────────────────────────────
  // Frozen columns are always present.
  const isWorkspaceWide = !filters.templateId;
  const frozen: FlattenedColumns["frozen"] = [
    { key: "_master_name", label: "Master record name", type: "text" },
    ...(isWorkspaceWide
      ? [{ key: "_template_name", label: "Template", type: "text" } as const]
      : []),
    { key: "_status", label: "Status", type: "text" },
    { key: "_current_stages", label: "Current stage(s)", type: "text" },
    { key: "_triggered_at", label: "Triggered at", type: "date" },
    { key: "_time_to_complete", label: "Time to complete", type: "text" },
  ];

  // Master columns. When the result spans multiple templates with different
  // master tables, every template's columns appear (union); when it's a single
  // template the schema is just that template's master.
  const masterColumns: FlattenedColumns["master"] = [];
  const seenMasterKey = new Set<string>();
  for (const tplId of distinctTemplateIds) {
    const tpl = templates[tplId];
    if (!tpl) continue;
    const fields = masterFieldsByTable[tpl.masterTableId] ?? [];
    for (const f of fields) {
      // Use the BaseField id as the key so values look up cleanly. When two
      // master tables happen to share a field id (impossible in practice — id
      // is a CUID), guard with Set.
      if (seenMasterKey.has(f.id)) continue;
      seenMasterKey.add(f.id);
      masterColumns.push({
        key: `master.${f.id}`,
        label: f.name,
        type: f.type,
        fieldId: f.id,
      });
    }
  }

  // Stage columns. For each template, walk nodes in order; for each node skip
  // the trigger node (its values are on the master record). Then push each
  // form field as a column.
  const stages: FlattenedColumns["stages"] = [];
  for (const tplId of distinctTemplateIds) {
    const tpl = templates[tplId];
    if (!tpl) continue;
    const triggerRef = tpl.nodes[0]?.ref; // first node = trigger by convention
    tpl.nodes.forEach((node, idx) => {
      const stageNumber = idx + 1;
      if (node.ref === triggerRef) return; // trigger values flow into master
      const form = formsById[node.formId];
      const fields = form?.fields ?? [];
      const stagePrefix = isWorkspaceWide
        ? `[${tpl.name} · Stage ${stageNumber} ${node.label}]`
        : `[Stage ${stageNumber} ${node.label}]`;
      const stageKeyPrefix = `stage.${tpl.id}.${node.ref}`;
      const cols: Array<{ key: string; label: string; type: string; fieldKey: string }> = [];
      for (const ff of fields) {
        cols.push({
          key: `${stageKeyPrefix}.${ff.key}`,
          label: `${stagePrefix} ${ff.label}`,
          type: ff.type,
          fieldKey: ff.key,
        });
      }
      stages.push({
        stageRef: node.ref,
        stageNumber,
        stageLabel: node.label,
        templateId: tpl.id,
        templateName: tpl.name,
        columns: cols,
      });
    });
  }

  // ─── Build rows ──────────────────────────────────────────
  // For each instance, walk the column descriptors and fill in cell values.
  const rows: FlattenedRow[] = [];

  // Track per-stage max revision across the result so we know which
  // `Revisions: Stage N` columns to emit.
  const maxRevisionByStageKey = new Map<string, number>();

  for (const item of items) {
    const inst = instancesById[item.id];
    if (!inst) continue;
    const tpl = templates[inst.templateId];
    if (!tpl) continue;
    const master = masterRecordsById[inst.masterRecordId];

    const cells: Record<string, unknown> = {};

    // Frozen
    cells["_master_name"] = item.masterName;
    if (isWorkspaceWide) cells["_template_name"] = item.templateName;
    cells["_status"] = item.status;
    cells["_current_stages"] = formatCurrentStages(item.status, item.activeStageLabels);
    cells["_triggered_at"] = item.triggeredAt;
    cells["_time_to_complete"] = item.completedAt ? humanDuration(item.triggeredAt, item.completedAt) : "";

    // Master columns
    // `listInstances` gives another name than the stored one when that contains a closed project.
    const nameIsClosed = item.masterName !== (master?.sourceEntityName ?? "Untitled");
    for (const col of masterColumns) {
      const masterField = (masterFieldsByTable[tpl.masterTableId] ?? []).find((f) => f.id === col.fieldId);
      if (!masterField) {
        cells[col.key] = "";
        continue;
      }
      const raw = nameIsClosed && col.fieldId === tpl.primaryFieldId ? tpl.name : master?.values[col.fieldId];
      cells[col.key] = flattenCell(raw, masterField.type, masterField.config, relationLabelsById, isForeignRecord);
    }

    // Stage columns
    const triggerRef = tpl.nodes[0]?.ref;
    for (const stage of stages) {
      // Only this template's stages apply to this row.
      const isOurTemplateStage = stage.templateId === tpl.id;
      const stageNode = isOurTemplateStage ? tpl.nodes.find((n) => n.ref === stage.stageRef) : undefined;
      const state = stageNode ? inst.nodeStates.find((s) => s.ref === stageNode.ref) : undefined;
      const wasSkipped = state?.status === "skipped";
      const subId = state ? latestSubmissionId(state) : null;
      const sub = subId && subId !== "trigger" ? submissionsById[subId] : undefined;
      const form = stageNode ? formsById[stageNode.formId] : undefined;

      // Track revision count for the synthetic column emission decision.
      if (isOurTemplateStage && state && state.currentRevision > 1) {
        const stageKey = `_revisions.${tpl.id}.${stage.stageRef}`;
        maxRevisionByStageKey.set(stageKey, Math.max(maxRevisionByStageKey.get(stageKey) ?? 0, state.currentRevision));
      }

      stage.columns.forEach((col, colIdx) => {
        // Stages that don't belong to this row's template: blank.
        if (!isOurTemplateStage) {
          cells[col.key] = "";
          return;
        }
        if (wasSkipped) {
          // First column of skipped stage carries the "(skipped)" marker.
          cells[col.key] = colIdx === 0 ? "(skipped)" : "";
          return;
        }
        if (!sub || !form) {
          cells[col.key] = "";
          return;
        }
        const ff = form.fields.find((f) => f.key === col.fieldKey);
        if (!ff) {
          cells[col.key] = "";
          return;
        }
        const raw = sub.values[col.fieldKey];
        cells[col.key] = flattenCell(raw, ff.type, ff, relationLabelsById, isForeignRecord);
      });
    }

    rows.push({ instanceId: item.id, cells });
  }

  // Synthetic revisions columns, only for stages with > 1 revision in any row.
  const revisions: FlattenedColumns["revisions"] = [];
  for (const stage of stages) {
    const stageKey = `_revisions.${stage.templateId ?? ""}.${stage.stageRef}`;
    if ((maxRevisionByStageKey.get(stageKey) ?? 0) <= 1) continue;
    revisions.push({
      key: stageKey,
      label: `Revisions: Stage ${stage.stageNumber}${stage.templateName && isWorkspaceWide ? ` (${stage.templateName})` : ""}`,
      type: "number",
    });
  }
  // Fill in revision counts on each row (default 1 for any completed stage,
  // 0 for stages that never ran).
  for (const row of rows) {
    const inst = instancesById[row.instanceId];
    if (!inst) continue;
    for (const rev of revisions) {
      // Recover stageRef from the column key
      const parts = rev.key.split(".");
      const stageRef = parts.slice(2).join(".");
      const state = inst.nodeStates.find((s) => s.ref === stageRef);
      row.cells[rev.key] = state?.currentRevision ?? 0;
    }
  }

  // Post-hoc collapse of the `<TemplateName> · ` prefix on stage column labels
  // when the actual rows in the result span exactly one template. This has to
  // be done after the row loop because the column descriptors are computed
  // up-front during the schema-discovery phase (when we only know which
  // *templates* might appear, not how many distinct ones the rows actually
  // span). The column key (the stable identifier) is intentionally untouched —
  // only the human-facing label is rewritten. The revisions column label is
  // similarly de-disambiguated so it doesn't redundantly carry the template
  // name when there's only one.
  const distinctRowTemplateIds = new Set(rows.map((r) => instancesById[r.instanceId]?.templateId).filter(Boolean));
  if (distinctRowTemplateIds.size === 1) {
    for (const stage of stages) {
      for (const col of stage.columns) {
        const sepIdx = col.label.indexOf(" · ");
        if (sepIdx > 0 && col.label.startsWith("[")) {
          // Strip "<TemplateName> · " from inside the leading bracket.
          col.label = `[${col.label.slice(sepIdx + 3)}`;
        }
      }
    }
    for (const rev of revisions) {
      // Drop the trailing " (<TemplateName>)" qualifier on the revisions label.
      const parenIdx = rev.label.lastIndexOf(" (");
      if (parenIdx > 0 && rev.label.endsWith(")")) {
        rev.label = rev.label.slice(0, parenIdx);
      }
    }
  }

  return {
    data: {
      columns: { frozen, master: masterColumns, stages, revisions },
      rows,
      total,
      truncated,
    },
  };
}

// ─── Cell flattening helpers ────────────────────────────────

/**
 * Flatten one raw value to its on-grid representation per the spec.
 * `fieldDef` is the source field definition — either a FormField (form schema)
 * or a MasterField (BaseField). Both expose `type`; the helpers accept either.
 */
function flattenCell(
  raw: unknown,
  fieldType: string,
  fieldDef: unknown,
  relationLabelsById: Record<string, string>,
  isForeignRecord?: (id: string) => boolean,
): unknown {
  // Empty/unset → "" per spec (NOT "—" or "N/A")
  if (raw === null || raw === undefined || raw === "") return "";

  switch (fieldType) {
    case "checkbox":
    case "boolean":
      return Boolean(raw);

    case "number":
      // Pass through as-is so Excel can format. String values stay as strings.
      return typeof raw === "number" ? raw : String(raw);

    case "date":
    case "datetime":
      return typeof raw === "string" ? raw : String(raw);

    case "select":
    case "single-select":
    case "single_select": {
      return resolveOptionLabel(raw, fieldDef);
    }

    case "multi-select":
    case "multi_select": {
      const arr = Array.isArray(raw) ? raw : [raw];
      return arr.map((v) => resolveOptionLabel(v, fieldDef)).join(", ");
    }

    case "relation":
    case "link":
    case "lookup": {
      const resolveOne = (v: unknown): string => {
        if (typeof v !== "string" || !v) return "";
        if (relationLabelsById[v]) return relationLabelsById[v];
        // A record of ANOTHER workspace renders as empty — never as a marker
        // that would echo the foreign id (spec 078 R2).
        if (isForeignRecord && isForeignRecord(v)) return "";
        // If it looks like an ID but we couldn't resolve it, mark as deleted.
        if (looksLikeId(v)) return `<deleted: ${v}>`;
        // Otherwise render as the raw value (free text).
        return v;
      };
      if (Array.isArray(raw)) return raw.map(resolveOne).filter(Boolean).join(", ");
      return resolveOne(raw);
    }

    case "table_group": {
      // Show row count as integer. Submission shape is typically an array of
      // { __id, ...rowValues } objects.
      if (Array.isArray(raw)) return raw.length;
      if (raw && typeof raw === "object" && Array.isArray((raw as { rows?: unknown[] }).rows)) {
        return (raw as { rows: unknown[] }).rows.length;
      }
      return 0;
    }

    case "file":
    case "attachment": {
      const describe = (v: unknown): string => {
        if (typeof v === "string") return v;
        if (v && typeof v === "object") {
          const f = v as { filename?: string; name?: string; url?: string };
          return f.filename ?? f.name ?? f.url ?? "file";
        }
        return String(v);
      };
      if (Array.isArray(raw)) return raw.map(describe).join(", ");
      return describe(raw);
    }

    case "approval": {
      // Mirror InstanceDocument's renderApprovalSummary, but condensed.
      if (!raw || typeof raw !== "object") return String(raw);
      const v = raw as { action?: string; approverName?: string };
      const verb =
        v.action === "approve" ? "Approved"
          : v.action === "reject" ? "Rejected"
            : "Decision";
      return `${verb} by ${v.approverName ?? "approver"}`;
    }

    case "rich_text":
    case "richtext": {
      // Strip down rich text to a plain-text approximation. Avoid blowing up
      // CSV cells with huge HTML/JSON dumps.
      if (typeof raw === "string") return raw;
      try {
        const flat = JSON.stringify(raw);
        return flat.length > 240 ? `${flat.slice(0, 237)}…` : flat;
      } catch {
        return "";
      }
    }

    case "text":
    case "textarea":
    case "email":
    case "url":
    case "phone":
    case "string":
    default:
      return typeof raw === "string" ? raw : String(raw);
  }
}

function resolveOptionLabel(value: unknown, fieldDef: unknown): string {
  if (value === null || value === undefined || value === "") return "";
  // Two shapes: form fields (`options: string[] | { value, label }[]`) and
  // base fields (`config.options`). Both checked here.
  const cfg = fieldDef as
    | { options?: unknown[]; config?: { options?: unknown[] } }
    | undefined;
  const opts = cfg?.options ?? cfg?.config?.options;
  if (Array.isArray(opts)) {
    const found = opts.find((o) => {
      if (typeof o === "string") return o === value;
      if (o && typeof o === "object" && "value" in o) {
        return (o as { value: unknown }).value === value;
      }
      return false;
    });
    if (found) {
      if (typeof found === "string") return found;
      const label = (found as { label?: unknown }).label;
      return typeof label === "string" ? label : String(value);
    }
  }
  // Fallback: raw value (per spec, when option source unavailable).
  return String(value);
}

function latestSubmissionId(state: NodeState): string | null {
  if (!state.submissions || state.submissions.length === 0) return null;
  const latest = state.submissions.reduce((a, b) => (b.revisionNumber > a.revisionNumber ? b : a));
  return latest.submissionId ?? null;
}

/** True for CUID/UUID-like opaque identifiers — the shape the engine emits. */
function looksLikeId(v: string): boolean {
  // CUIDs are c-prefixed ~25 chars; CUID2 is ~24 chars; UUIDs are 36 with hyphens.
  // Be permissive — false positives just mean an extra round-trip to BaseRecord.
  if (v.length >= 18 && v.length <= 40 && /^[a-z0-9-]+$/i.test(v)) return true;
  return false;
}

function formatCurrentStages(status: string, activeStageLabels: string[]): string {
  switch (status) {
    case "COMPLETED": return "Completed";
    case "CANCELLED": return "Cancelled";
    case "BLOCKED_UNRESOLVED_OWNER":
    case "BLOCKED_NO_TRANSITION":
      return "Blocked";
    default:
      return activeStageLabels.join(", ");
  }
}

function humanDuration(startIso: string, endIso: string): string {
  try {
    return formatDistanceStrict(new Date(endIso), new Date(startIso));
  } catch {
    return "";
  }
}

// ─── CSV serialization ──────────────────────────────────────

/**
 * Render the flattened result as a 2-header-row CSV:
 *   Row 1: stable column keys (so re-import / programmatic consumption is
 *          possible without label collisions).
 *   Row 2: human-readable labels.
 *   Row 3+: one row per instance.
 *
 * Cells go through `csvCell`, which keeps a spreadsheet from running them.
 */
export function flattenedToCsv(result: { columns: FlattenedColumns; rows: FlattenedRow[] }): string {
  const allColumns: Array<{ key: string; label: string }> = [
    ...result.columns.frozen.map((c) => ({ key: c.key, label: c.label })),
    ...result.columns.master.map((c) => ({ key: c.key, label: c.label })),
    ...result.columns.stages.flatMap((s) => s.columns.map((c) => ({ key: c.key, label: c.label }))),
    ...result.columns.revisions.map((c) => ({ key: c.key, label: c.label })),
  ];

  const headerKeys = allColumns.map((c) => csvCell(c.key)).join(",");
  const headerLabels = allColumns.map((c) => csvCell(c.label)).join(",");

  const lines: string[] = [headerKeys, headerLabels];
  for (const row of result.rows) {
    const cells = allColumns.map((c) => csvCell(row.cells[c.key] ?? ""));
    lines.push(cells.join(","));
  }
  return lines.join("\n");
}
