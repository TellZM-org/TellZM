"use client";

/**
 * StageSection — one collapsible section per stage in the draft surface.
 *
 * Phase 4 (US2 / US4): renders a `<TypingIndicator />` next to fields
 * where another co-editor is currently typing. Reports focus events so the
 * hook can exempt focused fields from remote-update overwrites.
 */
import { useEffect, useState } from "react";
import { ChevronRight, ChevronDown, CheckSquare, Square, Plus, Trash2, Shield, Calculator, Database } from "lucide-react";
import { personName } from "../../../lib/person-name";
import { TypingIndicator } from "./TypingIndicator";
import { useResolvedOptions } from "../../../hooks/useOptionSources";
import { evalFormula, formatFormulaValue } from "../../../lib/form-formula";
import { resolveWidth, widthToColClass } from "../../../lib/form-width";
import { AttachmentInput, type AttachmentItem, type AttachmentEventPayload } from "../../forms/AttachmentInput";

const resolveFieldWidth = (f: { width?: "full" | "1/2" | "1/3" | "1/4"; columnSpan?: number }) => resolveWidth(f);
const widthClass = (w: ReturnType<typeof resolveFieldWidth>) => widthToColClass(w);

/**
 * Resolve the user-facing label for an option, honoring `displayExtraColumn`.
 *
 * When `displayExtra` is set and the option has a non-empty string at
 * `extra[displayExtra]`, return that; otherwise fall back to the primary label.
 */
function pickLabel(o: { label: string; extra?: Record<string, unknown> }, displayExtra?: string): string {
  if (displayExtra && o.extra && typeof o.extra[displayExtra] === "string" && (o.extra[displayExtra] as string).length > 0) {
    return o.extra[displayExtra] as string;
  }
  return o.label;
}

type ChecklistItem = { label: string; mandatory: boolean; owner?: string; width?: "full" | "1/2" | "1/3" | "1/4" };
type ChecklistConfig = { items: ChecklistItem[]; blockSubmitUntilComplete?: boolean };

type SubField = {
  key: string;
  type?: string;
  label?: string;
  required?: boolean;
  options?: string[];
  placeholder?: string;
};
type TableGroupConfig = {
  subFields: SubField[];
  minRows: number;
  maxRows: number;
  defaultRows: number;
  reorderable?: boolean;
  allowAddRemove?: boolean;
};

type ApprovalConfig = {
  actions?: ("approve" | "reject" | "request_changes")[];
};

type CascadeRuleShape = {
  parentFieldKey?: string;
  filterColumn?: string;
  prefillFromExtra?: string;
  emptyParentBehavior?: string;
};

type LookupConfigShape = { optionSourceId?: string; keyFieldKey?: string; column?: string };
type FormulaConfigShape = { expression?: string; decimals?: number; prefix?: string; suffix?: string };
type VariableConfigShape = { mode?: "text" | "formula"; value?: string };

type FieldDef = {
  key: string;
  label?: string;
  labelAr?: string | null;
  type?: string;
  required?: boolean;
  optionSourceId?: string;
  options?: string[];
  placeholder?: string;
  columnSpan?: number;
  // When set, the dropdown renders `extra[displayExtraColumn]` from the
  // resolved option instead of the primary label (falls back when missing).
  displayExtraColumn?: string;
  // When set, submitting swaps the primary value for `extra[returnExtraColumn]`.
  // Note: applied at final-submit time by the form-process server (TODO);
  // currently only typed here for parity with FormFieldDef in shared-types.
  returnExtraColumn?: string;
  cascadeRules?: CascadeRuleShape[];
  tableGroupConfig?: TableGroupConfig;
  checklistConfig?: ChecklistConfig;
  approvalConfig?: ApprovalConfig;
  lookupConfig?: LookupConfigShape;
  formulaConfig?: FormulaConfigShape;
  variableConfig?: VariableConfigShape;
  stepsConfig?: { defaultCount?: number; perRow?: number; itemPlaceholder?: string };
  attachmentConfig?: { maxFiles?: number; maxFileSizeMB?: number; accept?: string };
};

type StageNode = {
  ref: string;
  label: string;
  labelAr?: string | null;
  nodeType?: "form" | "project_step" | "checklist";
  processTemplateId?: string | null;
  processChecklistId?: string | null;
  ownerResolver?: { type: string; roleKey?: string } | null;
  isTerminal?: boolean;
};

type FormDef = {
  id: string;
  name: string;
  fields: Array<Record<string, unknown>>;
  layout: Array<Record<string, unknown>>;
};

type ProcessTemplatePreview = {
  id: string;
  slaHours: number;
  project: { id: string; name: string; slug: string };
  ownerTeam: { id: string; name: string; color: string | null };
  responsibleUser: { id: string; name: string | null; email: string };
};

