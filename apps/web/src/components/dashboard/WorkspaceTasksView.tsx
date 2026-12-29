"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, Search, Filter, User, X } from "lucide-react";
import { personName } from "../../lib/person-name";
import { api } from "../../lib/api-client";
import { useWorkspaceMembers } from "../../hooks/useWorkspace";
import { useProjects } from "../../hooks/useProjects";
import { useTaskPanel } from "../../hooks/useTaskPanel";

type WorkspaceTask = {
  id: string;
  title: string;
  status: string;
  priority: string;
  assigneeId: string | null;
  dueDate: string | null;
  startDate: string | null;
  projectId: string;
  workspaceId: string;
  assignee: {
    id: string;
    name: string | null;
    email: string;
  } | null;
  project: {
    id: string;
    name: string;
    color: string | null;
  };
};

const STATUS_COLORS: Record<string, string> = {
  todo: "var(--color-text-muted)",
  in_progress: "var(--color-info)",
  done: "var(--color-success)",
  blocked: "var(--color-danger)",
};

const PRIORITY_COLORS: Record<string, string> = {
  URGENT: "var(--color-priority-urgent)",
  HIGH: "var(--color-priority-high)",
  MEDIUM: "var(--color-priority-medium)",
  LOW: "var(--color-priority-low)",
  NONE: "var(--color-priority-none)",
};

const STATUS_OPTIONS = [
  { value: "", label: "Any status" },
  { value: "todo", label: "To do" },
  { value: "in_progress", label: "In progress" },
  { value: "done", label: "Done" },
  { value: "blocked", label: "Blocked" },
];

const PRIORITY_OPTIONS = [
  { value: "", label: "Any priority" },
  { value: "URGENT", label: "Urgent" },
  { value: "HIGH", label: "High" },
  { value: "MEDIUM", label: "Medium" },
  { value: "LOW", label: "Low" },
  { value: "NONE", label: "None" },
];

