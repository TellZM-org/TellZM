"use client";

import { useState } from "react";
import { Loader2, TrendingUp, TrendingDown, Minus, BarChart3 } from "lucide-react";
import { useRoutineMetrics } from "../../hooks/useRoutines";

type RoutineMetricsProps = {
  routineId: string;
};

const RANGES = ["7d", "30d", "90d"] as const;

const STATUS_COLORS: Record<string, { bg: string; text: string }> = {
  submitted: { bg: "bg-success/10", text: "text-success" },
  confirmed: { bg: "bg-success/10", text: "text-success" },
  completed: { bg: "bg-success/10", text: "text-success" },
  approved: { bg: "bg-success/10", text: "text-success" },
  rejected: { bg: "bg-danger/10", text: "text-danger" },
  flagged: { bg: "bg-warning/10", text: "text-warning" },
  skipped: { bg: "bg-surface-2", text: "text-text-muted" },
  pending: { bg: "bg-surface-2", text: "text-text-muted" },
  missed: { bg: "bg-danger/10", text: "text-danger" },
};

function getStatusColor(status: string) {
  return STATUS_COLORS[status] ?? { bg: "bg-surface-2", text: "text-text-muted" };
}

function getTrendIcon(values: number[]) {
  if (values.length < 2) return <Minus size={12} className="text-text-muted" />;
  const half = Math.floor(values.length / 2);
  const firstHalfAvg =
    values.slice(0, half).reduce((s, v) => s + v, 0) / half;
  const secondHalfAvg =
    values.slice(half).reduce((s, v) => s + v, 0) / (values.length - half);
  if (secondHalfAvg > firstHalfAvg * 1.05) {
    return <TrendingUp size={12} className="text-success" />;
  }
  if (secondHalfAvg < firstHalfAvg * 0.95) {
    return <TrendingDown size={12} className="text-danger" />;
  }
  return <Minus size={12} className="text-text-muted" />;
}

export function RoutineMetrics({ routineId }: RoutineMetricsProps) {
  const [range, setRange] = useState<string>("30d");
  const { data, isLoading, error } = useRoutineMetrics(routineId, range);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-8">
        <Loader2 size={20} className="animate-spin text-text-muted" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="text-center py-8">
        <p className="text-sm text-text-muted">Failed to load metrics</p>
      </div>
    );
  }

  if (data.tasks.length === 0) {
    return (
      <div className="text-center py-8">
        <BarChart3 size={24} className="mx-auto mb-2 text-text-muted/40" />
        <p className="text-sm text-text-muted">No steps to analyze</p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Range selector */}
      <div className="flex items-center gap-2">
        <span className="text-xs text-text-muted">Range:</span>
        {RANGES.map((r) => (
          <button
            key={r}
            type="button"
            onClick={() => setRange(r)}
            className={`px-3 py-1 text-xs rounded-md transition-colors ${
              range === r
                ? "bg-accent text-white"
                : "bg-surface-2 text-text-muted hover:text-text hover:bg-surface-2/80"
            }`}
          >
            {r}
          </button>
        ))}
      </div>

      {/* Task metric cards */}
      {data.tasks.map((task) => (
        <TaskMetricCard key={task.taskId} task={task} />
      ))}
    </div>
  );
}

type TaskMetric = {
  taskId: string;
  taskTitle: string;
  taskType: string;
  taskCreatedAt: string;
  runCount: number;
  submittedCount: number;
  missedCount: number;
  completionRate: number;
  missedRate: number;
  statusBreakdown: Record<string, number>;
  metrics: Record<
    string,
    {
      type: string;
      values?: number[];
      avg?: number;
      min?: number;
      max?: number;
      count?: number;
    }
  >;
  timeline: Array<{
    runId: string;
    date: string;
    status: string;
    data: Record<string, unknown> | null;
  }>;
};

