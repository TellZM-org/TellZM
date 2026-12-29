"use client";

import { useState, useMemo, useCallback, useEffect } from "react";
import { Check, Circle, Clock, RefreshCw, ChevronDown, ChevronRight, CheckCircle, AlertTriangle, SkipForward } from "lucide-react";
import { useParams } from "next/navigation";
import { useStepRefusal } from "../../../hooks/useRoutines";
import { useWorkspaceBySlug } from "../../../hooks/useWorkspace";
import { api, errorText } from "../../../lib/api-client";
import { apiPath } from "../../../lib/api-path";

type RunTask = {
  id: string;
  routineTaskId: string;
  isCompleted: boolean;
  completedAt?: string | null;
  completedById?: string | null;
  completedBy?: { id: string; name: string } | null;
};

type Run = {
  id: string;
  routineId: string;
  status: string;
  scheduledAt: string;
  runTasks: RunTask[];
  progress: { total: number; completed: number };
};

type RoutineTask = { id: string; title: string; description?: unknown; sortOrder: number; assigneeId?: string | null };

type RoutineInfo = {
  id: string;
  name: string;
  creatorId: string | undefined;
  frequency: string;
  priority: string;
  isActive: boolean;
  nextRunAt?: string | null;
  timezone?: string;
  tasks: RoutineTask[];
  participants: { user: { id: string; name: string; email: string } }[];
  currentRun?: Run | null;
};

type Props = {
  records: unknown[];
  routine: unknown;
  aggregations: Record<string, unknown>;
  editMode?: string;
  layout?: string;
};

const STATUS_COLORS: Record<string, string> = {
  PENDING: "text-text-muted", IN_PROGRESS: "text-info", COMPLETED: "text-success", SKIPPED: "text-warning", MISSED: "text-danger",
};
const STATUS_ICONS: Record<string, typeof Circle> = {
  PENDING: Circle, IN_PROGRESS: Clock, COMPLETED: CheckCircle, SKIPPED: SkipForward, MISSED: AlertTriangle,
};

function fmt(date: string | null | undefined): string {
  if (!date) return "";
  try { return new Date(date).toLocaleDateString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }); } catch { return ""; }
}

function parseRuns(records: unknown[]): Run[] {
  return (records ?? []).map((r: unknown) => {
    const rec = r as Record<string, unknown>;
    const runTasks = (Array.isArray(rec.runTasks) ? rec.runTasks : []) as RunTask[];
    const progress = rec.progress as { total: number; completed: number } | undefined;
    return {
      id: rec.id as string,
      routineId: rec.routineId as string,
      status: rec.status as string,
      scheduledAt: rec.scheduledAt as string,
      runTasks,
      progress: progress ?? { total: runTasks.length, completed: runTasks.filter(t => t.isCompleted).length },
    };
  });
}

function parseRoutine(data: unknown): RoutineInfo | null {
  if (!data || typeof data !== "object") return null;
  const d = data as Record<string, unknown>;
  return {
    id: d.id as string,
    name: d.name as string,
    creatorId: d.creatorId as string | undefined,
    frequency: d.frequency as string,
    priority: d.priority as string,
    isActive: d.isActive as boolean,
    nextRunAt: d.nextRunAt as string | null,
    timezone: d.timezone as string | undefined,
    tasks: (Array.isArray(d.tasks) ? d.tasks : []) as RoutineTask[],
    participants: (Array.isArray(d.participants) ? d.participants : []) as RoutineInfo["participants"],
    currentRun: d.currentRun as Run | null,
  };
}

function StepToggle({ title, isCompleted, assigneeId, creatorId, size, onToggle }: { title: string; isCompleted: boolean; assigneeId: string | null | undefined; creatorId: string | undefined; size: number; onToggle: () => void }) {
  const params = useParams<{ workspaceSlug?: string }>();
  const { data: workspace } = useWorkspaceBySlug(params?.workspaceSlug);
  const refused = useStepRefusal(workspace?.id, creatorId)(assigneeId);
  return (
    <button type="button" role="checkbox" aria-checked={isCompleted} aria-label={title} onClick={onToggle} disabled={refused !== undefined} title={refused} className="flex-shrink-0">
      {isCompleted ? <CheckCircle size={size} className="text-success" /> : <Circle size={size} className={`text-text-muted ${refused === undefined ? "hover:text-accent" : ""}`} />}
    </button>
  );
}