function formatDate(value: string | null): string {
  if (!value) return "";
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

type Props = {
  workspaceId: string;
  currentUserId: string;
};

export function WorkspaceTasksView({ workspaceId, currentUserId }: Props) {
  const { openTask } = useTaskPanel();
  const { data: projects = [] } = useProjects(workspaceId);
  const { data: members = [] } = useWorkspaceMembers(workspaceId);

  const [search, setSearch] = useState("");
  const [status, setStatus] = useState("");
  const [priority, setPriority] = useState("");
  const [projectId, setProjectId] = useState("");
  const [assigneeId, setAssigneeId] = useState("");
  const [mineOnly, setMineOnly] = useState(false);

  const effectiveAssignee = mineOnly ? currentUserId : assigneeId;

  const queryString = useMemo(() => {
    const p = new URLSearchParams();
    if (search) p.set("search", search);
    if (status) p.set("status", status);
    if (priority) p.set("priority", priority);
    if (projectId) p.set("projectId", projectId);
    if (effectiveAssignee) p.set("assigneeId", effectiveAssignee);
    return p.toString();
  }, [search, status, priority, projectId, effectiveAssignee]);

  const { data: tasks = [], isLoading } = useQuery<WorkspaceTask[]>({
    queryKey: ["workspace-tasks", workspaceId, queryString],
    queryFn: () =>
      api.get<WorkspaceTask[]>(
        `/workspaces/${workspaceId}/tasks${queryString ? `?${queryString}` : ""}`,
      ),
  });

  const hasFilter =
    !!(search || status || priority || projectId || effectiveAssignee);

  const clearFilters = () => {
    setSearch("");
    setStatus("");
    setPriority("");
    setProjectId("");
    setAssigneeId("");
    setMineOnly(false);
  };

  return (
    <div className="flex flex-col h-full">
      {/* Filter bar */}
      <div className="flex flex-wrap items-center gap-2 px-6 py-3 border-b border-border bg-surface">
        <div className="relative flex-1 min-w-[200px] max-w-md">
          <Search
            size={14}
            className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted"
          />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search tasks…"
            className="w-full pl-9 pr-3 py-1.5 text-sm bg-bg border border-border rounded-md text-text focus:outline-none focus:border-accent"
          />
        </div>

        <select
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          className="px-3 py-1.5 text-sm bg-bg border border-border rounded-md text-text focus:outline-none focus:border-accent"
        >
          {STATUS_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>

        <select
          value={priority}
          onChange={(e) => setPriority(e.target.value)}
          className="px-3 py-1.5 text-sm bg-bg border border-border rounded-md text-text focus:outline-none focus:border-accent"
        >
          {PRIORITY_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>{o.label}</option>
          ))}
        </select>

        <select
          value={projectId}
          onChange={(e) => setProjectId(e.target.value)}
          className="px-3 py-1.5 text-sm bg-bg border border-border rounded-md text-text focus:outline-none focus:border-accent max-w-[200px]"
        >
          <option value="">All projects</option>
          {projects.map((p: { id: string; name: string }) => (
            <option key={p.id} value={p.id}>{p.name}</option>
          ))}
        </select>

        <select
          value={mineOnly ? "_mine" : assigneeId}
          onChange={(e) => {
            const v = e.target.value;
            if (v === "_mine") {
              setMineOnly(true);
              setAssigneeId("");
            } else {
              setMineOnly(false);
              setAssigneeId(v);
            }
          }}
          className="px-3 py-1.5 text-sm bg-bg border border-border rounded-md text-text focus:outline-none focus:border-accent max-w-[200px]"
        >
          <option value="">Any assignee</option>
          <option value="_mine">Assigned to me</option>
          {members.map((m: { userId: string; user: { name: string | null; email: string } }) => (
            <option key={m.userId} value={m.userId}>
              {personName(m.user)}
            </option>
          ))}
        </select>

        {hasFilter && (
          <button
            type="button"
            onClick={clearFilters}
            className="flex items-center gap-1 px-2 py-1.5 text-xs text-text-muted hover:text-text border border-border rounded-md hover:bg-surface-2 transition-colors"
          >
            <X size={12} /> Clear
          </button>
        )}

        <div className="ml-auto text-xs text-text-muted">
          {isLoading ? "…" : `${tasks.length} task${tasks.length === 1 ? "" : "s"}`}
        </div>
      </div>

      {/* Task list */}
      <div className="flex-1 overflow-y-auto">
        {isLoading ? (
          <div className="flex items-center justify-center py-20">
            <Loader2 size={24} className="animate-spin text-text-muted" />
          </div>
        ) : tasks.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 text-center">
            <div className="w-12 h-12 rounded-xl bg-surface-2 flex items-center justify-center mb-4">
              <Filter size={24} className="text-text-muted" />
            </div>
            <h3 className="text-sm font-medium text-text mb-1">No tasks match</h3>
            <p className="text-sm text-text-muted max-w-md">
              {hasFilter
                ? "Try clearing a filter to see more tasks."
                : "Create a project and add some tasks to see them here."}
            </p>
          </div>
        ) : (
          <div>
            <div className="sticky top-0 z-10 grid grid-cols-[1fr_140px_100px_100px_120px_120px] gap-3 px-6 py-2 bg-surface border-b border-border text-xs font-medium text-text-muted uppercase tracking-wider">
              <div>Task</div>
              <div>Project</div>
              <div>Status</div>
              <div>Priority</div>
              <div>Assignee</div>
              <div>Due</div>
            </div>
            {tasks.map((task) => (
              <button
                key={task.id}
                type="button"
                onClick={() => openTask(task.id)}
                className="w-full grid grid-cols-[1fr_140px_100px_100px_120px_120px] gap-3 px-6 py-2.5 text-left text-sm border-b border-border hover:bg-surface-2 transition-colors"
              >
                <div className="truncate text-text">{task.title}</div>
                <div className="flex items-center gap-1.5 min-w-0">
                  <div
                    className="w-2 h-2 rounded-sm shrink-0"
                    style={{
                      backgroundColor: task.project.color ?? "var(--color-accent)",
                    }}
                  />
                  <span className="truncate text-text-muted">
                    {task.project.name}
                  </span>
                </div>
                <div
                  className="truncate text-xs"
                  style={{ color: STATUS_COLORS[task.status] ?? "var(--color-text-muted)" }}
                >
                  {task.status.replace(/_/g, " ")}
                </div>
                <div
                  className="truncate text-xs font-medium"
                  style={{ color: PRIORITY_COLORS[task.priority] ?? "var(--color-text-muted)" }}
                >
                  {task.priority}
                </div>
                <div className="flex items-center gap-1.5 min-w-0 text-text-muted text-xs">
                  {task.assignee ? (
                    <>
                      <User size={12} className="shrink-0" />
                      <span className="truncate">
                        {personName(task.assignee)}
                      </span>
                    </>
                  ) : (
                    <span className="italic">Unassigned</span>
                  )}
                </div>
                <div className="text-text-muted text-xs">{formatDate(task.dueDate)}</div>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