type ChecklistItemPreview = {
  id: string;
  parentId: string | null;
  position: number;
  title: string;
  description: string | null;
  durationHours: number | null;
  assignee: { id: string; name: string | null; email: string } | null;
  outgoingDeps: { dependsOnId: string }[];
};

type ChecklistPreview = {
  id: string;
  name: string;
  description: string | null;
  items: ChecklistItemPreview[];
};

type Props = {
  node: StageNode;
  form: FormDef | undefined;
  processTemplate?: ProcessTemplatePreview;
  checklist?: ChecklistPreview;
  edgeLabel: string;
  isCollapsedByDefault: boolean;
  values: Record<string, unknown>;
  typingByField: Map<string, { name: string | null }>;
  // pickedExtra carries the resolved option's `extra` payload when a
  // bound select fires onChange — used by the parent to apply prefill cascades.
  onFieldChange: (fieldKey: string, value: unknown, pickedExtra?: Record<string, unknown>) => void;
  onFocusField: (fieldKey: string | null) => void;
  // Bubbles attachment add/remove/replace events up to the parent so it can
  // POST them to the audit-log (Status view's history).
  onAttachmentEvent?: (fieldKey: string, event: AttachmentEventPayload) => void;
  // When the parent surface (e.g. InstanceProcessView) already renders its own
  // stage header, set this to skip our internal collapsible button so the
  // header isn't duplicated.
  hideHeader?: boolean;
  /** Fields to mark because the stage was refused without them. */
  refusedFields?: Set<string>;
};

