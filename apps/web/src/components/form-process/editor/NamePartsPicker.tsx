"use client";

/**
 * NamePartsPicker — author UI for structured per-template instance-naming.
 *
 * Companion to the legacy `nameTemplate` string input. When `value.parts.length > 0`,
 * the structured config is what the engine uses; the legacy input is grayed out.
 * Clearing the parts to [] returns control to the legacy input.
 *
 * UX:
 *   ┌───────────────────────────────────────────────┐
 *   │ ☑ Prepend template name                       │
 *   │ ─────────────────────────────────────────────│
 *   │ [trigger ▾] [field_name ▾]            [trash] │
 *   │ [stage   ▾] [review ▾] [verdict ▾]   [trash]  │
 *   │ [project ▾] [name ▾]                  [trash] │
 *   │ + Add row                                     │
 *   │ ─────────────────────────────────────────────│
 *   │ Preview: Holiday Promo — Beauty — Approved    │
 *   └───────────────────────────────────────────────┘
 */

import { useMemo } from "react";
import { Plus, Trash2, AlertTriangle } from "lucide-react";
import type { NamePart, NameTemplateConfig } from "@axon/shared-types";

const inp = "text-xs bg-bg border border-border rounded px-2 py-1 text-text focus:outline-none focus:border-accent";
const inpFull = `${inp} w-full`;

export type StageOption = {
  /** Node ref (NamePart.stageId). */
  id: string;
  /** Human label for the select. */
  label: string;
  /** Field keys on the stage's form. */
  fieldKeys: string[];
};

type Props = {
  value: NameTemplateConfig | null;
  templateName: string;
  /** Trigger form field keys for source="trigger". */
  triggerFormFieldKeys: string[];
  /** Other stages (non-trigger) — for source="stage". */
  stages: StageOption[];
  /** Items from the template's checklist nodes — for source="checklist".
   *  itemKey stored on the NamePart is the ProcessChecklistItem.id (stable
   *  under renames). The `title` is the human label rendered in the picker;
   *  `checklistName` disambiguates when multiple checklist nodes are present. */
  checklistItems: { id: string; title: string; checklistName?: string }[];
  /** Count of checklist nodes in the template (used to distinguish "no checklist
   *  node configured" from "checklist nodes exist but have no items yet" in
   *  the empty-state copy). When omitted, falls back to checklistItems.length. */
  checklistNodeCount?: number;
  /** Optional sample row for the live preview (defaults to dummy values). */
  triggerSample?: Record<string, unknown>;
  onChange: (next: NameTemplateConfig | null) => void;
};

// ─── Empty-state ────────────────────────────────────────────────

const EMPTY_CONFIG: NameTemplateConfig = { prependTemplateName: false, parts: [] };

// Default new part = trigger source with the first available field key.
function defaultPart(triggerFormFieldKeys: string[]): NamePart {
  const first = triggerFormFieldKeys[0] ?? "";
  return { source: "trigger", fieldKey: first };
}

// ─── Local preview renderer (mirrors lib/name-template.ts logic) ─

function previewValue(part: NamePart, ctx: {
  trigger: Record<string, unknown>;
  stages: Record<string, Record<string, unknown>>;
  project: { name?: string; slug?: string };
  checklist: Record<string, unknown>;
}): string {
  let val: unknown;
  if (part.source === "trigger") val = ctx.trigger[part.fieldKey];
  else if (part.source === "stage") val = ctx.stages[part.stageId]?.[part.fieldKey];
  else if (part.source === "project") val = ctx.project[part.field];
  else if (part.source === "checklist") val = ctx.checklist[part.itemKey];
  if (val === null || val === undefined) return "";
  if (typeof val === "string") return val;
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  return JSON.stringify(val);
}

function renderPreview(
  cfg: NameTemplateConfig,
  templateName: string,
  sample: Record<string, unknown>,
  checklistItems: { id: string; title: string; checklistName?: string }[],
): string {
  // Synthesize plausible stage / project / checklist values so the preview
  // looks like a finished instance, not a half-empty one.
  const stages: Record<string, Record<string, unknown>> = {};
  for (const p of cfg.parts) {
    if (p.source === "stage") {
      if (!stages[p.stageId]) stages[p.stageId] = {};
      stages[p.stageId]![p.fieldKey] = `<${p.fieldKey}>`;
    }
  }
  const project = { name: "<project name>", slug: "<project-slug>" };
  // Checklist parts are stored by id (stable under renames). The picker
  // displays the title; the preview should mirror that — look up the title
  // by id and show "<title>", falling back to "<id>" only if the id is
  // unresolved (stale ref / item just deleted).
  const checklist: Record<string, unknown> = {};
  for (const p of cfg.parts) {
    if (p.source === "checklist") {
      const item = checklistItems.find((c) => c.id === p.itemKey);
      checklist[p.itemKey] = item ? `<${item.title}>` : `<${p.itemKey}>`;
    }
  }
  const parts: string[] = [];
  if (cfg.prependTemplateName && templateName.trim()) parts.push(templateName.trim());
  for (const p of cfg.parts) {
    const v = previewValue(p, { trigger: sample, stages, project, checklist }).trim();
    if (v.length > 0) parts.push(v);
  }
  const sep = (typeof cfg.separator === "string" && cfg.separator.length > 0) ? cfg.separator : " — ";
  return parts.join(sep);
}

