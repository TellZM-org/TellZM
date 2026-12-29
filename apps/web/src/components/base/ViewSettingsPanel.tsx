"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { useState, useMemo, type RefObject } from "react";
import { DialogContent } from "../ui/DialogContent";
import { X, Plus, Trash2, Eye, EyeOff, Save, RotateCcw, WrapText, ArrowUp, ArrowDown, ArrowUpDown } from "lucide-react";
import {
  normalizeFilterTree,
  type BaseField,
  type BaseView,
  type BaseViewConfig,
  type FilterLeaf,
  type FilterOp,
  type FilterValue,
  type SortDirection,
  type SpaceContentTypeDTO,
  publicFormFieldOmissionMessage,
  publicFormFieldOmissionReason,
} from "@axon/shared-types";
import type { FormPublishing } from "../../hooks/usePublishedForms";
import { Refused } from "../access/ViewOnly";
import { visibleFieldIdsFor } from "../spaces/contentTypeOverrides";
import { FilterValueInput, hasFilterValue } from "./FilterValueInput";

type Props = {
  view: BaseView;
  fields: BaseField[];
  workspaceId?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  restoreFocusFallbackRef?: RefObject<HTMLElement | null>;
  onSave: (patch: { config: BaseViewConfig }) => Promise<unknown> | void;
  /** Opens and closes the public address of a form (`useFormPublishing`). */
  publishing: FormPublishing;
  /**
   * 062 FR-008 — the space's content types, when this view belongs to a space.
   *
   * Optional because the panel is also used for plain data tables, which have
   * no content types at all. Absent means the picker is not offered, which is
   * correct there rather than merely convenient.
   */
  contentTypes?: SpaceContentTypeDTO[];
};

// Map of allowed FilterOps per field type. Keeps the picker compact and the
// op vocabulary aligned with what `evalLeaf` can actually evaluate.
const OPS_BY_TYPE: Record<string, FilterOp[]> = {
  text:        ["contains", "equals", "starts_with", "is_empty"],
  long_text:   ["contains", "equals", "is_empty"],
  rich_text:   ["contains", "is_empty"],
  url:         ["contains", "equals", "is_empty"],
  email:       ["contains", "equals", "is_empty"],
  number:      ["eq", "neq", "lt", "lte", "gt", "gte", "is_empty"],
  date:        ["on", "before", "after", "is_empty"],
  datetime:    ["on", "before", "after", "is_empty"],
  checkbox:    ["is_true", "is_false"],
  select:      ["is", "is_not", "is_any_of", "is_empty"],
  multi_select:["contains_any", "contains_all", "is_empty"],
  user:        ["is", "is_not", "is_empty"],
  relation:    ["is_empty"],
  attachment:  ["is_empty"],
  checklist:   ["is_empty"],
};

const OP_LABEL: Record<FilterOp, string> = {
  equals: "equals",
  contains: "contains",
  starts_with: "starts with",
  is_empty: "is empty",
  eq: "=",
  neq: "≠",
  lt: "<",
  lte: "≤",
  gt: ">",
  gte: "≥",
  on: "on",
  before: "before",
  after: "after",
  in_range: "in range",
  is: "is",
  is_not: "is not",
  is_any_of: "is any of",
  is_none_of: "is none of",
  contains_any: "contains any",
  contains_all: "contains all",
  is_true: "is true",
  is_false: "is false",
};

function defaultOpForField(f: BaseField): FilterOp {
  return OPS_BY_TYPE[f.type]?.[0] ?? "equals";
}

function takesValue(op: FilterOp): boolean {
  return op !== "is_empty" && op !== "is_true" && op !== "is_false";
}

const CREATION_SORT_FIELD = "__createdAt";

/**
 * The settings of a view, as a dialog. Its form is made afresh at each opening from the view as it
 * is then, so a cancelled change does not come back and a saved one is shown as saved.
 */
export function ViewSettingsPanel(props: Props) {
  return (
    <Dialog.Root open={props.open} onOpenChange={props.onOpenChange}>
      {props.open && <ViewSettingsBody {...props} />}
    </Dialog.Root>
  );
}