export function StageSection({
  node,
  form,
  processTemplate,
  checklist,
  edgeLabel,
  isCollapsedByDefault,
  values,
  typingByField,
  onFieldChange,
  onFocusField,
  onAttachmentEvent,
  hideHeader,
  refusedFields,
}: Props) {
  const [collapsed, setCollapsed] = useState(isCollapsedByDefault);
  const fields = (form?.fields ?? []) as FieldDef[];
  const open = hideHeader ? true : !collapsed;

  return (
    <section className={hideHeader ? "" : "border border-border rounded-lg bg-surface overflow-hidden"}>
      {!hideHeader && (
        <button
          type="button"
          onClick={() => setCollapsed((c) => !c)}
          className="w-full flex items-center gap-2 px-4 py-3 text-left hover:bg-surface-2 transition-colors"
        >
          {collapsed ? <ChevronRight size={16} className="text-text-muted" /> : <ChevronDown size={16} className="text-text-muted" />}
          <div className="flex-1 min-w-0">
            <div className="flex items-baseline gap-2">
              <h2 className="text-sm font-semibold text-text">
                {node.label}
                {node.labelAr && (
                  <span className="ml-2 text-text-muted font-normal" dir="rtl" lang="ar">
                    {node.labelAr}
                  </span>
                )}
              </h2>
              <span className="text-[10px] uppercase tracking-wider text-text-muted">{edgeLabel}</span>
            </div>
            <div className="flex items-center gap-3 text-[11px] text-text-muted mt-0.5">
              {node.ownerResolver?.type === "role" && (
                <span>
                  owner: <code>{node.ownerResolver.roleKey}</code>
                </span>
              )}
              <span>
                {fields.length} field{fields.length === 1 ? "" : "s"}
              </span>
            </div>
          </div>
        </button>
      )}

      {open && (
        <div className={hideHeader ? "px-4 py-3" : "px-4 py-3 border-t border-border"}>
          {node.nodeType === "project_step" ? (
            <ProjectStepPreview pt={processTemplate} />
          ) : node.nodeType === "checklist" ? (
            <ChecklistPreviewPanel cl={checklist} />
          ) : fields.length === 0 ? (
            <p className="text-xs text-text-muted italic">No fields defined for this stage.</p>
          ) : (
            <div className="grid grid-cols-12 gap-x-4 gap-y-3">
              {fields.map((f) => {
                const typingKey = `${node.ref}:${f.key}`;
                const typingBy = typingByField.get(typingKey);
                const isHidden = (f as { hidden?: boolean }).hidden === true;
                const w = resolveFieldWidth(f);
                const visibleClass = widthClass(w);
                return (
                  <div
                    key={f.key}
                    className={isHidden ? "hidden" : visibleClass}
                  >
                    <FieldRow
                      field={f}
                      value={values[f.key]}
                      allValues={values}
                      typingBy={typingBy?.name ?? null}
                      invalid={refusedFields?.has(f.key) ?? false}
                      onChange={(v, extra) => onFieldChange(f.key, v, extra)}
                      onAttachmentEvent={onAttachmentEvent ? (ev) => onAttachmentEvent(f.key, ev) : undefined}
                      onFocus={() => onFocusField(f.key)}
                      onBlur={() => onFocusField(null)}
                    />
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function FieldRow({ field, value, allValues, typingBy, invalid, onChange, onAttachmentEvent, onFocus, onBlur }: {
  field: FieldDef;
  value: unknown;
  allValues: Record<string, unknown>;
  typingBy: string | null;
  invalid: boolean;
  onChange: (v: unknown, pickedExtra?: Record<string, unknown>) => void;
  onAttachmentEvent?: (event: AttachmentEventPayload) => void;
  onFocus: () => void;
  onBlur: () => void;
}) {
  const id = `f-${field.key}`;
  // Build cascade filter map from filter-mode rules: { filterColumn -> parent's value }.
  // Skip prefill-mode rules (those don't filter, they just set the value via extra).
  const cascadeFilters: Record<string, unknown> = {};
  let hasUnsatisfiedFilter = false;
  let isPrefillMode = false;
  for (const c of field.cascadeRules ?? []) {
    if (c.prefillFromExtra !== undefined) {
      isPrefillMode = true;
      continue;
    }
    if (!c.parentFieldKey || !c.filterColumn) continue;
    const pv = allValues[c.parentFieldKey];
    if (pv === undefined || pv === null || pv === "") {
      if (c.emptyParentBehavior !== "show_all") hasUnsatisfiedFilter = true;
      continue;
    }
    cascadeFilters[c.filterColumn] = pv;
  }
  // Resolve options. When the parent of a "filter" cascade is empty and the
  // emptyParentBehavior is "disable", skip the network call (the hook stays
  // disabled when sourceId is undefined).
  const { data: resolvedOptionsRaw } = useResolvedOptions(
    hasUnsatisfiedFilter ? undefined : field.optionSourceId,
    Object.keys(cascadeFilters).length > 0 ? cascadeFilters : undefined,
  );
  const resolvedOptions = (resolvedOptionsRaw as Array<{ value: string; label: string; extra?: Record<string, unknown> }> | undefined) ?? null;
  const labelEl = (
    <label htmlFor={id} className={`block text-xs font-medium mb-1 ${invalid ? "text-danger" : "text-text"}`}>
      <span>{field.label ?? field.key}</span>
      {field.labelAr && (
        <span className="ml-2 text-text-muted font-normal" dir="rtl" lang="ar">
          {field.labelAr}
        </span>
      )}
      {field.required && <span className="text-danger ml-1">*</span>}
      {invalid && <span className="ml-2 font-normal">Please fill in</span>}
      {typingBy && <TypingIndicator name={typingBy} />}
    </label>
  );

  const baseClass =
    "w-full px-2.5 py-1.5 text-sm bg-bg border border-border rounded focus:outline-none focus:border-accent";
  // Prefill targets are read-only — value comes from the parent's selected option.
  const roProps = isPrefillMode
    ? { readOnly: true, className: `${baseClass} bg-surface-2/40 text-text-muted cursor-not-allowed`, title: "Auto-filled from parent selection" }
    : { className: baseClass };

  let inputEl: React.ReactNode;
  switch (field.type) {
    case "textarea":
      inputEl = (
        <textarea id={id} rows={3} {...roProps} value={(value as string) ?? ""} placeholder={field.placeholder ?? ""} onFocus={onFocus} onBlur={onBlur} onChange={(e) => onChange(e.target.value)} />
      );
      break;
    case "date":
      inputEl = (
        <input id={id} type="date" {...roProps} value={(value as string) ?? ""} onFocus={onFocus} onBlur={onBlur} onChange={(e) => onChange(e.target.value)} />
      );
      break;
    case "number":
      inputEl = (
        <input id={id} type="number" {...roProps} value={(value as number | string) ?? ""} placeholder={field.placeholder ?? ""} onFocus={onFocus} onBlur={onBlur} onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))} />
      );
      break;
    case "email":
      inputEl = (
        <input id={id} type="email" {...roProps} value={(value as string) ?? ""} placeholder={field.placeholder ?? ""} onFocus={onFocus} onBlur={onBlur} onChange={(e) => onChange(e.target.value)} />
      );
      break;
    case "url":
      inputEl = (
        <input id={id} type="url" {...roProps} value={(value as string) ?? ""} placeholder={field.placeholder ?? "https://"} onFocus={onFocus} onBlur={onBlur} onChange={(e) => onChange(e.target.value)} />
      );
      break;
    case "phone":
    case "tel":
      inputEl = (
        <input id={id} type="tel" {...roProps} value={(value as string) ?? ""} placeholder={field.placeholder ?? ""} onFocus={onFocus} onBlur={onBlur} onChange={(e) => onChange(e.target.value)} />
      );
      break;
    case "select": {
      // Source-bound: use resolved {value,label} pairs. Otherwise fall back to
      // the static string array authored on the field.
      const sourceOpts = resolvedOptions;
      const staticOpts = (field.options as string[] | undefined) ?? [];
      inputEl = (
        <select
          id={id}
          className={isPrefillMode ? `${baseClass} bg-surface-2/40 text-text-muted cursor-not-allowed` : baseClass}
          value={(value as string) ?? ""}
          disabled={isPrefillMode}
          title={isPrefillMode ? "Auto-filled from parent selection" : undefined}
          onFocus={onFocus}
          onBlur={onBlur}
          onChange={(e) => {
            const v = e.target.value;
            const picked = sourceOpts?.find(o => o.value === v);
            onChange(v, picked?.extra);
          }}
        >
          <option value="">
            {field.optionSourceId && !sourceOpts ? "Loading…" : "Select…"}
          </option>
          {sourceOpts
            ? sourceOpts.map((o) => (
                <option key={o.value} value={o.value}>
                  {pickLabel(o, field.displayExtraColumn)}
                </option>
              ))
            : staticOpts.map((o) => (
                <option key={o} value={o}>
                  {o}
                </option>
              ))}
        </select>
      );
      break;
    }
    case "multi_select": {
      const sourceOpts = resolvedOptions;
      const staticOpts = (field.options as string[] | undefined) ?? [];
      const items: Array<{ value: string; label: string; extra?: Record<string, unknown> }> = sourceOpts
        ?? staticOpts.map((o) => ({ value: o, label: o }));
      const selected = Array.isArray(value) ? (value as string[]) : [];
      inputEl = (
        <div className="space-y-1.5" onFocus={onFocus} onBlur={onBlur}>
          {field.optionSourceId && !sourceOpts && (
            <p className="text-xs text-text-muted italic">Loading options…</p>
          )}
          {(!field.optionSourceId || sourceOpts) && items.length === 0 && (
            <p className="text-xs text-text-muted italic">No options.</p>
          )}
          {items.map((opt) => {
            const checked = selected.includes(opt.value);
            return (
              <label
                key={opt.value}
                className={`flex items-center gap-2 text-sm ${isPrefillMode ? "text-text-muted cursor-not-allowed" : "text-text cursor-pointer"}`}
                title={isPrefillMode ? "Auto-filled from parent selection" : undefined}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  disabled={isPrefillMode}
                  onChange={() =>
                    onChange(checked ? selected.filter((x) => x !== opt.value) : [...selected, opt.value])
                  }
                  className="accent-accent w-4 h-4"
                />
                {pickLabel(opt, field.displayExtraColumn)}
              </label>
            );
          })}
        </div>
      );
      break;
    }
    case "checkbox":
      inputEl = (
        <label className="flex items-center gap-2 text-sm text-text cursor-pointer">
          <input id={id} type="checkbox" checked={!!value} onFocus={onFocus} onBlur={onBlur} onChange={(e) => onChange(e.target.checked)} className="accent-accent w-4 h-4" />
          {field.placeholder || field.label || ""}
        </label>
      );
      break;
    case "lookup":
      inputEl = (
        <LookupInput
          field={field}
          allValues={allValues}
          onResolved={(v) => onChange(v)}
        />
      );
      break;
    case "formula":
      inputEl = (
        <FormulaInput
          field={field}
          allValues={allValues}
          onResolved={(v) => onChange(v)}
        />
      );
      break;
    case "variable":
      inputEl = (
        <VariableInput
          field={field}
          allValues={allValues}
          onResolved={(v) => onChange(v)}
        />
      );
      break;
    case "steps":
      inputEl = (
        <StepsInput
          config={field.stepsConfig ?? {}}
          value={(value as string[] | undefined) ?? null}
          onChange={(arr) => onChange(arr)}
          onFocus={onFocus}
          onBlur={onBlur}
        />
      );
      break;
    case "attachment":
      inputEl = (
        <AttachmentInput
          value={(value as AttachmentItem[] | undefined) ?? []}
          config={field.attachmentConfig}
          onChange={(arr) => onChange(arr)}
          onAttachmentEvent={onAttachmentEvent}
        />
      );
      break;
    case "checklist":
      inputEl = (
        <ChecklistInput
          fieldKey={id}
          config={field.checklistConfig ?? { items: [] }}
          value={value as Record<string, boolean> | undefined}
          onChange={onChange}
          onFocus={onFocus}
          onBlur={onBlur}
        />
      );
      break;
    case "table_group":
      inputEl = (
        <TableGroupInput
          config={
            field.tableGroupConfig ?? { subFields: [], minRows: 0, maxRows: 50, defaultRows: 0, allowAddRemove: true }
          }
          value={value as Record<string, unknown>[] | undefined}
          onChange={onChange}
          onFocus={onFocus}
          onBlur={onBlur}
        />
      );
      break;
    case "approval":
      inputEl = (
        <ApprovalInput
          config={field.approvalConfig ?? { actions: ["approve", "reject"] }}
          value={value as { action?: string; comment?: string } | undefined}
          onChange={onChange}
          onFocus={onFocus}
          onBlur={onBlur}
        />
      );
      break;
    default:
      inputEl = (
        <input id={id} type="text" {...roProps} value={(value as string) ?? ""} placeholder={field.placeholder ?? ""} onFocus={onFocus} onBlur={onBlur} onChange={(e) => onChange(e.target.value)} />
      );
  }

  return (
    <div>
      {labelEl}
      {inputEl}
    </div>
  );
}

// ─── Steps — repeating text inputs in a grid ────────────────────────────────

function StepsInput({
  config,
  value,
  onChange,
  onFocus,
  onBlur,
}: {
  config: { defaultCount?: number; perRow?: number; itemPlaceholder?: string };
  value: string[] | null;
  onChange: (v: string[]) => void;
  onFocus: () => void;
  onBlur: () => void;
}) {
  const defaultCount = Math.max(1, config.defaultCount ?? 3);
  const perRow = Math.max(1, Math.min(6, config.perRow ?? 3));
  // First-time mount: seed `defaultCount` blanks if no value yet.
  useEffect(() => {
    if (!value) onChange(new Array(defaultCount).fill(""));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const items = value ?? new Array(defaultCount).fill("");
  const colClass =
    perRow === 1 ? "col-span-12"
      : perRow === 2 ? "col-span-12 sm:col-span-6"
      : perRow === 3 ? "col-span-12 sm:col-span-4"
      : perRow === 4 ? "col-span-12 sm:col-span-3"
      : "col-span-12 sm:col-span-2";
  const update = (i: number, s: string) => {
    const next = items.slice();
    next[i] = s;
    onChange(next);
  };
  const remove = (i: number) => onChange(items.filter((_, j) => j !== i));
  const add = () => onChange([...items, ""]);
  return (
    <div className="space-y-1.5" onFocus={onFocus} onBlur={onBlur}>
      <div className="grid grid-cols-12 gap-2">
        {items.map((item, i) => (
          <div key={i} className={`${colClass} flex items-center gap-1.5`}>
            <span className="text-[10px] text-text-muted shrink-0 w-4 text-right">{i + 1}.</span>
            <input
              type="text"
              value={item}
              placeholder={config.itemPlaceholder ?? `Step ${i + 1}`}
              onChange={(e) => update(i, e.target.value)}
              className="flex-1 text-sm bg-bg border border-border rounded px-2 py-1 text-text focus:outline-none focus:border-accent"
            />
            <button
              type="button"
              onClick={() => remove(i)}
              disabled={items.length <= 1}
              className="p-0.5 text-text-muted hover:text-danger disabled:opacity-30 disabled:cursor-not-allowed"
              title="Remove step"
            >
              <Trash2 size={12} />
            </button>
          </div>
        ))}
      </div>
      <button
        type="button"
        onClick={add}
        className="inline-flex items-center gap-1 text-[11px] text-accent hover:text-accent-hover"
      >
        <Plus size={11} /> Add step
      </button>
    </div>
  );
}

// ─── Variable field — visible chip; computes value into the form values bag ─

function VariableInput({ field, allValues, onResolved }: {
  field: FieldDef;
  allValues: Record<string, unknown>;
  onResolved: (v: unknown) => void;
}) {
  const cfg = field.variableConfig ?? { mode: "text" as const, value: "" };
  const isFormula = cfg.mode === "formula";
  const result = isFormula
    ? evalFormula(cfg.value ?? "", allValues)
    : { ok: true as const, value: 0 };
  const computed: unknown = isFormula
    ? (result.ok ? result.value : null)
    : (cfg.value ?? "");
  const current = allValues[field.key];
  useEffect(() => {
    if (computed !== current) onResolved(computed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [computed, current]);
  const display = isFormula
    ? (result.ok ? formatFormulaValue(result, {}) : `⚠ ${result.error}`)
    : String(cfg.value ?? "");
  return (
    <div className={`flex items-center gap-1.5 px-2.5 py-1.5 text-sm border rounded ${isFormula && !result.ok ? "bg-danger/5 border-danger/30 text-danger" : "bg-surface-2/40 border-border text-text-muted"}`}>
      {isFormula
        ? <Calculator size={11} className="opacity-70 shrink-0" />
        : <Database size={11} className="opacity-70 shrink-0" />}
      <span className="text-text">{display}</span>
    </div>
  );
}

// ─── Lookup field — live read-only value pulled from an OptionSource ─────────

function LookupInput({ field, allValues, onResolved }: {
  field: FieldDef;
  allValues: Record<string, unknown>;
  onResolved: (v: unknown) => void;
}) {
  const cfg = field.lookupConfig ?? {};
  const keyValue = cfg.keyFieldKey ? allValues[cfg.keyFieldKey] : undefined;
  const { data: rawOpts } = useResolvedOptions(cfg.optionSourceId);
  const opts = (rawOpts as Array<{ value: string; label: string; extra?: Record<string, unknown> }> | undefined) ?? null;
  const match = (keyValue !== undefined && keyValue !== null && keyValue !== "")
    ? opts?.find((o) => o.value === keyValue) ?? null
    : null;
  let display: unknown = "";
  if (match) {
    const col = cfg.column ?? "label";
    if (col === "value") display = match.value;
    else if (col === "label") display = match.label;
    else display = match.extra?.[col] ?? "";
  }

  // Persist the looked-up value into the form values bag so formulas / submit
  // can read it. Only when changed, to avoid render loops.
  const current = allValues[field.key];
  useEffect(() => {
    if (display !== current) onResolved(display);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [display, current]);

  return (
    <div className="flex items-center gap-1.5 px-2.5 py-1.5 text-sm bg-surface-2/40 border border-border rounded text-text-muted">
      <Database size={11} className="opacity-70 shrink-0" />
      {opts === null && cfg.optionSourceId
        ? <span className="italic">Loading…</span>
        : keyValue === undefined || keyValue === null || keyValue === ""
          ? <span className="italic">Pick {cfg.keyFieldKey ? `"${cfg.keyFieldKey}"` : "key field"} first</span>
          : !match
            ? <span className="italic">No match</span>
            : <span className="text-text">{String(display ?? "")}</span>}
    </div>
  );
}

// ─── Formula field — computed read-only value from sibling fields ────────────

function FormulaInput({ field, allValues, onResolved }: {
  field: FieldDef;
  allValues: Record<string, unknown>;
  onResolved: (v: unknown) => void;
}) {
  const cfg = field.formulaConfig ?? {};
  const expr = cfg.expression ?? "";
  const result = expr ? evalFormula(expr, allValues) : { ok: false as const, error: "No formula" };
  const numericValue = result.ok ? result.value : null;
  const display = formatFormulaValue(result, cfg);
  const current = allValues[field.key];
  useEffect(() => {
    if (numericValue !== current) onResolved(numericValue);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [numericValue, current]);

  return (
    <div className={`flex items-center gap-1.5 px-2.5 py-1.5 text-sm border rounded ${result.ok ? "bg-surface-2/40 border-border text-text" : "bg-danger/5 border-danger/30 text-danger"}`}>
      <Calculator size={11} className="opacity-70 shrink-0" />
      <span>{display}</span>
    </div>
  );
}

// ─── Special field renderers ─────────────────────────────────────────────────

function ChecklistInput({
  config,
  value,
  onChange,
  onFocus,
  onBlur,
}: {
  fieldKey: string;
  config: ChecklistConfig;
  value: Record<string, boolean> | undefined;
  onChange: (v: unknown) => void;
  onFocus: () => void;
  onBlur: () => void;
}) {
  const checked = value ?? {};
  const items = config.items ?? [];
  const total = items.filter((i) => i.mandatory).length;
  const done = items.filter((i) => i.mandatory && checked[i.label]).length;

  if (items.length === 0) {
    return <p className="text-xs text-text-muted italic">Checklist has no items defined.</p>;
  }

  const toggle = (label: string) => {
    onChange({ ...checked, [label]: !checked[label] });
  };

  return (
    <div className="grid grid-cols-12 gap-1" onFocus={onFocus} onBlur={onBlur}>
      {items.map((item, i) => {
        const isOn = !!checked[item.label];
        const colClass = widthToColClass(item.width ?? "full");
        return (
          <button
            key={i}
            type="button"
            onClick={() => toggle(item.label)}
            className={`${colClass} flex items-center gap-2 text-left px-2 py-1.5 rounded hover:bg-surface-2 text-sm`}
          >
            {isOn ? (
              <CheckSquare size={15} className="text-success flex-shrink-0" />
            ) : (
              <Square size={15} className="text-text-muted flex-shrink-0" />
            )}
            <span className={`${isOn ? "text-text-muted line-through" : "text-text"} flex-1`}>{item.label}</span>
            {item.mandatory && !isOn && (
              <span className="text-[9px] text-danger">Required</span>
            )}
            {item.owner && (
              <span className="text-[9px] text-text-muted" title={`Owner: ${item.owner}`}>
                {item.owner}
              </span>
            )}
          </button>
        );
      })}
      {config.blockSubmitUntilComplete && total > 0 && (
        <div className="text-[10px] text-text-muted mt-1 px-2">
          {done}/{total} mandatory items complete
        </div>
      )}
    </div>
  );
}

function TableGroupInput({
  config,
  value,
  onChange,
  onFocus,
  onBlur,
}: {
  config: TableGroupConfig;
  value: Record<string, unknown>[] | undefined;
  onChange: (v: unknown) => void;
  onFocus: () => void;
  onBlur: () => void;
}) {
  const sub = config.subFields ?? [];
  const rows: Record<string, unknown>[] =
    value ?? Array.from({ length: config.defaultRows ?? 0 }, () =>
      Object.fromEntries(sub.map((sf) => [sf.key, ""])),
    );

  if (sub.length === 0) {
    return <p className="text-xs text-text-muted italic">Table has no columns defined.</p>;
  }

  const updateRow = (rowIdx: number, colKey: string, v: unknown) => {
    onChange(rows.map((r, i) => (i === rowIdx ? { ...r, [colKey]: v } : r)));
  };
  const addRow = () => {
    if (rows.length >= (config.maxRows ?? 50)) return;
    onChange([...rows, Object.fromEntries(sub.map((sf) => [sf.key, ""]))]);
  };
  const removeRow = (idx: number) => {
    if (rows.length <= (config.minRows ?? 0)) return;
    onChange(rows.filter((_, i) => i !== idx));
  };

  const cellClass =
    "w-full text-xs bg-bg border border-border rounded px-1.5 py-1 text-text focus:outline-none focus:border-accent";

  return (
    <div className="border border-border rounded overflow-hidden" onFocus={onFocus} onBlur={onBlur}>
      <div className="overflow-x-auto">
        <table className="w-full text-xs">
          <thead>
            <tr className="bg-surface-2 border-b border-border">
              {sub.map((sf) => (
                <th
                  key={sf.key}
                  className="px-2 py-1.5 text-left font-medium text-text-muted whitespace-nowrap"
                >
                  {sf.label ?? sf.key}
                  {sf.required && <span className="text-danger ml-0.5">*</span>}
                </th>
              ))}
              {(config.allowAddRemove ?? true) && <th className="w-8" />}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, ri) => (
              <tr key={ri} className="border-b border-border last:border-0">
                {sub.map((sf) => (
                  <td key={sf.key} className="px-1 py-1">
                    {sf.type === "select" ? (
                      <select
                        value={String(row[sf.key] ?? "")}
                        onChange={(e) => updateRow(ri, sf.key, e.target.value)}
                        className={cellClass}
                      >
                        <option value="">—</option>
                        {(sf.options ?? []).map((o) => (
                          <option key={o} value={o}>
                            {o}
                          </option>
                        ))}
                      </select>
                    ) : sf.type === "checkbox" ? (
                      <input
                        type="checkbox"
                        checked={!!row[sf.key]}
                        onChange={(e) => updateRow(ri, sf.key, e.target.checked)}
                        className="accent-accent"
                      />
                    ) : (
                      <input
                        type={sf.type === "number" ? "number" : sf.type === "date" ? "date" : "text"}
                        value={String(row[sf.key] ?? "")}
                        onChange={(e) =>
                          updateRow(
                            ri,
                            sf.key,
                            sf.type === "number" ? (e.target.value === "" ? null : Number(e.target.value)) : e.target.value,
                          )
                        }
                        placeholder={sf.placeholder ?? ""}
                        className={cellClass}
                      />
                    )}
                  </td>
                ))}
                {(config.allowAddRemove ?? true) && (
                  <td className="px-1">
                    <button
                      type="button"
                      onClick={() => removeRow(ri)}
                      disabled={rows.length <= (config.minRows ?? 0)}
                      className="p-0.5 text-text-muted hover:text-danger disabled:opacity-30"
                    >
                      <Trash2 size={11} />
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {(config.allowAddRemove ?? true) && rows.length < (config.maxRows ?? 50) && (
        <button
          type="button"
          onClick={addRow}
          className="flex items-center gap-1 w-full px-2 py-1.5 text-[10px] text-accent hover:bg-surface-2 border-t border-border"
        >
          <Plus size={10} /> Add row ({rows.length}/{config.maxRows ?? 50})
        </button>
      )}
    </div>
  );
}

function ApprovalInput({
  config,
  value,
  onChange,
  onFocus,
  onBlur,
}: {
  config: ApprovalConfig;
  value: { action?: string; comment?: string } | undefined;
  onChange: (v: unknown) => void;
  onFocus: () => void;
  onBlur: () => void;
}) {
  const approval = value ?? {};
  const actions = config.actions ?? ["approve", "reject"];
  return (
    <div
      className="border border-warning/20 rounded p-3 bg-warning/5 space-y-2"
      onFocus={onFocus}
      onBlur={onBlur}
    >
      <div className="flex items-center gap-2">
        <Shield size={14} className="text-warning" />
        <span className="text-xs font-medium text-text">Approval</span>
        {approval.action && (
          <span
            className={`text-[10px] px-1.5 py-0.5 rounded font-medium ml-auto ${
              approval.action === "approve"
                ? "bg-success/10 text-success"
                : approval.action === "reject"
                ? "bg-danger/10 text-danger"
                : "bg-warning/10 text-warning"
            }`}
          >
            {approval.action === "approve"
              ? "Approved"
              : approval.action === "reject"
              ? "Rejected"
              : "Changes requested"}
          </span>
        )}
      </div>
      <textarea
        value={approval.comment ?? ""}
        onChange={(e) => onChange({ ...approval, comment: e.target.value })}
        placeholder="Comment (optional)…"
        rows={2}
        className="w-full px-2 py-1.5 text-xs bg-bg border border-border rounded text-text focus:outline-none focus:border-accent resize-none"
      />
      <div className="flex gap-2">
        {actions.includes("approve") && (
          <button
            type="button"
            onClick={() => onChange({ ...approval, action: "approve" })}
            className={`flex-1 px-2 py-1.5 text-xs rounded ${
              approval.action === "approve"
                ? "bg-success text-bg"
                : "bg-success/10 text-success hover:bg-success/20"
            }`}
          >
            Approve
          </button>
        )}
        {actions.includes("reject") && (
          <button
            type="button"
            onClick={() => onChange({ ...approval, action: "reject" })}
            className={`flex-1 px-2 py-1.5 text-xs rounded ${
              approval.action === "reject"
                ? "bg-danger text-white"
                : "bg-danger/10 text-danger hover:bg-danger/20"
            }`}
          >
            Reject
          </button>
        )}
        {actions.includes("request_changes") && (
          <button
            type="button"
            onClick={() => onChange({ ...approval, action: "request_changes" })}
            className={`flex-1 px-2 py-1.5 text-xs rounded ${
              approval.action === "request_changes"
                ? "bg-warning text-bg"
                : "bg-warning/10 text-warning hover:bg-warning/20"
            }`}
          >
            Request changes
          </button>
        )}
      </div>
    </div>
  );
}

// ─── Preview blocks (project_step + checklist) ────────────────

function ProjectStepPreview({ pt }: { pt?: ProcessTemplatePreview }) {
  if (!pt) {
    return (
      <p className="text-xs text-text-muted italic">
        Project step — process template not loaded yet.
      </p>
    );
  }
  return (
    <div className="space-y-2 text-xs">
      <p className="text-text-muted">
        When this stage activates, a project will be cloned from this template:
      </p>
      <div className="flex items-center gap-3 px-3 py-2 rounded border border-border bg-bg">
        <div className="flex-1 min-w-0">
          <div className="text-sm font-medium text-text">{pt.project.name}</div>
          <div className="flex items-center gap-3 mt-0.5 text-[11px] text-text-muted">
            <span
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px]"
              style={{
                backgroundColor: (pt.ownerTeam.color ?? "#7C6FF7") + "22",
                color: pt.ownerTeam.color ?? "#7C6FF7",
              }}
            >
              owner team: {pt.ownerTeam.name}
            </span>
            <span>responsible: {personName(pt.responsibleUser)}</span>
            <span>SLA {pt.slaHours}h</span>
          </div>
        </div>
      </div>
    </div>
  );
}

function ChecklistPreviewPanel({ cl }: { cl?: ChecklistPreview }) {
  if (!cl) {
    return (
      <p className="text-xs text-text-muted italic">
        Checklist — template not loaded yet.
      </p>
    );
  }
  // Sort items by parent + position so we render the tree in DFS order.
  const byParent = new Map<string | null, ChecklistItemPreview[]>();
  for (const it of cl.items) {
    const k = it.parentId ?? null;
    const arr = byParent.get(k) ?? [];
    arr.push(it);
    byParent.set(k, arr);
  }
  for (const arr of byParent.values()) arr.sort((a, b) => a.position - b.position);
  const titleById = new Map(cl.items.map((i) => [i.id, i.title]));
  const rendered: { it: ChecklistItemPreview; depth: number }[] = [];
  const walk = (parent: string | null, depth: number) => {
    const kids = byParent.get(parent) ?? [];
    for (const k of kids) {
      rendered.push({ it: k, depth });
      walk(k.id, depth + 1);
    }
  };
  walk(null, 0);

  return (
    <div className="space-y-2 text-xs">
      <p className="text-text-muted">
        When this stage activates, a checklist run will start with these {cl.items.length} item
        {cl.items.length === 1 ? "" : "s"}:
      </p>
      <div className="border border-border rounded bg-bg divide-y divide-border">
        {rendered.map(({ it, depth }) => (
          <div key={it.id} className="flex items-start gap-2 px-3 py-1.5" style={{ paddingLeft: 12 + depth * 18 }}>
            <div className="flex-1 min-w-0">
              <div className="text-sm text-text">{it.title}</div>
              <div className="flex flex-wrap items-center gap-2 mt-0.5 text-[10px] text-text-muted">
                {it.assignee && (
                  <span>assignee: <strong className="text-text">{personName(it.assignee)}</strong></span>
                )}
                {it.durationHours !== null && (
                  <span>duration: {it.durationHours}h</span>
                )}
                {it.outgoingDeps.length > 0 && (
                  <span>
                    after: {it.outgoingDeps.map((d) => titleById.get(d.dependsOnId) ?? "?").join(", ")}
                  </span>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