// ─── Component ──────────────────────────────────────────────────

export function NamePartsPicker({
  value,
  templateName,
  triggerFormFieldKeys,
  stages,
  checklistItems,
  checklistNodeCount,
  triggerSample,
  onChange,
}: Props) {
  // Use empty config when value is null so all the controls render. The picker
  // emits null back to the parent only if both `parts` is empty AND
  // `prependTemplateName` is false — that's the "no structured naming" state.
  const cfg = value ?? EMPTY_CONFIG;

  const sample = useMemo(() => {
    // Synthesize a sample for the live preview when the parent hasn't passed
    // one in. Uses each known trigger key with a "<key>" placeholder so the
    // author can immediately see how the join lays out.
    if (triggerSample) return triggerSample;
    const out: Record<string, unknown> = {};
    for (const k of triggerFormFieldKeys) out[k] = `<${k}>`;
    return out;
  }, [triggerSample, triggerFormFieldKeys]);

  const preview = renderPreview(cfg, templateName, sample, checklistItems);
  const hasStages = stages.length > 0;
  // Distinguish three states:
  //   1. No checklist nodes at all → hint "add a checklist node …"
  //   2. Checklist nodes exist but no items yet → hint "add items …"
  //   3. Items available → no hint
  const resolvedNodeCount = typeof checklistNodeCount === "number" ? checklistNodeCount : checklistItems.length;
  const hasChecklistNodes = resolvedNodeCount > 0;
  const hasChecklistItems = checklistItems.length > 0;
  const hasChecklist = hasChecklistItems;

  function commit(next: NameTemplateConfig) {
    // Emit null when the author has effectively cleared the structured config.
    // Engine sees that as "fall back to nameTemplate" — what the user expects.
    if (!next.prependTemplateName && next.parts.length === 0) {
      onChange(null);
      return;
    }
    onChange(next);
  }

  function setPrepend(b: boolean) {
    commit({ ...cfg, prependTemplateName: b });
  }

  function addRow() {
    commit({ ...cfg, parts: [...cfg.parts, defaultPart(triggerFormFieldKeys)] });
  }

  function removeRow(idx: number) {
    commit({ ...cfg, parts: cfg.parts.filter((_, i) => i !== idx) });
  }

  function updateRow(idx: number, next: NamePart) {
    commit({ ...cfg, parts: cfg.parts.map((p, i) => (i === idx ? next : p)) });
  }

  function changeSource(idx: number, source: NamePart["source"]) {
    let next: NamePart;
    if (source === "trigger") next = { source, fieldKey: triggerFormFieldKeys[0] ?? "" };
    else if (source === "stage") {
      const first = stages[0];
      next = { source, stageId: first?.id ?? "", fieldKey: first?.fieldKeys[0] ?? "" };
    } else if (source === "project") next = { source, field: "name" };
    else next = { source: "checklist", itemKey: checklistItems[0]?.id ?? "" };
    updateRow(idx, next);
  }

  return (
    <div className="space-y-3">
      {/* Prepend template name */}
      <label className="flex items-center gap-2 text-xs text-text cursor-pointer select-none">
        <input
          type="checkbox"
          checked={!!cfg.prependTemplateName}
          onChange={(e) => setPrepend(e.target.checked)}
          className="accent-accent"
        />
        Prepend template name
      </label>

      {/* Rows */}
      <div className="space-y-2">
        {cfg.parts.length === 0 && (
          <div className="text-[11px] text-text-muted italic">
            No parts configured. Click <span className="text-text">+ Add row</span> below to compose the instance
            name from trigger, stage, project, or checklist values.
          </div>
        )}
        {cfg.parts.map((p, idx) => (
          <NamePartRow
            key={idx}
            idx={idx}
            part={p}
            triggerFormFieldKeys={triggerFormFieldKeys}
            stages={stages}
            checklistItems={checklistItems}
            onChange={(next) => updateRow(idx, next)}
            onChangeSource={(source) => changeSource(idx, source)}
            onRemove={() => removeRow(idx)}
          />
        ))}
      </div>

      <button
        type="button"
        onClick={addRow}
        className="text-xs inline-flex items-center gap-1 px-2 py-1 rounded border border-border bg-surface-2 hover:bg-surface text-text"
      >
        <Plus size={12} /> Add row
      </button>

      {/* Live preview */}
      <div className="pt-2 border-t border-border">
        <div className="text-[10px] uppercase tracking-wide text-text-muted mb-1">Preview</div>
        <div className="text-xs text-text bg-bg border border-border rounded px-2 py-1.5 font-mono break-words min-h-[28px]">
          {preview.length > 0 ? preview : <span className="text-text-muted italic">(empty — engine will fall back to the legacy name template)</span>}
        </div>
        <div className="text-[10px] text-text-muted mt-1">
          Stage/project/checklist values render as placeholders until an instance fills them in.
        </div>
      </div>

      {/* Availability hints */}
      {(!hasStages || !hasChecklist) && (
        <div className="text-[10px] text-text-muted flex items-start gap-1">
          <AlertTriangle size={10} className="shrink-0 mt-px" />
          <span>
            {!hasStages && <>No non-trigger stages yet — add stages with forms to use the <span className="text-text">stage</span> source. </>}
            {!hasChecklist && !hasChecklistNodes && (
              <>No checklist nodes yet — add a checklist node to use the <span className="text-text">checklist</span> source.</>
            )}
            {!hasChecklist && hasChecklistNodes && (
              <>Checklist nodes have no items yet — add items to the underlying checklist template to enable this source.</>
            )}
          </span>
        </div>
      )}
    </div>
  );
}

