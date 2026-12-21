"use client";

import { CheckCircle2, Lock, User } from "lucide-react";
import { TaskCompletionForm } from "./TaskCompletionForm";

const TASK_TYPE_BADGES: Record<string, { label: string; color: string; bg: string }> = {
  DATA_COLLECTION: { label: "Data Collection", color: "#60A5FA", bg: "rgba(96,165,250,0.15)" },
  CONFIRMATION: { label: "Confirmation", color: "#FBBF24", bg: "rgba(251,191,36,0.15)" },
  APPROVAL: { label: "Approval", color: "#7C6FF7", bg: "rgba(124,111,247,0.15)" },
  VALIDATION: { label: "Validation", color: "#34D399", bg: "rgba(52,211,153,0.15)" },
  REVIEW: { label: "Review", color: "#22D3EE", bg: "rgba(34,211,238,0.15)" },
  CALCULATION: { label: "Calculation", color: "#FB923C", bg: "rgba(251,146,60,0.15)" },
};

type RunTask = {
  id: string;
  routineTaskId: string;
  isCompleted: boolean;
  completedAt: string | null;
  completedById: string | null;
  completionData?: unknown;
  completionStatus?: string;
  title: string;
};

type RoutineTask = {
  taskType: string;
  config: unknown;
  assigneeId: string | null;
  assignee?: { name: string | null };
};

type Props = {
  runTask: RunTask;
  routineTask: RoutineTask;
  isLocked: boolean;
  lockReason?: string;
  onComplete: (data: {
    completionData?: Record<string, unknown>;
    completionStatus: string;
  }) => void;
};

export function RoutineRunTaskCard({
  runTask,
  routineTask,
  isLocked,
  lockReason,
  onComplete,
}: Props) {
  const badge = TASK_TYPE_BADGES[routineTask.taskType] ?? {
    label: routineTask.taskType,
    color: "var(--color-text-muted)",
    bg: "rgba(136,136,132,0.15)",
  };

  const completionData = runTask.completionData as Record<string, unknown> | null | undefined;

  return (
    <div
      className={`border rounded-lg p-3 transition-colors ${
        runTask.isCompleted
          ? "border-success/30 bg-success/5"
          : isLocked
            ? "border-border bg-surface opacity-60"
            : "border-border bg-surface hover:border-accent/30"
      }`}
    >
      {/* Header */}
      <div className="flex items-center gap-2 mb-2">
        <span className="flex-1 text-sm font-medium text-text">
          {runTask.title}
        </span>
        <span
          className="px-1.5 py-0.5 text-[10px] font-medium rounded"
          style={{ color: badge.color, backgroundColor: badge.bg }}
        >
          {badge.label}
        </span>
        {routineTask.assignee && (
          <div className="flex items-center gap-1 text-[10px] text-text-muted">
            <User size={10} />
            <span>{routineTask.assignee.name ?? "Unassigned"}</span>
          </div>
        )}
      </div>

      {/* Status / Form */}
      {runTask.isCompleted ? (
        <div className="space-y-1.5">
          <div className="flex items-center gap-2">
            <CheckCircle2 size={14} className="text-success" />
            {runTask.completionStatus && (
              <span className="px-1.5 py-0.5 text-[10px] font-medium rounded bg-success/15 text-success capitalize">
                {runTask.completionStatus}
              </span>
            )}
            {runTask.completedAt && (
              <span className="text-[10px] text-text-muted">
                {new Date(runTask.completedAt).toLocaleString()}
              </span>
            )}
          </div>
          {completionData && <CompletionSummary status={runTask.completionStatus} data={completionData} />}
        </div>
      ) : isLocked ? (
        <div className="flex items-center gap-2 px-2 py-1.5 bg-bg border border-border rounded-md">
          <Lock size={12} className="text-text-muted" />
          <span className="text-xs text-text-muted">
            {lockReason ?? "Waiting for dependencies"}
          </span>
        </div>
      ) : (
        <TaskCompletionForm
          taskType={routineTask.taskType}
          config={routineTask.config as Record<string, unknown> | null}
          onComplete={onComplete}
        />
      )}
    </div>
  );
}

function CompletionSummary({
  status,
  data,
}: {
  status?: string;
  data: Record<string, unknown>;
}) {
  const parts: string[] = [];

  if (status === "approved" || status === "rejected") {
    const comment = typeof data.comment === "string" && data.comment ? data.comment : null;
    if (comment) {
      parts.push(`${status === "approved" ? "Approved" : "Rejected"} with comment: ${comment}`);
    }
  }

  if (status === "reviewed") {
    const comments = typeof data.comments === "string" && data.comments ? data.comments : null;
    if (comments) {
      parts.push(`Review: ${comments}`);
    }
  }

  if (status === "submitted" && typeof data === "object") {
    const entries = Object.entries(data).filter(
      ([, v]) => typeof v === "string" || typeof v === "number",
    );
    if (entries.length > 0) {
      parts.push(entries.map(([k, v]) => `${k}: ${String(v)}`).join(", "));
    }
  }

  if (status === "passed" || status === "failed") {
    const criteria = data.criteria;
    if (Array.isArray(criteria)) {
      const passed = criteria.filter((c) => typeof c === "object" && c !== null && "passed" in c && c.passed).length;
      parts.push(`${passed}/${criteria.length} criteria passed`);
    }
  }

  if (parts.length === 0) return null;

  return (
    <div className="px-2 py-1 bg-bg border border-border rounded text-[10px] text-text-muted">
      {parts.map((p, i) => (
        <p key={i}>{p}</p>
      ))}
    </div>
  );
}
