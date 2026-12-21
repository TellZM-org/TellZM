"use client";

import { useWorkflowUsage, type WorkflowUsageView } from "../../hooks/useWorkflowUsage";

// The builder header's allowance meter (spec 080, T107): turned-on rules and runs this month
// against the plan. A `null` allowance is "Unlimited". It is read-only; the plan page changes it.

export function WorkflowUsageMeter({ workspaceId }: { workspaceId: string }) {
  const query = useWorkflowUsage(workspaceId);
  if (query.data === undefined) return null;
  const usage: WorkflowUsageView = query.data;
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-text-muted" aria-label="Workflow allowance">
      <Meter label="Turned-on rules" current={usage.rulesOn} allowance={usage.rulesAllowance} />
      <Meter label="Runs this month" current={usage.runsThisMonth} allowance={usage.runsAllowance} />
    </div>
  );
}

function Meter({ label, current, allowance }: { label: string; current: number; allowance: number | null }) {
  const over = allowance !== null && current >= allowance;
  const near = allowance !== null && !over && current >= allowance * 0.8;
  const tone = over ? "text-danger" : near ? "text-warning" : "text-text-muted";
  return (
    <span className={tone}>
      {label}: {current.toLocaleString("en-US")}
      {allowance !== null && ` / ${allowance.toLocaleString("en-US")}`}
    </span>
  );
}
