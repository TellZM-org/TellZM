"use client";

/**
 * ActionButtonCard — placed-button visual on the editor canvas. Feature 054.
 *
 * Lists configured actions per stage with delete controls. Used as a panel
 * inside the editor (not a draggable canvas widget — that's deferred until
 * the dnd-on-ReactFlow surface is built out).
 */

import { ArrowRight, ArrowLeft, X, CheckCircle, AlertOctagon, Trash2 } from "lucide-react";
import type { FormProcessActionType, StageActionDef } from "@axon/shared-types";

const META: Record<FormProcessActionType, { label: string; icon: typeof ArrowRight; tone: string }> = {
  request: { label: "Request", icon: ArrowRight, tone: "bg-info/10 text-info border-info/30" },
  review: { label: "Review", icon: ArrowLeft, tone: "bg-warning/10 text-warning border-warning/30" },
  cancel: { label: "Cancel", icon: X, tone: "bg-text-muted/10 text-text-muted border-border" },
  reject: { label: "Reject", icon: AlertOctagon, tone: "bg-danger/10 text-danger border-danger/30" },
  complete: { label: "Complete", icon: CheckCircle, tone: "bg-success/10 text-success border-success/30" },
};

type StageOption = { ref: string; label: string };

type Props = {
  actions: StageActionDef[];
  stages: StageOption[];
  onDelete: (id: string) => void;
};

export function ActionButtonCard({ actions, stages, onDelete }: Props) {
  if (actions.length === 0) {
    return (
      <div className="border border-border rounded-lg bg-surface p-4 text-center">
        <p className="text-xs text-text-muted">
          No action buttons placed yet. Pick one from the palette to add it.
        </p>
      </div>
    );
  }

  const labelFor = (ref?: string) =>
    ref ? stages.find((s) => s.ref === ref)?.label ?? ref : "—";

  // Group by source stage
  const bySource = new Map<string, StageActionDef[]>();
  for (const a of actions) {
    if (!bySource.has(a.sourceStageRef)) bySource.set(a.sourceStageRef, []);
    bySource.get(a.sourceStageRef)!.push(a);
  }

  return (
    <div className="space-y-3">
      {Array.from(bySource.entries()).map(([sourceRef, group]) => (
        <div key={sourceRef} className="border border-border rounded-lg bg-surface overflow-hidden">
          <div className="px-3 py-1.5 border-b border-border bg-surface-2 text-[11px] uppercase tracking-wider text-text-muted">
            {labelFor(sourceRef)} <code className="text-[10px]">({sourceRef})</code>
          </div>
          <ul className="divide-y divide-border">
            {group.sort((a, b) => a.position - b.position).map((a) => {
              const m = META[a.actionType];
              const Icon = m.icon;
              return (
                <li key={a.id} className="flex items-center gap-2 px-3 py-2">
                  <span className={`inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] rounded border ${m.tone}`}>
                    <Icon size={10} />
                    {m.label}
                  </span>
                  <span className="text-xs text-text flex-1 truncate">
                    {a.label || m.label}
                    {a.targetStageRef && (
                      <span className="text-text-muted ml-1.5">→ {labelFor(a.targetStageRef)}</span>
                    )}
                  </span>
                  <button
                    type="button"
                    onClick={() => onDelete(a.id)}
                    className="text-text-muted hover:text-danger"
                    title="Remove this action"
                  >
                    <Trash2 size={12} />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </div>
  );
}
