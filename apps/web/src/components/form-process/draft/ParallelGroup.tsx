"use client";

/**
 * ParallelGroup — visual wrapper for two or more parallel-branch StageSections.
 */
import { Split } from "lucide-react";
import type { ReactNode } from "react";

type Props = {
  label: string;
  children: ReactNode;
};

export function ParallelGroup({ label, children }: Props) {
  return (
    <div className="border-l-2 border-accent/40 pl-3 space-y-3">
      <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wider text-text-muted font-semibold">
        <Split size={12} />
        {label}
      </div>
      {children}
    </div>
  );
}
