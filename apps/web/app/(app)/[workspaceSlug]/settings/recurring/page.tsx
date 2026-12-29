"use client";

import { notFound } from "next/navigation";
import { useState, use } from "react";
import { RefreshCw, Pause, Play, Trash2, Loader2 } from "lucide-react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useWorkspaces } from "../../../../../src/hooks/useWorkspace";
import { useWorkRights } from "../../../../../src/hooks/useWorkRights";
import { useToast } from "../../../../../src/components/ui/Toast";
import { api, errorText } from "../../../../../src/lib/api-client";
import { qk } from "../../../../../src/lib/queryKeys";
import { isFeatureHidden } from "../../../../../src/lib/hidden-features";

type RecurringRuleFromAPI = {
  id: string;
  frequency: string;
  interval: number;
  daysOfWeek: number[];
  dayOfMonth: number | null;
  monthOfYear: number | null;
  startDate: string;
  endDate: string | null;
  maxOccurrences: number | null;
  occurrenceCount: number;
  nextRunAt: string;
  timezone: string;
  createdAt: string;
  updatedAt: string;
  tasks: Array<{
    id: string;
    title: string;
    projectId: string;
    status: string;
    creatorId: string;
    assigneeId: string | null;
    parentTaskId: string | null;
  }>;
};

