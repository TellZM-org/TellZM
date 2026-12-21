"use client";

/**
 * EdgeInspector — right-side property panel for the selected edge.
 *
 * Edits: kind (forward/back/skip), trigger, condition (via the existing
 * ConditionBuilder from Forms v2 — do not reinvent), invalidatesDownstream
 * (back-edges only).
 *
 * Available fields for the condition come from the SOURCE node's bound form —
 * fetched via useForm(node.formId).
 */

import { Trash2, AlertTriangle } from "lucide-react";
import { useForm } from "../../../hooks/useForms";
import { ConditionBuilder } from "../../forms/ConditionBuilder";
import type { SpecNode } from "./FormProcessEditor";
import type { SpecEdge } from "./FormProcessEditor";

type ValidationIssue = { path: string; code: string; message: string; severity: "error" | "warning" };

type Props = {
  edge: SpecEdge;
  edgeIdx: number;
  issues: ValidationIssue[];
  sourceNode: SpecNode | null;
  allNodes: SpecNode[];
  onUpdate: (patch: Partial<SpecEdge>) => void;
  onDelete: () => void;
};

const inp = "text-xs bg-bg border border-border rounded px-2 py-1 text-text focus:outline-none focus:border-accent w-full";
const lab = "text-[10px] uppercase tracking-wide text-text-muted block mb-1";

export function EdgeInspector({ edge, issues, sourceNode, allNodes, onUpdate, onDelete }: Props) {
  // Pull the source form to feed the condition builder its field options.
  const { data: sourceForm } = useForm(sourceNode?.formId);
  const availableFields = (((sourceForm as any)?.fields ?? []) as { key: string; label: string; type: string; options?: string[] }[])
    .map(f => ({ key: f.key, label: f.label || f.key, type: f.type, options: f.options }));

  return (
    <div className="p-4 space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-text">Edge</h3>
        <button
          type="button"
          onClick={onDelete}
          className="text-[10px] px-1.5 py-1 rounded border border-danger/30 text-danger hover:bg-danger/10 inline-flex items-center gap-1"
        >
          <Trash2 size={10} /> Delete
        </button>
      </div>

      {issues.length > 0 && (
        <div className="border border-danger/30 bg-danger/5 rounded-md p-2 space-y-1">
          {issues.map((i, idx) => (
            <div key={idx} className="text-[11px] text-danger flex items-start gap-1.5">
              <AlertTriangle size={11} className="shrink-0 mt-px" />
              <span>{i.message}</span>
            </div>
          ))}
        </div>
      )}

      <div className="bg-surface-2 border border-border rounded-md px-2 py-1.5 text-xs text-text">
        <span className="text-text-muted">{edge.fromRef}</span>
        <span className="mx-1.5 text-text-muted">→</span>
        <span className="text-text-muted">{edge.toRef}</span>
      </div>

      <div>
        <span className={lab}>Edge kind</span>
        <select value={edge.kind} onChange={e => onUpdate({ kind: e.target.value as SpecEdge["kind"] })} className={inp}>
          <option value="forward">forward — normal advance</option>
          <option value="skip">skip — mark target as skipped (then continue past it)</option>
          <option value="back">back — return to an earlier stage on rejection</option>
        </select>
      </div>

      <div>
        <span className={lab}>Trigger</span>
        <select value={edge.trigger} onChange={e => onUpdate({ trigger: e.target.value as SpecEdge["trigger"] })} className={inp}>
          <option value="on_submit">on_submit — when the source node is submitted</option>
          <option value="on_approve">on_approve — when an approval action fires</option>
          <option value="on_reject">on_reject — when a reject action fires (typical for back edges)</option>
          <option value="on_field_value">on_field_value — when a field changes (rarely used; needs explicit condition)</option>
        </select>
      </div>

      {edge.kind === "back" && (
        <div>
          <span className={lab}>Invalidates downstream nodes</span>
          <p className="text-[10px] text-text-muted mb-1">
            Comma-separated node refs. When this back-edge fires, those downstream nodes are marked stale (their previous submissions need revision).
          </p>
          <input
            type="text"
            value={(edge.invalidatesDownstream ?? []).join(", ")}
            onChange={e => onUpdate({
              invalidatesDownstream: e.target.value.split(",").map(s => s.trim()).filter(Boolean),
            })}
            className={inp}
            placeholder="stage_6_testing, stage_5_message"
          />
          <p className="text-[10px] text-text-muted mt-0.5">
            Available refs: {allNodes.map(n => n.ref).filter(r => r !== edge.fromRef).join(", ")}
          </p>
        </div>
      )}

      <div>
        <span className={lab}>Condition (optional)</span>
        {!sourceNode && (
          <p className="text-[10px] text-warning">Source node missing — can't show field picker.</p>
        )}
        {sourceNode && availableFields.length === 0 && (
          <p className="text-[10px] text-text-muted">Source form has no fields yet, or it hasn't loaded. Conditions reference fields from the source node's submission.</p>
        )}
        {sourceNode && availableFields.length > 0 && (
          <ConditionBuilder
            rule={edge.condition as any}
            onChange={(rule) => onUpdate({ condition: rule as any })}
            availableFields={availableFields}
            label={`Fire when…`}
            onClose={() => { /* inline; close is unused */ }}
          />
        )}
      </div>
    </div>
  );
}
