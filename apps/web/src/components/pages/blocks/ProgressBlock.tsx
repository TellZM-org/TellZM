"use client";

import { useCallback } from "react";
import { Circle, CheckCircle2, Loader2, XCircle } from "lucide-react";

type Phase = {
  label: string;
  status: "pending" | "active" | "completed" | "blocked";
  description?: string;
};

type Content = { phases: Phase[] };

type Props = {
  block: { content: unknown; props: Record<string, unknown> };
  readOnly?: boolean;
  onUpdate: (content: unknown, props?: Record<string, unknown>) => void;
};

const STATUS_ORDER: Phase["status"][] = ["pending", "active", "completed", "blocked"];

export function ProgressBlock({ block, readOnly, onUpdate }: Props) {
  const content = block.content as Content;
  const phases = content?.phases ?? [];

  const cycleStatus = useCallback(
    (idx: number) => {
      if (readOnly) return;
      const updated = phases.map((p, i) => {
        if (i !== idx) return p;
        const next = STATUS_ORDER[(STATUS_ORDER.indexOf(p.status) + 1) % STATUS_ORDER.length];
        return { ...p, status: next };
      });
      onUpdate({ phases: updated });
    },
    [phases, readOnly, onUpdate],
  );

  const activePhase = phases.find((p) => p.status === "active");

  return (
    <div className="rounded-lg border border-border bg-surface p-4">
      <div className="flex items-center justify-between">
        {phases.map((phase, i) => (
          <div key={i} className="flex items-center flex-1 last:flex-initial">
            <div className="flex flex-col items-center gap-1.5">
              <button
                type="button"
                onClick={() => cycleStatus(i)}
                disabled={readOnly}
                className="relative flex-shrink-0 disabled:cursor-default"
              >
                {phase.status === "completed" && (
                  <CheckCircle2 className="w-7 h-7 text-success" />
                )}
                {phase.status === "active" && (
                  <Loader2 className="w-7 h-7 text-accent animate-pulse" />
                )}
                {phase.status === "blocked" && (
                  <XCircle className="w-7 h-7 text-danger" />
                )}
                {phase.status === "pending" && (
                  <Circle className="w-7 h-7 text-text-muted" />
                )}
              </button>
              <span className="text-xs text-text-muted text-center max-w-[80px] leading-tight">
                {phase.label}
              </span>
            </div>
            {i < phases.length - 1 && (
              <div
                className={`flex-1 h-px mx-2 mt-[-18px] ${
                  phase.status === "completed"
                    ? "bg-success"
                    : "border-t border-dashed border-text-muted"
                }`}
              />
            )}
          </div>
        ))}
      </div>
      {activePhase?.description && (
        <p className="mt-3 text-xs text-text-muted text-center">{activePhase.description}</p>
      )}
    </div>
  );
}