export function EmbedRoutineView({ records, routine: rawRoutine, aggregations, editMode = "readonly", layout = "checklist" }: Props) {
  const routine = useMemo(() => parseRoutine(rawRoutine), [rawRoutine]);
  const initialRuns = useMemo(() => parseRuns(records), [records]);

  const [statusFilter, setStatusFilter] = useState<string | null>(null);
  const [expandedRun, setExpandedRun] = useState<string | null>(null);
  const [localRuns, setLocalRuns] = useState<Run[]>(initialRuns);
  const [error, setError] = useState<string | null>(null);
  const editable = editMode !== "readonly";

  useEffect(() => { setLocalRuns(initialRuns); }, [initialRuns]);
  useEffect(() => {
    if (initialRuns.length > 0) {
      const active = initialRuns.find(r => r.status === "PENDING" || r.status === "IN_PROGRESS");
      if (active) setExpandedRun(active.id);
    }
  }, [initialRuns]);

  const filteredRuns = useMemo(() => {
    if (!statusFilter) return localRuns;
    return localRuns.filter(r => r.status === statusFilter);
  }, [localRuns, statusFilter]);

  const completionRate = (aggregations.completionRate as number) ?? 0;
  const totalRuns = (aggregations.totalRuns as number) ?? 0;

  const toggleTask = useCallback(async (runId: string, runTaskId: string) => {
    const run = localRuns.find(r => r.id === runId);
    if (!run || !routine) return;
    const task = run.runTasks.find(t => t.id === runTaskId);
    if (!task) return;
    const newCompleted = !task.isCompleted;
    setError(null);

    setLocalRuns(prev => prev.map(r => r.id === runId ? {
      ...r,
      runTasks: r.runTasks.map(t => t.id === runTaskId ? { ...t, isCompleted: newCompleted, completedAt: newCompleted ? new Date().toISOString() : null } : t),
      progress: { total: r.progress.total, completed: r.progress.completed + (newCompleted ? 1 : -1) },
    } : r));

    try {
      await api.patch(apiPath`/routines/${run.routineId}/runs/${runId}/tasks/${runTaskId}`, { completed: newCompleted });
    } catch (err) {
      setError(errorText(err, "The step could not be saved. Try again."));
      setLocalRuns(prev => prev.map(r => r.id === runId ? {
        ...r,
        runTasks: r.runTasks.map(t => t.id === runTaskId ? { ...t, isCompleted: !newCompleted } : t),
        progress: { total: r.progress.total, completed: r.progress.completed + (newCompleted ? -1 : 1) },
      } : r));
    }
  }, [localRuns, routine]);

  if (!routine) {
    return <p className="text-sm text-text-muted text-center py-6">Routine data not available</p>;
  }

  // ─── Progress Layout ──────────────────────────────────────────
  if (layout === "progress") {
    return (
      <div className="p-4 space-y-4">
        <div className="flex items-center gap-3">
          <RefreshCw size={16} className="text-accent" />
          <div>
            <h3 className="text-sm font-medium text-text">{routine.name}</h3>
            <p className="text-xs text-text-muted capitalize">{routine.frequency.toLowerCase()} · {routine.isActive ? "Active" : "Paused"} · {routine.priority}</p>
          </div>
        </div>
        <div className="grid grid-cols-3 gap-3">
          <div className="bg-surface-2 rounded-lg p-3 text-center">
            <p className="text-2xl font-bold text-text">{completionRate}%</p>
            <p className="text-[10px] text-text-muted uppercase">Completion</p>
          </div>
          <div className="bg-surface-2 rounded-lg p-3 text-center">
            <p className="text-2xl font-bold text-text">{totalRuns}</p>
            <p className="text-[10px] text-text-muted uppercase">Total Runs</p>
          </div>
          <div className="bg-surface-2 rounded-lg p-3 text-center">
            <p className="text-2xl font-bold text-text">{routine.tasks.length}</p>
            <p className="text-[10px] text-text-muted uppercase">Tasks</p>
          </div>
        </div>
        {routine.nextRunAt && <p className="text-xs text-text-muted">Next run: {fmt(routine.nextRunAt)}</p>}
        {routine.tasks.length > 0 && (
          <div>
            <p className="text-xs font-medium text-text-muted mb-1">Checklist ({routine.tasks.length} tasks)</p>
            <div className="space-y-1">
              {routine.tasks.map(t => (
                <div key={t.id} className="flex items-center gap-2 px-2 py-1 text-xs text-text">
                  <Circle size={10} className="text-text-muted" />
                  {t.title}
                </div>
              ))}
            </div>
          </div>
        )}
        {routine.participants.length > 0 && (
          <div>
            <p className="text-xs font-medium text-text-muted mb-1">Participants</p>
            <div className="flex flex-wrap gap-1">
              {routine.participants.map(p => (
                <span key={p.user.id} className="text-xs bg-surface-2 px-2 py-0.5 rounded-full text-text">{p.user.name}</span>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  }

  // ─── Checklist Layout ─────────────────────────────────────────
  if (layout === "checklist") {
    const currentRun = localRuns.find(r => r.status === "PENDING" || r.status === "IN_PROGRESS") ?? localRuns[0];

    return (
      <div className="p-4">
        <div className="flex items-center justify-between mb-3">
          <div className="flex items-center gap-2">
            <RefreshCw size={14} className="text-accent" />
            <span className="text-sm font-medium text-text">{routine.name}</span>
            <span className="text-[10px] text-text-muted capitalize">{routine.frequency.toLowerCase()}</span>
          </div>
        </div>

        {error && <p role="alert" className="mb-2 text-xs text-danger">{error}</p>}
        {!currentRun ? (
          <div className="text-center py-6">
            <Circle size={24} className="mx-auto text-text-muted/30 mb-2" />
            <p className="text-sm text-text-muted">No runs yet</p>
            {routine.tasks.length > 0 && (
              <div className="mt-3 space-y-1">
                <p className="text-xs text-text-muted">Checklist preview:</p>
                {routine.tasks.map(t => (
                  <div key={t.id} className="flex items-center gap-2 px-3 py-1.5 text-xs text-text-muted">
                    <Circle size={12} className="text-text-muted/40" />
                    {t.title}
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : (
          <>
            <div className="flex items-center gap-2 mb-3">
              <span className={`text-[10px] px-1.5 py-0.5 rounded-full ${currentRun.status === "COMPLETED" ? "bg-success/10 text-success" : currentRun.status === "IN_PROGRESS" ? "bg-info/10 text-info" : "bg-surface-2 text-text-muted"}`}>
                {currentRun.status.replace("_", " ")}
              </span>
              <span className="text-xs text-text-muted">{fmt(currentRun.scheduledAt)}</span>
              <span className="ml-auto text-xs text-text-muted">{currentRun.progress.completed}/{currentRun.progress.total}</span>
            </div>
            <div className="w-full bg-surface-2 rounded-full h-1.5 mb-3">
              <div className="bg-accent h-1.5 rounded-full transition-all" style={{ width: `${currentRun.progress.total > 0 ? (currentRun.progress.completed / currentRun.progress.total) * 100 : 0}%` }} />
            </div>
            <div className="space-y-1">
              {currentRun.runTasks.map(task => {
                const meta = routine.tasks.find(m => m.id === task.routineTaskId);
                return (
                  <div key={task.id} className="flex items-center gap-3 px-3 py-2 rounded-lg hover:bg-surface-2 transition-colors">
                    {editable ? (
                      <StepToggle title={meta?.title ?? "Step"} isCompleted={task.isCompleted} assigneeId={task.isCompleted ? null : meta?.assigneeId} creatorId={routine.creatorId} size={16} onToggle={() => toggleTask(currentRun.id, task.id)} />
                    ) : (
                      task.isCompleted ? <CheckCircle size={16} className="text-success flex-shrink-0" /> : <Circle size={16} className="text-text-muted flex-shrink-0" />
                    )}
                    <span className={`text-sm flex-1 ${task.isCompleted ? "line-through text-text-muted" : "text-text"}`}>
                      {meta?.title ?? `Task ${task.routineTaskId.slice(-6)}`}
                    </span>
                    {task.completedBy && <span className="text-[10px] text-text-muted">{task.completedBy.name}</span>}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    );
  }

  // ─── Table Layout (Runs History) ──────────────────────────────
  return (
    <div className="flex flex-col" style={{ height: "60vh" }}>
      <div className="flex items-center gap-2 px-3 py-2 border-b border-border bg-surface-2 rounded-t-md flex-shrink-0">
        <RefreshCw size={12} className="text-accent" />
        <span className="text-xs font-medium text-text">{routine.name}</span>
        <span className="text-[10px] text-text-muted capitalize">{routine.frequency.toLowerCase()}</span>
        <div className="flex-1" />
        <div className="flex items-center gap-1">
          {["PENDING", "IN_PROGRESS", "COMPLETED", "SKIPPED"].map(s => (
            <button key={s} type="button" onClick={() => setStatusFilter(statusFilter === s ? null : s)}
              className={`px-2 py-0.5 text-[10px] rounded-full border capitalize transition-colors ${statusFilter === s ? "border-accent text-accent bg-accent/10" : "border-border text-text-muted hover:text-text"}`}>
              {s.toLowerCase().replace("_", " ")}
            </button>
          ))}
        </div>
        <span className="text-[10px] text-text-muted">{filteredRuns.length} runs</span>
      </div>
      {error && <p role="alert" className="px-3 py-2 text-xs text-danger">{error}</p>}

      <div className="flex-1 overflow-y-auto">
        {filteredRuns.length === 0 ? (
          <div className="text-center py-8">
            <RefreshCw size={20} className="mx-auto text-text-muted/30 mb-2" />
            <p className="text-sm text-text-muted">{localRuns.length === 0 ? "No runs yet" : "No runs match filter"}</p>
          </div>
        ) : filteredRuns.map(run => {
          const StatusIcon = STATUS_ICONS[run.status] ?? Circle;
          const isExpanded = expandedRun === run.id;
          return (
            <div key={run.id} className="border-b border-border">
              <button type="button" onClick={() => setExpandedRun(isExpanded ? null : run.id)}
                className="flex items-center gap-3 w-full px-3 py-2.5 hover:bg-surface-2 transition-colors text-left">
                {isExpanded ? <ChevronDown size={12} className="text-text-muted" /> : <ChevronRight size={12} className="text-text-muted" />}
                <StatusIcon size={14} className={STATUS_COLORS[run.status] ?? "text-text-muted"} />
                <span className="text-xs text-text flex-1">{fmt(run.scheduledAt)}</span>
                <span className="text-[10px] text-text-muted capitalize">{run.status.toLowerCase().replace("_", " ")}</span>
                <span className="text-[10px] text-text-muted">{run.progress.completed}/{run.progress.total}</span>
              </button>
              {isExpanded && (
                <div className="px-6 pb-3 space-y-1">
                  {run.runTasks.length === 0 ? (
                    <p className="text-xs text-text-muted py-2">No tasks in this run</p>
                  ) : run.runTasks.map(task => {
                    const meta = routine.tasks.find(m => m.id === task.routineTaskId);
                    return (
                      <div key={task.id} className="flex items-center gap-2 py-1">
                        {editable && (run.status === "PENDING" || run.status === "IN_PROGRESS") ? (
                          <StepToggle title={meta?.title ?? "Step"} isCompleted={task.isCompleted} assigneeId={task.isCompleted ? null : meta?.assigneeId} creatorId={routine.creatorId} size={14} onToggle={() => toggleTask(run.id, task.id)} />
                        ) : (
                          task.isCompleted ? <CheckCircle size={14} className="text-success flex-shrink-0" /> : <Circle size={14} className="text-text-muted flex-shrink-0" />
                        )}
                        <span className={`text-xs flex-1 ${task.isCompleted ? "line-through text-text-muted" : "text-text"}`}>
                          {meta?.title ?? `Task ${task.routineTaskId.slice(-6)}`}
                        </span>
                        {task.completedBy && <span className="text-[10px] text-text-muted">{task.completedBy.name}</span>}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