function formatFrequency(frequency: string, interval: number): string {
  const units: Record<string, string> = {
    DAILY: "day",
    WEEKLY: "week",
    BIWEEKLY: "2 weeks",
    MONTHLY: "month",
    QUARTERLY: "quarter",
    YEARLY: "year",
  };
  const unit = units[frequency] ?? frequency.toLowerCase();
  if (interval === 1) return `Every ${unit}`;
  return `Every ${interval} ${unit}s`;
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function RecurringSettingsPage(props: { params: Promise<{ workspaceSlug: string }> }) {
  const params = use(props.params);
  if (isFeatureHidden("recurring_tasks")) notFound();
  const queryClient = useQueryClient();
  const { data: workspaces, isLoading: wsLoading } = useWorkspaces();
  const workspace = workspaces?.find((w) => w.slug === params.workspaceSlug);
  const workspaceId = workspace?.id ?? "";

  const rights = useWorkRights(workspace?.id);
  const { toast } = useToast();
  const onError = (err: unknown) => toast("error", errorText(err, "The rule could not be changed."));

  const [showActiveOnly, setShowActiveOnly] = useState(false);

  const { data: rules, isLoading: rulesLoading } = useQuery({
    queryKey: qk.recurringRules(workspaceId),
    queryFn: () =>
      api.get<RecurringRuleFromAPI[]>(
        `/workspaces/${workspaceId}/recurring`,
      ),
    enabled: !!workspaceId,
  });

  const pauseMutation = useMutation({
    mutationFn: (taskId: string) =>
      api.post<{ paused: true }>(`/tasks/${taskId}/recurring/pause`),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: qk.recurringRules(workspaceId),
      });
    },
    onError,
  });

  const resumeMutation = useMutation({
    mutationFn: (taskId: string) =>
      api.post<unknown>(`/tasks/${taskId}/recurring/resume`),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: qk.recurringRules(workspaceId),
      });
    },
    onError,
  });

  const deleteMutation = useMutation({
    mutationFn: (taskId: string) =>
      api.delete<{ deleted: boolean }>(`/tasks/${taskId}/recurring`),
    onSuccess: () => {
      void queryClient.invalidateQueries({
        queryKey: qk.recurringRules(workspaceId),
      });
    },
    onError,
  });

  const isLoading = wsLoading || rulesLoading;

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="h-6 w-6 animate-spin text-[var(--color-text-muted)]" />
      </div>
    );
  }

  if (!workspace) {
    return (
      <div className="max-w-4xl mx-auto py-8 px-4 text-center text-sm text-[var(--color-text-muted)]">
        Workspace not found.
      </div>
    );
  }

  const ruleList = rules ?? [];

  // Since pause state is not stored in DB, we use nextRunAt as a heuristic:
  // a rule with nextRunAt far in the past might be paused, but we can't know for sure.
  // For now, we treat all rules as active in the display and let pause/resume toggle work through the API.
  const displayed = showActiveOnly
    ? ruleList.filter((r) => new Date(r.nextRunAt) > new Date())
    : ruleList;

  const handleTogglePause = (rule: RecurringRuleFromAPI) => {
    const taskId = rule.tasks[0]?.id;
    if (!taskId) return;

    const isPastDue = new Date(rule.nextRunAt) < new Date();
    if (isPastDue) {
      resumeMutation.mutate(taskId);
    } else {
      pauseMutation.mutate(taskId);
    }
  };

  const handleDelete = (rule: RecurringRuleFromAPI) => {
    const taskId = rule.tasks[0]?.id;
    if (!taskId) return;
    deleteMutation.mutate(taskId);
  };

  const isMutating =
    pauseMutation.isPending ||
    resumeMutation.isPending ||
    deleteMutation.isPending;

  return (
    <div className="max-w-4xl mx-auto py-8 px-4">
      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <div className="flex items-center gap-3">
          <RefreshCw
            className="h-5 w-5"
            style={{ color: "var(--color-accent)" }}
          />
          <h1
            className="text-xl font-semibold"
            style={{ color: "var(--color-text)" }}
          >
            Recurring Rules
          </h1>
        </div>

        <label className="flex items-center gap-2 cursor-pointer">
          <input
            type="checkbox"
            checked={showActiveOnly}
            onChange={(e) => setShowActiveOnly(e.target.checked)}
            className="accent-[var(--color-accent)]"
          />
          <span
            className="text-sm"
            style={{ color: "var(--color-text-muted)" }}
          >
            Upcoming only
          </span>
        </label>
      </div>

      {/* Table */}
      <div
        className="rounded-lg overflow-hidden"
        style={{
          backgroundColor: "var(--color-surface)",
          border: "1px solid var(--color-border)",
        }}
      >
        <table className="w-full">
          <thead>
            <tr style={{ borderBottom: "1px solid var(--color-border)" }}>
              {[
                "Task",
                "Frequency",
                "Next Run",
                "Occurrences",
                "Actions",
              ].map((header) => (
                <th
                  key={header}
                  className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wider"
                  style={{ color: "var(--color-text-muted)" }}
                >
                  {header}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {displayed.map((rule) => {
              const taskName =
                rule.tasks[0]?.title ?? "Unknown task";
              const isPastDue = new Date(rule.nextRunAt) < new Date();
              const mayChange = rule.tasks[0] === undefined || rights.mayEditTask(rule.tasks[0]).allowed;

              return (
                <tr
                  key={rule.id}
                  className="transition-colors"
                  style={{ borderBottom: "1px solid var(--color-border)" }}
                  onMouseEnter={(e) =>
                    (e.currentTarget.style.backgroundColor =
                      "var(--color-surface-2)")
                  }
                  onMouseLeave={(e) =>
                    (e.currentTarget.style.backgroundColor = "transparent")
                  }
                >
                  {/* Task name */}
                  <td className="px-4 py-3">
                    <span
                      className="text-sm font-medium"
                      style={{ color: "var(--color-text)" }}
                    >
                      {taskName}
                    </span>
                  </td>

                  {/* Frequency */}
                  <td className="px-4 py-3">
                    <span
                      className="text-sm"
                      style={{ color: "var(--color-text-muted)" }}
                    >
                      {formatFrequency(rule.frequency, rule.interval)}
                    </span>
                  </td>

                  {/* Next run */}
                  <td className="px-4 py-3">
                    <span
                      className="text-sm"
                      style={{ color: "var(--color-text-muted)" }}
                    >
                      {formatDate(rule.nextRunAt)}
                    </span>
                  </td>

                  {/* Occurrences */}
                  <td className="px-4 py-3">
                    <span
                      className="text-sm"
                      style={{ color: "var(--color-text-muted)" }}
                    >
                      {rule.occurrenceCount}
                      {rule.maxOccurrences
                        ? ` / ${rule.maxOccurrences}`
                        : ""}
                    </span>
                  </td>

                  {/* Actions */}
                  <td className="px-4 py-3">
                    {mayChange && <div className="flex items-center gap-1">
                      <button
                        type="button"
                        onClick={() => handleTogglePause(rule)}
                        disabled={isMutating || !rule.tasks[0]}
                        className="p-1.5 rounded-md transition-colors disabled:opacity-50"
                        style={{ color: "var(--color-text-muted)" }}
                        onMouseEnter={(e) =>
                          (e.currentTarget.style.color =
                            "var(--color-text)")
                        }
                        onMouseLeave={(e) =>
                          (e.currentTarget.style.color =
                            "var(--color-text-muted)")
                        }
                        title={isPastDue ? "Resume" : "Pause"}
                      >
                        {isPastDue ? (
                          <Play className="h-4 w-4" />
                        ) : (
                          <Pause className="h-4 w-4" />
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDelete(rule)}
                        disabled={isMutating || !rule.tasks[0]}
                        className="p-1.5 rounded-md transition-colors disabled:opacity-50"
                        style={{ color: "var(--color-text-muted)" }}
                        onMouseEnter={(e) =>
                          (e.currentTarget.style.color =
                            "var(--color-danger)")
                        }
                        onMouseLeave={(e) =>
                          (e.currentTarget.style.color =
                            "var(--color-text-muted)")
                        }
                        title="Delete"
                      >
                        <Trash2 className="h-4 w-4" />
                      </button>
                    </div>}
                  </td>
                </tr>
              );
            })}

            {displayed.length === 0 && (
              <tr>
                <td colSpan={5} className="px-4 py-12 text-center">
                  <span
                    className="text-sm"
                    style={{ color: "var(--color-text-muted)" }}
                  >
                    {showActiveOnly
                      ? "No upcoming recurring rules"
                      : "No recurring rules configured"}
                  </span>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {/* Summary */}
      <div
        className="mt-4 text-xs"
        style={{ color: "var(--color-text-muted)" }}
      >
        Showing {displayed.length} of {ruleList.length} rules
      </div>
    </div>
  );
}