function TaskMetricCard({ task }: { task: TaskMetric }) {
  const statusEntries = Object.entries(task.statusBreakdown);
  const numericMetrics = Object.entries(task.metrics).filter(
    ([, m]) => m.type === "number" && m.values && m.values.length > 0,
  );
  const textMetrics = Object.entries(task.metrics).filter(
    ([, m]) => m.type !== "number",
  );

  return (
    <div className="rounded-lg border border-border bg-surface p-4 space-y-3">
      {/* Header */}
      <div className="flex items-center gap-2">
        <h3 className="text-sm font-medium text-text flex-1 truncate">
          {task.taskTitle}
        </h3>
        <span className="text-[10px] text-accent bg-accent/10 px-1.5 py-0.5 rounded flex-shrink-0">
          {task.taskType.replace(/_/g, " ")}
        </span>
        <span className="text-[10px] text-text-muted">
          {task.runCount} runs
        </span>
      </div>
      <div className="text-[10px] text-text-muted -mt-2">
        Tracking since {new Date(task.taskCreatedAt).toLocaleDateString()}
      </div>

      {/* Completion rate */}
      <div>
        <div className="flex items-center justify-between mb-1">
          <span className="text-xs text-text-muted">Completion Rate</span>
          <span className="text-xs font-medium text-text">
            {task.completionRate}%
          </span>
        </div>
        <div className="h-1.5 bg-bg rounded-full overflow-hidden">
          <div
            className={`h-full rounded-full transition-all duration-300 ${
              task.completionRate >= 80
                ? "bg-success"
                : task.completionRate >= 50
                  ? "bg-warning"
                  : "bg-danger"
            }`}
            style={{ width: `${task.completionRate}%` }}
          />
        </div>

        {/* Missed stats */}
        {task.missedCount > 0 && (
          <div className="flex items-center justify-between mt-1">
            <span className="text-[10px] text-danger">
              {task.missedCount} missed ({task.missedRate}%)
            </span>
            <span className="text-[10px] text-text-muted">
              {task.submittedCount} submitted of {task.runCount} runs
            </span>
          </div>
        )}
      </div>

      {/* Status breakdown pills */}
      {statusEntries.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {statusEntries.map(([status, count]) => {
            const colors = getStatusColor(status);
            return (
              <span
                key={status}
                className={`inline-flex items-center gap-1 px-2 py-0.5 text-[10px] font-medium rounded-full ${colors.bg} ${colors.text}`}
              >
                {status}
                <span className="opacity-70">{count}</span>
              </span>
            );
          })}
        </div>
      )}

      {/* Numeric metric stat cards + bar charts */}
      {numericMetrics.map(([fieldName, metric]) => (
        <div key={fieldName} className="space-y-2">
          {/* Stat row */}
          <div className="flex items-center gap-3">
            <span className="text-xs text-text-muted capitalize flex-shrink-0">
              {fieldName.replace(/_/g, " ")}
            </span>
            <div className="flex items-center gap-3 ml-auto">
              <StatBadge label="Avg" value={metric.avg} />
              <StatBadge label="Min" value={metric.min} />
              <StatBadge label="Max" value={metric.max} />
              {metric.values && getTrendIcon(metric.values)}
            </div>
          </div>

          {/* Bar chart */}
          {metric.values && metric.values.length > 0 && (
            <MetricBarChart values={metric.values} />
          )}
        </div>
      ))}

      {/* Text metric counts */}
      {textMetrics.length > 0 && (
        <div className="flex flex-wrap gap-3">
          {textMetrics.map(([fieldName, metric]) => (
            <div key={fieldName} className="text-xs">
              <span className="text-text-muted capitalize">
                {fieldName.replace(/_/g, " ")}:
              </span>{" "}
              <span className="text-text font-medium">
                {metric.count ?? 0} entries
              </span>
            </div>
          ))}
        </div>
      )}

      {/* Timeline dots */}
      {task.timeline.length > 0 && (
        <div>
          <span className="text-[10px] text-text-muted uppercase tracking-wider block mb-1.5">
            Timeline
          </span>
          <div className="flex gap-[3px] flex-wrap">
            {task.timeline.map((entry) => {
              let dotColor = "bg-border"; // pending
              if (
                entry.status === "completed" ||
                entry.status === "submitted" ||
                entry.status === "confirmed" ||
                entry.status === "approved"
              ) {
                dotColor = "bg-success";
              } else if (
                entry.status === "rejected" ||
                entry.status === "flagged"
              ) {
                dotColor = "bg-danger";
              } else if (entry.status === "skipped") {
                dotColor = "bg-warning";
              }

              return (
                <div
                  key={entry.runId}
                  className={`w-2.5 h-2.5 rounded-full ${dotColor} flex-shrink-0`}
                  title={`${new Date(entry.date).toLocaleDateString()} - ${entry.status}`}
                />
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function StatBadge({
  label,
  value,
}: {
  label: string;
  value: number | undefined;
}) {
  if (value === undefined) return null;
  return (
    <div className="text-[10px]">
      <span className="text-text-muted">{label}</span>{" "}
      <span className="text-text font-medium">
        {typeof value === "number" && !Number.isInteger(value)
          ? value.toFixed(1)
          : value}
      </span>
    </div>
  );
}

function MetricBarChart({ values }: { values: number[] }) {
  const maxVal = Math.max(...values, 1);
  const chartHeight = 60;

  return (
    <div
      className="flex items-end gap-[2px]"
      style={{ height: chartHeight }}
    >
      {values.map((val, i) => {
        const barHeight = Math.max(Math.round((val / maxVal) * (chartHeight - 8)), 2);
        return (
          <div
            key={i}
            className="flex-1 flex flex-col items-center justify-end"
          >
            <div
              className="w-full rounded-t bg-accent/70 hover:bg-accent transition-colors min-w-[3px]"
              style={{ height: barHeight }}
              title={String(val)}
            />
          </div>
        );
      })}
    </div>
  );
}