// ─── Row component ──────────────────────────────────────────────

type RowProps = {
  idx: number;
  part: NamePart;
  triggerFormFieldKeys: string[];
  stages: StageOption[];
  checklistItems: { id: string; title: string; checklistName?: string }[];
  onChange: (next: NamePart) => void;
  onChangeSource: (source: NamePart["source"]) => void;
  onRemove: () => void;
};

function NamePartRow({ idx, part, triggerFormFieldKeys, stages, checklistItems, onChange, onChangeSource, onRemove }: RowProps) {
  return (
    <div className="flex items-center gap-1.5">
      <span className="text-[10px] text-text-muted w-4 shrink-0 text-right">{idx + 1}.</span>
      {/* Source select */}
      <select
        className={`${inp} flex-none w-[92px]`}
        value={part.source}
        onChange={(e) => onChangeSource(e.target.value as NamePart["source"])}
      >
        <option value="trigger">trigger</option>
        <option value="stage">stage</option>
        <option value="project">project</option>
        <option value="checklist">checklist</option>
      </select>

      {/* Context-aware second/third selects */}
      {part.source === "trigger" && (
        <select
          className={`${inp} flex-1 min-w-0`}
          value={part.fieldKey}
          onChange={(e) => onChange({ ...part, fieldKey: e.target.value })}
        >
          {triggerFormFieldKeys.length === 0 && <option value="">(no fields)</option>}
          {triggerFormFieldKeys.map((k) => (
            <option key={k} value={k}>{k}</option>
          ))}
        </select>
      )}

      {part.source === "stage" && (() => {
        const stage = stages.find((s) => s.id === part.stageId);
        return (
          <>
            <select
              className={`${inp} flex-1 min-w-0`}
              value={part.stageId}
              onChange={(e) => {
                const sid = e.target.value;
                const s = stages.find((x) => x.id === sid);
                onChange({ source: "stage", stageId: sid, fieldKey: s?.fieldKeys[0] ?? "" });
              }}
            >
              {stages.length === 0 && <option value="">(no stages)</option>}
              {stages.map((s) => (
                <option key={s.id} value={s.id}>{s.label}</option>
              ))}
            </select>
            <select
              className={`${inp} flex-1 min-w-0`}
              value={part.fieldKey}
              onChange={(e) => onChange({ ...part, fieldKey: e.target.value })}
              disabled={!stage}
            >
              {(stage?.fieldKeys ?? []).length === 0 && <option value="">(no fields)</option>}
              {stage?.fieldKeys.map((k) => (
                <option key={k} value={k}>{k}</option>
              ))}
            </select>
          </>
        );
      })()}

      {part.source === "project" && (
        <select
          className={`${inp} flex-1 min-w-0`}
          value={part.field}
          onChange={(e) => onChange({ source: "project", field: e.target.value as "name" | "slug" })}
        >
          <option value="name">name</option>
          <option value="slug">slug</option>
        </select>
      )}

      {part.source === "checklist" && (
        <select
          className={`${inp} flex-1 min-w-0`}
          value={part.itemKey}
          onChange={(e) => onChange({ source: "checklist", itemKey: e.target.value })}
        >
          <option value="">Select item…</option>
          {checklistItems.map((item) => (
            <option key={item.id} value={item.id}>
              {item.checklistName ? `${item.checklistName} / ${item.title}` : item.title}
            </option>
          ))}
        </select>
      )}

      <button
        type="button"
        onClick={onRemove}
        className="shrink-0 p-1 text-text-muted hover:text-danger hover:bg-danger/10 rounded"
        title="Remove this part"
      >
        <Trash2 size={12} />
      </button>
    </div>
  );
}

// Suppress unused export-prefixed helper warnings while keeping the type
// declaration co-located. `inpFull` is exported because future row variants
// (date pickers, etc.) want the same shape.
export const __INTERNAL_STYLES = { inp, inpFull };
