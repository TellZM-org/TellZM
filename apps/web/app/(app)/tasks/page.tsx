"use client";

import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { useTaskList } from "../../../src/hooks/useDashboard";
import { useWorkspaces } from "../../../src/hooks/useWorkspace";
import { TaskRow } from "../../../src/components/dashboard/TaskRow";
import { useQueryClient } from "@tanstack/react-query";
import { api, errorText } from "../../../src/lib/api-client";
import { useToast } from "../../../src/components/ui/Toast";
import { qk } from "../../../src/lib/queryKeys";
import { Loader2, ListFilter } from "lucide-react";

const GROUP_OPTIONS = [
  { value: "all", label: "All Tasks" },
  { value: "overdue", label: "Overdue" },
  { value: "today", label: "Due Today" },
  { value: "upcoming", label: "Upcoming" },
];

const PRIORITY_OPTIONS = [
  { value: "", label: "Any Priority" },
  { value: "URGENT", label: "Urgent" },
  { value: "HIGH", label: "High" },
  { value: "MEDIUM", label: "Medium" },
  { value: "LOW", label: "Low" },
  { value: "NONE", label: "None" },
];

export default function TasksPage() {
  const searchParams = useSearchParams();
  const initialGroup = (searchParams.get("group") ?? "all") as "overdue" | "today" | "upcoming" | "all";

  const [group, setGroup] = useState(initialGroup);
  const [priority, setPriority] = useState("");
  const [search, setSearch] = useState("");
  const [workspaceId, setWorkspaceId] = useState("");
  const [page, setPage] = useState(1);

  const queryClient = useQueryClient();
  const { toast } = useToast();
  const { data: workspaces } = useWorkspaces();

  const { data: tasks, isLoading } = useTaskList({
    group,
    priority: priority || undefined,
    search: search || undefined,
    workspaceId: workspaceId || undefined,
    page,
    limit: 50,
  });

  const handleComplete = async (taskId: string) => {
    try {
      await api.patch(`/tasks/${taskId}`, { status: "done" });
    } catch (err) {
      toast("error", errorText(err, "The task could not be completed."));
    }
    void queryClient.invalidateQueries({ queryKey: qk.taskList() });
    void queryClient.invalidateQueries({ queryKey: qk.dashboard() });
  };

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-6 py-4 border-b border-border">
        <div className="flex items-center gap-2">
          <ListFilter size={20} className="text-accent" />
          <h1 className="text-lg font-semibold text-text">All Tasks</h1>
        </div>
      </div>

      {/* Filters */}
      <div className="flex items-center gap-3 px-6 py-3 border-b border-border bg-surface">
        {/* Group */}
        <div className="flex gap-1">
          {GROUP_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              onClick={() => { setGroup(opt.value as typeof group); setPage(1); }}
              className={`px-3 py-1 text-xs font-medium rounded-md transition-colors ${
                group === opt.value
                  ? "bg-accent/10 text-accent"
                  : "text-text-muted hover:text-text hover:bg-surface-2"
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="w-px h-5 bg-border" />

        {/* Workspace filter */}
        <select
          value={workspaceId}
          onChange={(e) => { setWorkspaceId(e.target.value); setPage(1); }}
          className="px-2 py-1 text-xs bg-bg border border-border rounded-md text-text focus:outline-none focus:ring-1 focus:ring-accent/50"
        >
          <option value="">All Workspaces</option>
          {workspaces?.map((ws) => (
            <option key={ws.id} value={ws.id}>{ws.name}</option>
          ))}
        </select>

        {/* Priority filter */}
        <select
          value={priority}
          onChange={(e) => { setPriority(e.target.value); setPage(1); }}
          className="px-2 py-1 text-xs bg-bg border border-border rounded-md text-text focus:outline-none focus:ring-1 focus:ring-accent/50"
        >
          {PRIORITY_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>{opt.label}</option>
          ))}
        </select>

        {/* Search */}
        <input
          type="text"
          value={search}
          onChange={(e) => { setSearch(e.target.value); setPage(1); }}
          placeholder="Search tasks..."
          className="px-3 py-1 text-xs bg-bg border border-border rounded-md text-text placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent/50 w-48"
        />
      </div>

      {/* Task list */}
      <div className="flex-1 overflow-y-auto p-6">
        {isLoading ? (
          <div className="flex items-center justify-center py-16">
            <Loader2 size={24} className="animate-spin text-text-muted" />
          </div>
        ) : !tasks || tasks.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 text-center">
            <p className="text-text-muted">No tasks match your filters.</p>
          </div>
        ) : (
          <div className="space-y-1">
            {tasks.map((task) => (
              <TaskRow
                key={task.id}
                task={task}
                onComplete={(id) => void handleComplete(id)}
              />
            ))}
          </div>
        )}

        {/* Pagination */}
        {tasks && tasks.length > 0 && (
          <div className="flex items-center justify-center gap-2 mt-6">
            <button
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              disabled={page <= 1}
              className="px-3 py-1 text-xs text-text-muted hover:text-text bg-surface border border-border rounded-md disabled:opacity-30"
            >
              Previous
            </button>
            <span className="text-xs text-text-muted">Page {page}</span>
            <button
              onClick={() => setPage((p) => p + 1)}
              disabled={tasks.length < 50}
              className="px-3 py-1 text-xs text-text-muted hover:text-text bg-surface border border-border rounded-md disabled:opacity-30"
            >
              Next
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