function ViewSettingsBody({
  view,
  fields,
  workspaceId,
  onOpenChange,
  restoreFocusFallbackRef,
  onSave,
  publishing,
  contentTypes,
}: Props) {
  const close = () => onOpenChange(false);
  // Start visibleFieldIds as the *current* visible set. Empty array means
  // "show every field", which we expand here so the user sees a real list of
  // checkboxes — saving an empty array still has the same effect server-side.
  const initialVisible =
    view.config.visibleFieldIds && view.config.visibleFieldIds.length > 0
      ? view.config.visibleFieldIds
      : fields.map((f) => f.id);

  const [visibleIds, setVisibleIds] = useState<string[]>(initialVisible);
  const [filterRows, setFilterRows] = useState<FilterLeaf[]>(view.config.filter?.children ?? []);
  const [sortRows, setSortRows] = useState<Array<{ fieldId: string; direction: SortDirection }>>(() => {
    const stored = view.config.sort ?? [];
    if (stored.length === 0) return [];
    return stored.map((row) => ({
      fieldId: row.fieldId,
      direction: row.direction,
    }));
  });
  const [groupByFieldId, setGroupByFieldId] = useState<string>(view.config.groupBy?.fieldId ?? "");
  const [groupByDateBucket, setGroupByDateBucket] = useState<"day" | "week" | "month">(
    view.type === "table" && view.config.typeConfig.type === "table"
      ? view.config.typeConfig.groupByDateBucket ?? "month"
      : "month",
  );
  const [rowColorFieldId, setRowColorFieldId] = useState<string>(
    view.type === "table" && view.config.typeConfig.type === "table"
      ? view.config.typeConfig.rowColor?.fieldId ?? ""
      : "",
  );
  // 058 US 11 — calendar-only options
  const [calendarEndDateFieldId, setCalendarEndDateFieldId] = useState<string>(
    view.type === "calendar" && view.config.typeConfig.type === "calendar"
      ? view.config.typeConfig.endDateFieldId ?? ""
      : "",
  );
  const [calendarColorFieldId, setCalendarColorFieldId] = useState<string>(
    view.type === "calendar" && view.config.typeConfig.type === "calendar"
      ? view.config.typeConfig.colorFieldId ?? ""
      : "",
  );
  // 058 US 10 T056 — Form-view config state
  const formCfgInitial =
    view.type === "form" && view.config.typeConfig.type === "form"
      ? view.config.typeConfig
      : null;
  const [formTitle, setFormTitle] = useState<string>(formCfgInitial?.title ?? "");
  const [formDescription, setFormDescription] = useState<string>(formCfgInitial?.description ?? "");
  const [formSubmitLabel, setFormSubmitLabel] = useState<string>(formCfgInitial?.submitLabel ?? "");
  const [formSuccessMessage, setFormSuccessMessage] = useState<string>(
    formCfgInitial?.successMessage ?? "",
  );
  const [formRequiresAuth, setFormRequiresAuth] = useState<boolean>(
    formCfgInitial?.requiresAuth ?? true,
  );
  const [formVisibleFieldIds, setFormVisibleFieldIds] = useState<string[]>(
    formCfgInitial?.visibleFieldIds ?? [],
  );
  // 062 FR-008 — which kind of entry this form files.
  const [formContentTypeId, setFormContentTypeId] = useState<string>(
    formCfgInitial?.contentTypeId ?? "",
  );

  // 062 FR-008 — fields the chosen content type can actually carry.
  //
  // Delegates to the SHARED rule rather than filtering on ct.fieldIds directly.
  // The API validates the saved form against the same module, and the two must
  // agree: filtering locally is what previously let a form offer a field the
  // API then rejected with FIELD_NOT_IN_CONTENT_TYPE. Null means "no content
  // type chosen — every field is offerable".
  const contentTypeFieldIds = useMemo(() => {
    if (!formContentTypeId) return null;
    const ct = (contentTypes ?? []).find((c) => c.id === formContentTypeId);
    return ct ? visibleFieldIdsFor(ct, fields) : null;
  }, [formContentTypeId, contentTypes, fields]);

  // 062 — identifier + repeat policy (FR-017, FR-018, FR-020)
  const [formIdentifierFieldId, setFormIdentifierFieldId] = useState<string>(
    formCfgInitial?.identifierFieldId ?? "",
  );

  const publicFormVisitorOmissions = useMemo(() => {
    if (view.type !== "form" || formRequiresAuth) return [];
    const exposedIds = visibleIds.length > 0 ? visibleIds : formVisibleFieldIds;
    const requiredIds = new Set(formIdentifierFieldId ? [formIdentifierFieldId] : []);
    const rows: Array<{ name: string; reason: string; required: boolean }> = [];
    for (const id of exposedIds) {
      const f = fields.find((x) => x.id === id);
      if (!f) continue;
      const code = publicFormFieldOmissionReason({ type: f.type, config: f.config, hidden: false });
      if (!code) continue;
      rows.push({
        name: f.name,
        reason: publicFormFieldOmissionMessage(code),
        required: requiredIds.has(f.id),
      });
    }
    return rows;
  }, [
    view.type,
    formRequiresAuth,
    visibleIds,
    formVisibleFieldIds,
    fields,
    formIdentifierFieldId,
  ]);
  const [formRepeatPolicy, setFormRepeatPolicy] = useState<"allow" | "reject" | "update">(
    formCfgInitial?.repeatPolicy ?? "allow",
  );
  const isPublic = formCfgInitial?.requiresAuth === false;
  // Spec 088: a form becomes public through its own route, never through the ordinary save.
  const goesPublic = view.type === "form" && !isPublic && !formRequiresAuth;
  /** A public form is changed only by somebody who may write into the space; everybody may close it. */
  const refusedPublic = isPublic && !formRequiresAuth ? publishing.refusal : undefined;
  // 058 US 10 T058 — track if relation fields changed since the last save (the
  // existing token gives access to the new relation tables, so admin should
  // rotate to keep historical exposure consistent).
  const initialRelationFieldIds = (formCfgInitial?.visibleFieldIds ?? [])
    .map((id) => fields.find((f) => f.id === id))
    .filter((f) => f?.type === "relation")
    .map((f) => f!.id);
  const currentRelationFieldIds = formVisibleFieldIds
    .map((id) => fields.find((f) => f.id === id))
    .filter((f) => f?.type === "relation")
    .map((f) => f!.id);
  const relationFieldsChanged =
    initialRelationFieldIds.length !== currentRelationFieldIds.length ||
    !initialRelationFieldIds.every((id) => currentRelationFieldIds.includes(id));
  // Pivot-view config state. Defaults match a sensible "count by row dim" pivot.
  // Reads both the new array shape (rowFieldIds/columnFieldIds) and the
  // pre-multi-dim singular shape so older pivots stay editable.
  const pivotCfgInitial =
    view.type === "pivot" && view.config.typeConfig.type === "pivot"
      ? view.config.typeConfig as unknown as Record<string, unknown>
      : null;
  const initialPivotRows: string[] = Array.isArray(pivotCfgInitial?.["rowFieldIds"])
    ? (pivotCfgInitial!["rowFieldIds"] as string[])
    : typeof pivotCfgInitial?.["rowFieldId"] === "string" && pivotCfgInitial["rowFieldId"]
      ? [pivotCfgInitial["rowFieldId"] as string]
      : [];
  const initialPivotCols: string[] = Array.isArray(pivotCfgInitial?.["columnFieldIds"])
    ? (pivotCfgInitial!["columnFieldIds"] as string[])
    : typeof pivotCfgInitial?.["columnFieldId"] === "string" && pivotCfgInitial["columnFieldId"]
      ? [pivotCfgInitial["columnFieldId"] as string]
      : [];
  const [pivotRowFieldIds, setPivotRowFieldIds] = useState<string[]>(initialPivotRows);
  const [pivotColumnFieldIds, setPivotColumnFieldIds] = useState<string[]>(initialPivotCols);
  const [pivotValueFieldId, setPivotValueFieldId] = useState<string>(
    typeof pivotCfgInitial?.["valueFieldId"] === "string" ? (pivotCfgInitial["valueFieldId"] as string) : "",
  );
  const [pivotAggregator, setPivotAggregator] = useState<
    "count" | "sum" | "avg" | "min" | "max"
  >(
    pivotCfgInitial?.["aggregator"] === "sum" || pivotCfgInitial?.["aggregator"] === "avg" ||
    pivotCfgInitial?.["aggregator"] === "min" || pivotCfgInitial?.["aggregator"] === "max"
      ? (pivotCfgInitial["aggregator"] as "sum" | "avg" | "min" | "max")
      : "count",
  );
  const [pivotDateBucket, setPivotDateBucket] = useState<"day" | "week" | "month">(
    pivotCfgInitial?.["dateBucket"] === "day" || pivotCfgInitial?.["dateBucket"] === "week"
      ? (pivotCfgInitial["dateBucket"] as "day" | "week")
      : "month",
  );
  const [pivotShowRowTotals, setPivotShowRowTotals] = useState<boolean>(
    pivotCfgInitial?.["showRowTotals"] !== false,
  );
  const [pivotShowColumnTotals, setPivotShowColumnTotals] = useState<boolean>(
    pivotCfgInitial?.["showColumnTotals"] !== false,
  );

  const [wrapCells, setWrapCells] = useState<boolean>(
    view.type === "table" && view.config.typeConfig.type === "table"
      ? view.config.typeConfig.wrapCells === true
      : false,
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fieldById = useMemo(() => new Map(fields.map((f) => [f.id, f])), [fields]);

  const toggleVisible = (id: string) => {
    setVisibleIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const moveVisible = (id: string, dir: -1 | 1) => {
    setVisibleIds((prev) => {
      const idx = prev.indexOf(id);
      const target = idx + dir;
      if (idx < 0 || target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      [next[idx], next[target]] = [next[target]!, next[idx]!];
      return next;
    });
  };

  const addFilter = () => {
    const f = fields[0];
    if (!f) return;
    setFilterRows((prev) => [
      ...prev,
      { fieldId: f.id, op: defaultOpForField(f), value: "" },
    ]);
  };

  const addSort = () => {
    setSortRows((prev) => [...prev, { fieldId: "", direction: "asc" }]);
  };

  const moveSort = (idx: number, dir: -1 | 1) => {
    setSortRows((prev) => {
      const target = idx + dir;
      if (target < 0 || target >= prev.length) return prev;
      const next = [...prev];
      [next[idx], next[target]] = [next[target]!, next[idx]!];
      return next;
    });
  };

  const updateFilter = (idx: number, patch: Partial<FilterLeaf>) => {
    setFilterRows((prev) =>
      prev.map((r, i) => (i === idx ? { ...r, ...patch } : r)),
    );
  };

  const removeFilter = (idx: number) => {
    setFilterRows((prev) => prev.filter((_, i) => i !== idx));
  };

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const newTypeConfig =
        view.type === "table" && view.config.typeConfig.type === "table"
          ? {
              ...view.config.typeConfig,
              wrapCells,
              groupByDateBucket,
              ...(rowColorFieldId ? { rowColor: { fieldId: rowColorFieldId } } : { rowColor: undefined }),
            }
          : view.type === "calendar" && view.config.typeConfig.type === "calendar"
          ? {
              ...view.config.typeConfig,
              ...(calendarEndDateFieldId ? { endDateFieldId: calendarEndDateFieldId } : { endDateFieldId: undefined }),
              ...(calendarColorFieldId ? { colorFieldId: calendarColorFieldId } : { colorFieldId: undefined }),
            }
          : view.type === "form" && view.config.typeConfig.type === "form"
          ? {
              ...view.config.typeConfig,
              title: formTitle || undefined,
              description: formDescription || undefined,
              submitLabel: formSubmitLabel || undefined,
              successMessage: formSuccessMessage || undefined,
              // Form's visibleFieldIds mirrors the panel's "Visible columns" picker.
              visibleFieldIds: visibleIds.length > 0 ? visibleIds : formVisibleFieldIds,
              requiresAuth: formRequiresAuth || goesPublic,
              // Cleared together: a repeat policy with no identifier has nothing
              // to deduplicate on, and the API refuses the combination rather
              // than silently behaving as "allow".
              identifierFieldId: formIdentifierFieldId || undefined,
              repeatPolicy: formIdentifierFieldId ? formRepeatPolicy : undefined,
              contentTypeId: formContentTypeId || undefined,
            }
          : view.type === "pivot" && view.config.typeConfig.type === "pivot"
          ? {
              type: "pivot" as const,
              rowFieldIds: pivotRowFieldIds,
              columnFieldIds: pivotColumnFieldIds,
              ...(pivotValueFieldId ? { valueFieldId: pivotValueFieldId } : {}),
              aggregator: pivotAggregator,
              dateBucket: pivotDateBucket,
              showRowTotals: pivotShowRowTotals,
              showColumnTotals: pivotShowColumnTotals,
            }
          : view.config.typeConfig;
      await onSave({
        config: {
          ...view.config,
          visibleFieldIds: visibleIds,
          filter: normalizeFilterTree(
            { op: "and", children: filterRows.filter((leaf) => !takesValue(leaf.op) || hasFilterValue(leaf.value)) },
            fields,
          ),
          sort: sortRows
            .filter((row) => row.fieldId)
            .map((row) => ({
              fieldId: row.fieldId,
              direction: row.direction,
            })),
          groupBy: groupByFieldId ? { fieldId: groupByFieldId } : null,
          typeConfig: newTypeConfig,
        },
      });
      if (goesPublic) await publishing.publish();
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed");
    } finally {
      setSaving(false);
    }
  };

  const resetVisible = () => setVisibleIds(fields.map((f) => f.id));

  return (
    <>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[80] bg-black/40 backdrop-blur-sm" />
        <DialogContent
          restoreFocusFallbackRef={restoreFocusFallbackRef}
          aria-describedby={undefined}
          className="fixed right-0 top-0 z-[80] w-[440px] max-w-full h-full bg-surface border-l border-border shadow-2xl flex flex-col focus:outline-none"
        >
        <header className="flex items-center justify-between px-4 py-3 border-b border-border">
          <div>
            <Dialog.Title className="text-sm font-semibold text-text">View settings</Dialog.Title>
            <p className="text-[11px] text-text-muted mt-0.5">
              {view.name} · {view.type}
            </p>
          </div>
          <Dialog.Close
            type="button"
            className="p-1 rounded hover:bg-surface-2 text-text-muted"
            aria-label="Close view settings"
          >
            <X size={14} />
          </Dialog.Close>
        </header>

        <div className="flex-1 overflow-y-auto p-4 space-y-5">
          {/* Pivot config */}
          {view.type === "pivot" && (
            <section className="space-y-3">
              <h3 className="text-[11px] uppercase tracking-wider text-text-muted font-semibold">Pivot</h3>
              <DimensionsPicker
                label="Row dimensions"
                hint="Outer-most first. Each adds a level to the left-side row labels."
                fields={fields}
                selectedIds={pivotRowFieldIds}
                disabledIds={pivotColumnFieldIds}
                onChange={setPivotRowFieldIds}
              />
              <DimensionsPicker
                label="Column dimensions"
                hint="Outer-most first. Each adds a header row above the value cells."
                fields={fields}
                selectedIds={pivotColumnFieldIds}
                disabledIds={pivotRowFieldIds}
                onChange={setPivotColumnFieldIds}
              />
              <div className="grid grid-cols-2 gap-3">
                <label className="space-y-1 text-xs">
                  <span className="block text-text-muted">Aggregator</span>
                  <select
                    value={pivotAggregator}
                    onChange={(e) => setPivotAggregator(e.target.value as typeof pivotAggregator)}
                    className="w-full bg-bg border border-border px-2 py-1.5 rounded text-text"
                  >
                    <option value="count">Count</option>
                    <option value="sum">Sum</option>
                    <option value="avg">Average</option>
                    <option value="min">Min</option>
                    <option value="max">Max</option>
                  </select>
                </label>
                <label className="space-y-1 text-xs">
                  <span className="block text-text-muted">Value field {pivotAggregator === "count" ? "(ignored)" : ""}</span>
                  <select
                    value={pivotValueFieldId}
                    onChange={(e) => setPivotValueFieldId(e.target.value)}
                    disabled={pivotAggregator === "count"}
                    className="w-full bg-bg border border-border px-2 py-1.5 rounded text-text disabled:opacity-50"
                  >
                    <option value="">— pick a field —</option>
                    {fields
                      .filter((f) => f.type === "number")
                      .map((f) => (
                        <option key={f.id} value={f.id}>{f.name}</option>
                      ))}
                  </select>
                </label>
                <label className="space-y-1 text-xs">
                  <span className="block text-text-muted">Date bucket</span>
                  <select
                    value={pivotDateBucket}
                    onChange={(e) => setPivotDateBucket(e.target.value as "day" | "week" | "month")}
                    className="w-full bg-bg border border-border px-2 py-1.5 rounded text-text"
                  >
                    <option value="day">Day</option>
                    <option value="week">Week (ISO)</option>
                    <option value="month">Month</option>
                  </select>
                </label>
                <div className="space-y-1 text-xs">
                  <span className="block text-text-muted">Totals</span>
                  <label className="flex items-center gap-2 text-text">
                    <input
                      type="checkbox"
                      checked={pivotShowRowTotals}
                      onChange={(e) => setPivotShowRowTotals(e.target.checked)}
                      className="w-3.5 h-3.5 accent-accent"
                    />
                    Row totals
                  </label>
                  <label className="flex items-center gap-2 text-text">
                    <input
                      type="checkbox"
                      checked={pivotShowColumnTotals}
                      onChange={(e) => setPivotShowColumnTotals(e.target.checked)}
                      className="w-3.5 h-3.5 accent-accent"
                    />
                    Column totals
                  </label>
                </div>
              </div>
            </section>
          )}

          {/* Wrap cells (table only) */}
          {view.type === "table" && (
            <section>
              <label className="flex items-center gap-2 text-sm text-text cursor-pointer">
                <input
                  type="checkbox"
                  checked={wrapCells}
                  onChange={(e) => setWrapCells(e.target.checked)}
                  className="w-3.5 h-3.5 accent-accent"
                />
                <WrapText size={13} className="text-text-muted" />
                Wrap cell content onto multiple lines
              </label>
              <p className="text-[10px] text-text-muted mt-1 ml-6">
                Off (default) keeps rows single-line; on lets long text wrap so the row grows.
              </p>
            </section>
          )}

          {/* Visible columns */}
          <section>
            <header className="flex items-center justify-between mb-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted">
                Visible columns
              </h3>
              <button
                type="button"
                onClick={resetVisible}
                className="inline-flex items-center gap-1 text-[10px] text-text-muted hover:text-text"
                title="Show all fields in their original order"
              >
                <RotateCcw size={10} /> Reset
              </button>
            </header>
            <ul className="space-y-0.5">
              {/* Show selected fields first in their stored order, then unselected. */}
              {[...visibleIds, ...fields.filter((f) => !visibleIds.includes(f.id)).map((f) => f.id)].map(
                (id, i, arr) => {
                  const f = fieldById.get(id);
                  if (!f) return null;
                  const isVisible = visibleIds.includes(id);
                  const order = visibleIds.indexOf(id);
                  // 062 FR-008 — a field the chosen content type cannot carry
                  // is shown but not selectable, rather than hidden. Hiding it
                  // would leave the publisher wondering where a field they know
                  // exists has gone; disabling it says why.
                  const blockedByContentType =
                    contentTypeFieldIds !== null && !contentTypeFieldIds.has(id);
                  return (
                    <li
                      key={id}
                      className="flex items-center gap-2 px-2 py-1 rounded hover:bg-surface-2"
                    >
                      <input
                        type="checkbox"
                        checked={isVisible}
                        disabled={blockedByContentType}
                        onChange={() => toggleVisible(id)}
                        aria-label={`Show ${f.name}`}
                        className="w-3.5 h-3.5 accent-accent disabled:opacity-40"
                      />
                      {isVisible ? (
                        <Eye size={11} className="text-accent" />
                      ) : (
                        <EyeOff size={11} className="text-text-muted/60" />
                      )}
                      <span
                        className={`flex-1 text-xs truncate ${blockedByContentType ? "text-text-muted/50" : "text-text"}`}
                        title={
                          blockedByContentType
                            ? "This field is not on the content type the form files as"
                            : undefined
                        }
                      >
                        {f.name}
                      </span>
                      <code className="text-[10px] text-text-muted">{f.type}</code>
                      {isVisible && (
                        <>
                          <button
                            type="button"
                            onClick={() => moveVisible(id, -1)}
                            disabled={order === 0}
                            className="text-[10px] text-text-muted hover:text-text disabled:opacity-30"
                            title="Move up"
                            aria-label={`Move ${f.name} up`}
                          >
                            ↑
                          </button>
                          <button
                            type="button"
                            onClick={() => moveVisible(id, 1)}
                            disabled={order === visibleIds.length - 1}
                            className="text-[10px] text-text-muted hover:text-text disabled:opacity-30"
                            title="Move down"
                            aria-label={`Move ${f.name} down`}
                          >
                            ↓
                          </button>
                        </>
                      )}
                    </li>
                  );
                },
              )}
            </ul>
          </section>

          {/* Form settings (058 US 10 T056 — form view only) */}
          {view.type === "form" && (
            <section>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted mb-2">
                Form settings
              </h3>
              <div className="space-y-2">
                <div>
                  <label className="block text-[10px] uppercase tracking-wide text-text-muted mb-1">Title</label>
                  <input
                    type="text"
                    value={formTitle}
                    aria-label="Form title"
                    onChange={(e) => setFormTitle(e.target.value)}
                    placeholder={view.name}
                    className="w-full px-2 py-1 text-xs bg-bg border border-border rounded text-text"
                  />
                </div>
                <div>
                  <label className="block text-[10px] uppercase tracking-wide text-text-muted mb-1">Description</label>
                  <textarea
                    value={formDescription}
                    aria-label="Form description"
                    onChange={(e) => setFormDescription(e.target.value)}
                    placeholder="Optional intro shown above the form"
                    rows={2}
                    className="w-full px-2 py-1 text-xs bg-bg border border-border rounded text-text"
                  />
                </div>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="block text-[10px] uppercase tracking-wide text-text-muted mb-1">Submit label</label>
                    <input
                      type="text"
                      value={formSubmitLabel}
                      aria-label="Submit label"
                      onChange={(e) => setFormSubmitLabel(e.target.value)}
                      placeholder="Submit"
                      className="w-full px-2 py-1 text-xs bg-bg border border-border rounded text-text"
                    />
                  </div>
                  <div>
                    <label className="block text-[10px] uppercase tracking-wide text-text-muted mb-1">Success message</label>
                    <input
                      type="text"
                      value={formSuccessMessage}
                      aria-label="Success message"
                      onChange={(e) => setFormSuccessMessage(e.target.value)}
                      placeholder="Submitted — thank you."
                      className="w-full px-2 py-1 text-xs bg-bg border border-border rounded text-text"
                    />
                  </div>
                </div>
                {publishing.refusal !== undefined && (
                  <p role="note" className="text-xs text-text-muted">
                    {isPublic ? "This form is public. You can close it, not change it." : "You cannot make this form public."} {publishing.refusal}.
                  </p>
                )}
                <Refused reason={isPublic ? undefined : publishing.refusal}><label className="inline-flex items-center gap-2 text-xs text-text">
                  <input
                    type="checkbox"
                    checked={formRequiresAuth}
                    disabled={!isPublic && publishing.refusal !== undefined}
                    onChange={(e) => {
                      // 062 FR-002 — unchecking this PUBLISHES the form. State
                      // the consequence before it happens, not in help text
                      // someone reads afterwards.
                      if (!e.target.checked && !isPublic) {
                        const ok = confirm(
                          "Publish this form?\n\nAnyone with the link will be able to submit entries into this space, without an account. The link is unguessable, but it is the only thing protecting the form — treat it like a password.\n\nYou can unpublish at any time.",
                        );
                        if (!ok) return;
                      }
                      setFormRequiresAuth(e.target.checked);
                    }}
                  />
                  Require sign-in to submit
                </label></Refused>
                {isPublic && formRequiresAuth && (
                  <p className="text-xs text-warning">Saving closes the form. Its link stops working for good.</p>
                )}

                {/* 062 FR-008 — which kind of entry this form files. Offered
                    only when the view belongs to a space; plain data tables have
                    no content types. Independent of publishing — a sign-in-only
                    form is classified too. */}
                {contentTypes && contentTypes.length > 0 && (
                  <div>
                    <label className="block text-[10px] uppercase tracking-wide text-text-muted mb-1">
                      Files entries as
                    </label>
                    <select
                      value={formContentTypeId}
                      onChange={(e) => {
                        const next = e.target.value;
                        setFormContentTypeId(next);
                        // Drop any exposed field the new content type cannot
                        // carry. Leaving them selected would save a form the API
                        // refuses, and the publisher would only find out when
                        // they tried to publish.
                        if (next) {
                          const ct = contentTypes.find((c) => c.id === next);
                          const allowed = ct ? visibleFieldIdsFor(ct, fields) : null;
                          if (allowed) {
                            setVisibleIds((prev) => prev.filter((id) => allowed.has(id)));
                            setFormVisibleFieldIds((prev) => prev.filter((id) => allowed.has(id)));
                          }
                        }
                      }}
                      className="w-full px-2 py-1 text-xs bg-bg border border-border rounded text-text"
                    >
                      <option value="">Unclassified</option>
                      {contentTypes.map((ct) => (
                        <option key={ct.id} value={ct.id}>
                          {ct.name}
                        </option>
                      ))}
                    </select>
                    <p className="text-[10px] text-text-muted mt-1">
                      {formContentTypeId
                        ? "Submissions arrive already classified, and only fields this kind can carry may be exposed."
                        : "Submissions arrive unclassified and can be sorted by hand."}
                    </p>
                  </div>
                )}

                {/* 062 — identifier + repeat policy. Only meaningful on a
                    public form; a sign-in-only form already knows who submitted. */}
                {!formRequiresAuth && (
                  <div className="border border-border rounded p-2 space-y-2 bg-surface-2/20">
                    <div>
                      <label className="block text-[10px] uppercase tracking-wide text-text-muted mb-1">
                        Identifier field
                      </label>
                      <select
                        value={formIdentifierFieldId}
                        onChange={(e) => setFormIdentifierFieldId(e.target.value)}
                        className="w-full px-2 py-1 text-xs bg-bg border border-border rounded text-text"
                      >
                        <option value="">None — record every submission</option>
                        {/* Only fields the form exposes: an identifier the form
                            does not show would make every submission fail. */}
                        {(visibleIds.length > 0 ? visibleIds : formVisibleFieldIds).map((id) => {
                          const f = fields.find((x) => x.id === id);
                          return f ? (
                            <option key={f.id} value={f.id}>
                              {f.name}
                            </option>
                          ) : null;
                        })}
                      </select>
                      <p className="text-[10px] text-text-muted mt-1">
                        Identifies who a submission is about — an email, an order number.
                        Required on every submission once set.
                      </p>
                    </div>

                    {formIdentifierFieldId && (
                      <div>
                        <label className="block text-[10px] uppercase tracking-wide text-text-muted mb-1">
                          If the same identifier submits again
                        </label>
                        <select
                          value={formRepeatPolicy}
                          onChange={(e) =>
                            setFormRepeatPolicy(e.target.value as "allow" | "reject" | "update")
                          }
                          className="w-full px-2 py-1 text-xs bg-bg border border-border rounded text-text"
                        >
                          <option value="allow">Record it as a new entry</option>
                          <option value="reject">Refuse it — one submission each</option>
                          <option value="update">Update their earlier entry</option>
                        </select>
                        {formRepeatPolicy === "update" && (
                          <p className="text-[10px] text-warning mt-1">
                            An identifier is not verified. Anyone who knows or guesses
                            someone else&apos;s value can rewrite their submission — this
                            turns the identifier into an edit credential. Revisions are
                            recorded on the entry.
                          </p>
                        )}
                      </div>
                    )}
                  </div>
                )}
                {!formRequiresAuth && publicFormVisitorOmissions.length > 0 && (
                  <div className="border border-border rounded p-2 bg-surface-2/30 space-y-1">
                    <div className="text-[10px] uppercase tracking-wide text-text-muted">
                      Hidden from visitors
                    </div>
                    <ul className="text-[11px] text-text-muted space-y-1 list-disc pl-4">
                      {publicFormVisitorOmissions.map((row) => (
                        <li key={row.name}>
                          <span className="text-text">{row.name}</span> — {row.reason}
                          {row.required && (
                            <span className="text-warning"> (an entry sent again is recognised by it: without it every entry is new)</span>
                          )}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                {!formRequiresAuth && formCfgInitial?.token && (
                  <div className="border border-border rounded p-2 bg-surface-2/30">
                    <div className="text-[10px] uppercase tracking-wide text-text-muted mb-1">
                      Public URL
                    </div>
                    <code className="text-[11px] text-text break-all">
                      {typeof window !== "undefined" ? window.location.origin : ""}/forms/views/{formCfgInitial.token}
                    </code>
                    {relationFieldsChanged && (
                      <p className="text-[10px] text-warning mt-1">
                        Relation fields changed — rotate the token to keep historical exposure consistent.
                      </p>
                    )}
                    <button
                      type="button"
                      onClick={async () => {
                        if (!confirm("Rotate the form token? Existing public URLs will stop working immediately.")) return;
                        // The address belongs to the publishing: a new one comes from closing and publishing again.
                        setError(null);
                        try {
                          await publishing.unpublish();
                          await publishing.publish();
                        } catch (e) {
                          setError(e instanceof Error ? e.message : "The link was not changed");
                        }
                      }}
                      disabled={publishing.refusal !== undefined}
                      className="mt-1 text-[10px] text-accent hover:underline disabled:opacity-50"
                    >
                      Rotate token
                    </button>
                  </div>
                )}
              </div>
            </section>
          )}

          {/* Calendar settings (058 US 11 — calendar view only) */}
          {view.type === "calendar" && (
            <section>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted mb-2">
                Calendar
              </h3>
              <div className="space-y-2">
                <div>
                  <label className="block text-[10px] uppercase tracking-wide text-text-muted mb-1">
                    End-date field (optional, for ranges)
                  </label>
                  <select
                    value={calendarEndDateFieldId}
                    onChange={(e) => setCalendarEndDateFieldId(e.target.value)}
                    className="w-full px-1.5 py-1 text-xs bg-bg border border-border rounded text-text"
                  >
                    <option value="">None</option>
                    {fields.filter((f) => f.type === "date" || f.type === "datetime").map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[10px] uppercase tracking-wide text-text-muted mb-1">
                    Colour by (select field)
                  </label>
                  <select
                    value={calendarColorFieldId}
                    onChange={(e) => setCalendarColorFieldId(e.target.value)}
                    className="w-full px-1.5 py-1 text-xs bg-bg border border-border rounded text-text"
                  >
                    <option value="">None</option>
                    {fields.filter((f) => f.type === "select").map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
            </section>
          )}

          {/* Group by (058 US 5 — table view only) */}
          {view.type === "table" && (() => {
            const groupableFields = fields.filter(
              (f) => f.type === "select" || f.type === "user" || f.type === "date" || f.type === "datetime" || f.type === "checkbox" || f.type === "multi_select",
            );
            const chosen = fieldById.get(groupByFieldId);
            const isDateField = chosen?.type === "date" || chosen?.type === "datetime";
            return (
              <section>
                <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted mb-2">
                  Group by
                </h3>
                <div className="flex items-center gap-2">
                  <select
                    value={groupByFieldId}
                    onChange={(e) => setGroupByFieldId(e.target.value)}
                    className="flex-1 px-1.5 py-1 text-xs bg-bg border border-border rounded text-text"
                  >
                    <option value="">None</option>
                    {groupableFields.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name} <span>({f.type})</span>
                      </option>
                    ))}
                  </select>
                  {isDateField && (
                    <select
                      value={groupByDateBucket}
                      onChange={(e) => setGroupByDateBucket(e.target.value as "day" | "week" | "month")}
                      className="px-1.5 py-1 text-xs bg-bg border border-border rounded text-text"
                    >
                      <option value="day">by day</option>
                      <option value="week">by week</option>
                      <option value="month">by month</option>
                    </select>
                  )}
                </div>
                {chosen?.type === "multi_select" && (
                  <p className="text-[10px] text-text-muted mt-1">
                    Multi-select: a record appears in every group whose option it has.
                  </p>
                )}
              </section>
            );
          })()}

          {/* Row colour (058 US 7 — table view only) */}
          {view.type === "table" && (() => {
            const selectFields = fields.filter((f) => f.type === "select");
            const chosen = fieldById.get(rowColorFieldId);
            const opts = (chosen?.config as { options?: Array<{ color?: string }> } | undefined)?.options ?? [];
            const noColours = chosen && opts.length > 0 && !opts.some((o) => o.color);
            return (
              <section>
                <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted mb-2">
                  Row colour
                </h3>
                <select
                  value={rowColorFieldId}
                  onChange={(e) => setRowColorFieldId(e.target.value)}
                  className="w-full px-1.5 py-1 text-xs bg-bg border border-border rounded text-text"
                >
                  <option value="">None</option>
                  {selectFields.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </select>
                {noColours && (
                  <p className="text-[10px] text-warning mt-1">
                    This field has no option colours configured — falling back to a deterministic palette.
                  </p>
                )}
              </section>
            );
          })()}

          {/* Sort (058 US 1) */}
          <section>
            <header className="flex items-center justify-between mb-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted">
                <ArrowUpDown size={11} className="inline -mt-0.5 mr-1" />
                Sort
                <span className="ml-1 text-text-muted/50 normal-case font-normal">
                  (multi-key, top → bottom)
                </span>
              </h3>
              <button
                type="button"
                onClick={addSort}
                className="inline-flex items-center gap-1 text-[10px] text-accent hover:text-accent-hover"
              >
                <Plus size={10} /> Add sort
              </button>
            </header>
            {sortRows.length === 0 ? (
              <p className="text-[11px] italic text-text-muted">
                Order of creation — no sort applied.
              </p>
            ) : (
              <ul className="space-y-1.5">
                {sortRows.map((row, idx) => (
                  <li key={idx} className="flex items-center gap-1">
                    <select
                      value={row.fieldId}
                      onChange={(e) =>
                        setSortRows((prev) =>
                          prev.map((r, i) => (i === idx ? { ...r, fieldId: e.target.value } : r)),
                        )
                      }
                      aria-label={`Sort ${idx + 1}: field`}
                      className="flex-1 px-1.5 py-1 text-xs bg-bg border border-border rounded text-text"
                    >
                      <option value="">Order of creation</option>
                      <option value={CREATION_SORT_FIELD}>Created at</option>
                      {fields.map((ff) => (
                        <option key={ff.id} value={ff.id}>
                          {ff.name}
                        </option>
                      ))}
                    </select>
                    <select
                      value={row.direction}
                      onChange={(e) =>
                        setSortRows((prev) =>
                          prev.map((r, i) =>
                            i === idx ? { ...r, direction: e.target.value as SortDirection } : r,
                          ),
                        )
                      }
                      aria-label={`Sort ${idx + 1}: direction`}
                      className="px-1.5 py-1 text-xs bg-bg border border-border rounded text-text"
                    >
                      <option value="asc">↑ asc</option>
                      <option value="desc">↓ desc</option>
                    </select>
                    <button
                      type="button"
                      onClick={() => moveSort(idx, -1)}
                      disabled={idx === 0}
                      className="p-1 text-text-muted hover:text-text disabled:opacity-30"
                      title="Move up"
                      aria-label={`Move sort ${idx + 1} up`}
                    >
                      <ArrowUp size={11} />
                    </button>
                    <button
                      type="button"
                      onClick={() => moveSort(idx, 1)}
                      disabled={idx === sortRows.length - 1}
                      className="p-1 text-text-muted hover:text-text disabled:opacity-30"
                      title="Move down"
                      aria-label={`Move sort ${idx + 1} down`}
                    >
                      <ArrowDown size={11} />
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        setSortRows((prev) => prev.filter((_, i) => i !== idx))
                      }
                      className="p-1 text-text-muted hover:text-danger"
                      title="Remove sort"
                      aria-label={`Remove sort ${idx + 1}`}
                    >
                      <Trash2 size={11} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {/* Filters */}
          <section>
            <header className="flex items-center justify-between mb-2">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted">
                Filters
                <span className="ml-1 text-text-muted/50 normal-case font-normal">
                  (all conditions must match)
                </span>
              </h3>
              <button
                type="button"
                onClick={addFilter}
                className="inline-flex items-center gap-1 text-[10px] text-accent hover:text-accent-hover"
              >
                <Plus size={10} /> Add filter
              </button>
            </header>
            {filterRows.length === 0 ? (
              <p className="text-[11px] italic text-text-muted">
                No filters — the view shows every record.
              </p>
            ) : (
              <ul className="space-y-1.5">
                {filterRows.map((leaf, idx) => {
                  const f = fieldById.get(leaf.fieldId) ?? fields[0]!;
                  const allowedOps = OPS_BY_TYPE[f.type] ?? ["equals", "is_empty"];
                  const showValue = takesValue(leaf.op);
                  return (
                    <li key={idx} className="flex items-center gap-1">
                      <select
                        value={leaf.fieldId}
                        onChange={(e) => {
                          const newField = fieldById.get(e.target.value);
                          if (!newField) return;
                          updateFilter(idx, {
                            fieldId: newField.id,
                            op: defaultOpForField(newField),
                            value: "",
                          });
                        }}
                        className="px-1.5 py-1 text-xs bg-bg border border-border rounded text-text"
                      >
                        {fields.map((ff) => (
                          <option key={ff.id} value={ff.id}>
                            {ff.name}
                          </option>
                        ))}
                      </select>
                      <select
                        value={leaf.op}
                        onChange={(e) =>
                          updateFilter(idx, { op: e.target.value as FilterOp, value: "" })
                        }
                        className="px-1.5 py-1 text-xs bg-bg border border-border rounded text-text"
                      >
                        {allowedOps.map((op) => (
                          <option key={op} value={op}>
                            {OP_LABEL[op] ?? op}
                          </option>
                        ))}
                      </select>
                      {showValue && (
                        <FilterValueInput
                          field={f}
                          value={leaf.value}
                          op={leaf.op}
                          workspaceId={workspaceId}
                          onChange={(v) => updateFilter(idx, { value: v })}
                        />
                      )}
                      <button
                        type="button"
                        onClick={() => removeFilter(idx)}
                        className="p-1 text-text-muted hover:text-danger"
                        title="Remove filter"
                      >
                        <Trash2 size={11} />
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>

        <footer className="flex items-center justify-between gap-2 px-4 py-3 border-t border-border">
          {error ? (
            <p className="text-[11px] text-danger">{error}</p>
          ) : (
            <span className="text-[11px] text-text-muted">
              {visibleIds.length} of {fields.length} columns · {sortRows.length} sort{sortRows.length === 1 ? "" : "s"} · {filterRows.length} filter{filterRows.length === 1 ? "" : "s"}
            </span>
          )}
          <div className="flex items-center gap-2">
            <Dialog.Close
              type="button"
              className="text-xs px-3 py-1.5 rounded border border-border text-text-muted hover:text-text hover:bg-surface-2"
            >
              Cancel
            </Dialog.Close>
            <button
              type="button"
              onClick={() => void save()}
              disabled={saving || refusedPublic !== undefined}
              title={refusedPublic}
              className="inline-flex items-center gap-1 text-xs px-3 py-1.5 rounded bg-accent text-white hover:bg-accent-hover disabled:opacity-50"
            >
              <Save size={11} />
              {saving ? "Saving…" : "Save view"}
            </button>
          </div>
        </footer>
        </DialogContent>
      </Dialog.Portal>
    </>
  );
}

/**
 * Multi-select dimension list for pivot view rows / columns. Renders the
 * ordered list of chosen fields (outer-most → inner-most) with up/down/remove
 * controls, plus a single "add" picker filtered to fields that aren't yet
 * selected and aren't reserved by the other axis.
 */
function DimensionsPicker({
  label,
  hint,
  fields,
  selectedIds,
  disabledIds,
  onChange,
}: {
  label: string;
  hint?: string;
  fields: BaseField[];
  selectedIds: string[];
  disabledIds: string[];
  onChange: (ids: string[]) => void;
}) {
  const fieldById = new Map(fields.map((f) => [f.id, f]));
  const available = fields.filter(
    (f) => !selectedIds.includes(f.id) && !disabledIds.includes(f.id),
  );

  const move = (idx: number, dir: -1 | 1) => {
    const target = idx + dir;
    if (target < 0 || target >= selectedIds.length) return;
    const next = [...selectedIds];
    [next[idx], next[target]] = [next[target]!, next[idx]!];
    onChange(next);
  };

  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between">
        <span className="text-xs font-medium text-text">{label}</span>
        {hint && <span className="text-[10px] text-text-muted">{hint}</span>}
      </div>
      <ul className="space-y-1">
        {selectedIds.map((id, idx) => {
          const f = fieldById.get(id);
          if (!f) return null;
          return (
            <li
              key={id}
              className="flex items-center gap-1.5 px-2 py-1 text-xs bg-surface-2 border border-border rounded"
            >
              <span className="flex-1 text-text">{f.name}</span>
              <span className="text-[10px] text-text-muted">{f.type}</span>
              <button
                type="button"
                onClick={() => move(idx, -1)}
                disabled={idx === 0}
                className="text-text-muted hover:text-text disabled:opacity-30 px-0.5"
                title="Move up"
              >
                <ArrowUp size={11} />
              </button>
              <button
                type="button"
                onClick={() => move(idx, 1)}
                disabled={idx === selectedIds.length - 1}
                className="text-text-muted hover:text-text disabled:opacity-30 px-0.5"
                title="Move down"
              >
                <ArrowDown size={11} />
              </button>
              <button
                type="button"
                onClick={() => onChange(selectedIds.filter((x) => x !== id))}
                className="text-text-muted hover:text-danger px-0.5"
                title="Remove"
              >
                <Trash2 size={11} />
              </button>
            </li>
          );
        })}
      </ul>
      {available.length > 0 && (
        <select
          value=""
          onChange={(e) => {
            if (!e.target.value) return;
            onChange([...selectedIds, e.target.value]);
          }}
          className="w-full bg-bg border border-border px-2 py-1.5 rounded text-xs text-text-muted"
        >
          <option value="">+ Add dimension…</option>
          {available.map((f) => (
            <option key={f.id} value={f.id}>{f.name} ({f.type})</option>
          ))}
        </select>
      )}
    </div>
  );
}

