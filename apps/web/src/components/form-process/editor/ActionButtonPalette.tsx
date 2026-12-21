"use client";

/**
 * ActionButtonPalette — fixed-position card listing 5 action button types
 * the author can drop into between-stage gaps. Feature 054 (US1+).
 *
 * For the initial surface (no full canvas DnD on ReactFlow), each item is a
 * click-to-add button that calls onPick(actionType). The parent (the editor)
 * shows a modal asking which stage the action attaches to.
 */

import { ArrowRight, ArrowLeft, X, CheckCircle, AlertOctagon } from "lucide-react";
import type { FormProcessActionType } from "@axon/shared-types";

type Props = {
  onPick: (actionType: FormProcessActionType) => void;
  disabled?: boolean;
};

const META: Record<FormProcessActionType, { label: string; icon: typeof ArrowRight; tone: string }> = {
  request: { label: "Request", icon: ArrowRight, tone: "text-info" },
  review: { label: "Review", icon: ArrowLeft, tone: "text-warning" },
  cancel: { label: "Cancel", icon: X, tone: "text-text-muted" },
  reject: { label: "Reject", icon: AlertOctagon, tone: "text-danger" },
  complete: { label: "Complete", icon: CheckCircle, tone: "text-success" },
};

export function ActionButtonPalette({ onPick, disabled }: Props) {
  return (
    <div className="border border-border rounded-lg bg-surface p-3 space-y-2">
      <h3 className="text-[11px] font-semibold uppercase tracking-wider text-text-muted">
        Action buttons
      </h3>
      <p className="text-[10px] text-text-muted leading-relaxed">
        Place transitions on stages. Request/Review go between stages; Cancel,
        Reject, and Complete attach to one stage.
      </p>
      <div className="grid grid-cols-1 gap-1.5">
        {(Object.keys(META) as FormProcessActionType[]).map((type) => {
          const m = META[type];
          const Icon = m.icon;
          return (
            <button
              key={type}
              type="button"
              onClick={() => onPick(type)}
              disabled={disabled}
              className="flex items-center gap-2 px-2.5 py-1.5 text-xs border border-border rounded text-text hover:border-accent/40 hover:bg-surface-2 disabled:opacity-40 disabled:cursor-not-allowed"
            >
              <Icon size={12} className={m.tone} />
              <span>{m.label}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}
