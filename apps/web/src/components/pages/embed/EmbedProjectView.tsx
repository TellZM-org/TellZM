"use client";

import { useState, useMemo, useRef, useEffect } from "react";
import { Circle, Clock, ChevronLeft, ChevronRight, X, Plus, Check, ChevronDown } from "lucide-react";
import { api, errorText } from "../../../lib/api-client";
import { apiPath } from "../../../lib/api-path";
import type { TaskOwners } from "../../../hooks/useWorkRights";
import { Refused, useRights } from "../../access/ViewOnly";
import { useToast } from "../../ui/Toast";

type TaskRecord = Record<string, unknown>;

type Props = {
  records: TaskRecord[];
  editMode?: string;
  sourceId?: string;
};

const PAGE_SIZE = 20;

const STATUS_CYCLE = ["todo", "in_progress", "done"] as const;

const STATUS_COLORS: Record<string, string> = {
  todo: "bg-text-muted",
  in_progress: "bg-info",
  done: "bg-success",
  cancelled: "bg-danger",
};

const PRIORITY_COLORS: Record<string, string> = {
  urgent: "text-priority-urgent",
  high: "text-priority-high",
  medium: "text-priority-medium",
  low: "text-priority-low",
  none: "text-priority-none",
};

const PRIORITY_OPTIONS = ["URGENT", "HIGH", "MEDIUM", "LOW", "NONE"] as const;

function formatDueDate(date: unknown): string {
  if (!date || typeof date !== "string") return "";
  try {
    return new Date(date).toLocaleDateString("en-US", { month: "short", day: "numeric" });
  } catch { return ""; }
}

function toISODate(date: string): string {
  try {
    return new Date(date).toISOString();
  } catch { return ""; }
}

/** Whose a task is. What the record leaves out stays unknown. */
function ownersOf(task: TaskRecord): TaskOwners {
  const id = (value: unknown) => (typeof value === "string" || value === null ? value : undefined);
  return { creatorId: id(task.creatorId), assigneeId: id(task.assigneeId), parentTaskId: id(task.parentTaskId) };
}

export function EmbedProjectView({ records: initialRecords, editMode, sourceId }: Props) {
  const [currentPage, setCurrentPage] = useState(0);
  const [statusFilter, setStatusFilter] = useState<string | null>(null);
  const [searchFilter, setSearchFilter] = useState("");

  // Local mutable copy of records for optimistic updates
  const [localRecords, setLocalRecords] = useState<TaskRecord[]>(initialRecords);
  // Sync when parent records change
  useEffect(() => { setLocalRecords(initialRecords); }, [initialRecords]);

  const canEdit = editMode !== "readonly" && editMode !== undefined;
  const rights = useRights();
  const mayAdd = canEdit && rights.mayCreateTask.allowed;
  const { toast } = useToast();
  const showError = (err: unknown) => toast("error", errorText(err, "The task could not be saved."));

  // Inline editing state
  const [editingTask, setEditingTask] = useState<{ id: string; field: string } | null>(null);
  const [editValue, setEditValue] = useState("");
  const editInputRef = useRef<HTMLInputElement>(null);

  // Add task state
  const [addingSection, setAddingSection] = useState<string | null>(null);
  const [newTaskTitle, setNewTaskTitle] = useState("");
  const addInputRef = useRef<HTMLInputElement>(null);

  // Priority dropdown state
  const [priorityDropdownId, setPriorityDropdownId] = useState<string | null>(null);

  // Focus inputs when they appear
  useEffect(() => { editInputRef.current?.focus(); }, [editingTask]);
  useEffect(() => { addInputRef.current?.focus(); }, [addingSection]);

  const filtered = useMemo(() => {
    let result = localRecords;
    if (statusFilter) result = result.filter(t => String(t.status ?? "").toLowerCase() === statusFilter);
    if (searchFilter) {
      const q = searchFilter.toLowerCase();
      result = result.filter(t => String(t.title ?? t.name ?? "").toLowerCase().includes(q));
    }
    return result;
  }, [localRecords, statusFilter, searchFilter]);

  const totalPages = Math.ceil(filtered.length / PAGE_SIZE);
  const pageRecords = filtered.slice(currentPage * PAGE_SIZE, (currentPage + 1) * PAGE_SIZE);

  const statuses = useMemo(() => {
    const set = new Set(localRecords.map(t => String(t.status ?? "todo").toLowerCase()));
    return Array.from(set).sort();
  }, [localRecords]);

  const grouped: Record<string, TaskRecord[]> = {};
  const sectionIds: Record<string, string> = {};
  for (const task of pageRecords) {
    const section = String(task.sectionName ?? task.section ?? "Tasks");
    if (!grouped[section]) grouped[section] = [];
    grouped[section]!.push(task);
    // Track sectionId for add-task
    if (task.sectionId && typeof task.sectionId === "string") {
      sectionIds[section] = task.sectionId;
    }
  }

  // --- Handlers ---

  const handleStatusToggle = async (taskId: string) => {
    const task = localRecords.find(t => t.id === taskId);
    if (!task) return;
    const currentStatus = String(task.status ?? "todo").toLowerCase();
    const currentIdx = STATUS_CYCLE.indexOf(currentStatus as typeof STATUS_CYCLE[number]);
    const nextStatus = STATUS_CYCLE[(currentIdx + 1) % STATUS_CYCLE.length];

    // Optimistic update
    setLocalRecords(prev => prev.map(t => t.id === taskId ? { ...t, status: nextStatus } : t));

    try {
      await api.patch(apiPath`/tasks/${taskId}`, { status: nextStatus });
    } catch (err) {
      showError(err);
      setLocalRecords(prev => prev.map(t => t.id === taskId ? { ...t, status: currentStatus } : t));
    }
  };

  const handleAddTask = async (sectionName: string) => {
    if (!newTaskTitle.trim() || !sourceId) return;
    const sectionId = sectionIds[sectionName];
    const title = newTaskTitle.trim();

    // Optimistic: add a temporary task
    const tempId = `temp-${Date.now()}`;
    const tempTask: TaskRecord = {
      id: tempId,
      title,
      status: "todo",
      priority: "NONE",
      sectionName,
      sectionId: sectionId ?? "",
    };
    setLocalRecords(prev => [...prev, tempTask]);
    setNewTaskTitle("");
    setAddingSection(null);

    try {
      const body: Record<string, unknown> = {
        title,
        projectId: sourceId,
        status: "todo",
        priority: "NONE",
      };
      if (sectionId) body.sectionId = sectionId;

      const { id } = await api.post<{ id: string }>("/tasks", body);
      setLocalRecords(prev => prev.map(t => t.id === tempId ? { ...t, id } : t));
    } catch (err) {
      showError(err);
      setLocalRecords(prev => prev.filter(t => t.id !== tempId));
    }
  };

  const startEditing = (taskId: string, field: string, currentValue: string) => {
    setEditingTask({ id: taskId, field });
    setEditValue(currentValue);
    setPriorityDropdownId(null);
  };

  const saveEdit = async () => {
    if (!editingTask) return;
    const { id, field } = editingTask;
    const value = editValue.trim();
    setEditingTask(null);

    if (!value && field === "title") return; // Don't allow empty titles

    const patchBody: Record<string, unknown> = {};
    if (field === "title") patchBody.title = value;
    if (field === "dueDate") patchBody.dueDate = value ? toISODate(value) : null;

    // Optimistic update
    const oldTask = localRecords.find(t => t.id === id);
    setLocalRecords(prev => prev.map(t => {
      if (t.id !== id) return t;
      if (field === "title") return { ...t, title: value };
      if (field === "dueDate") return { ...t, dueDate: value || null };
      return t;
    }));

    try {
      await api.patch(apiPath`/tasks/${id}`, patchBody);
    } catch (err) {
      showError(err);
      if (oldTask) setLocalRecords(prev => prev.map(t => t.id === id ? oldTask : t));
    }
  };

  const handlePriorityChange = async (taskId: string, newPriority: string) => {
    setPriorityDropdownId(null);
    const oldTask = localRecords.find(t => t.id === taskId);
    const oldPriority = String(oldTask?.priority ?? "NONE");

    setLocalRecords(prev => prev.map(t => t.id === taskId ? { ...t, priority: newPriority } : t));

    try {
      await api.patch(apiPath`/tasks/${taskId}`, { priority: newPriority });
    } catch (err) {
      showError(err);
      setLocalRecords(prev => prev.map(t => t.id === taskId ? { ...t, priority: oldPriority } : t));
    }
  };

  if (localRecords.length === 0 && !mayAdd) {
    return <p className="text-sm text-text-muted text-center py-6">No tasks to display</p>;
  }

  return (
    <div className="flex flex-col" style={{ height: "60vh" }}>
      {/* Toolbar */}
      <div className="flex items-center gap-2 px-3 py-2 border-b border-border bg-surface-2 rounded-t-md flex-shrink-0">
        <div className="relative flex-1">
          <input
            type="text"
            value={searchFilter}
            onChange={e => { setSearchFilter(e.target.value); setCurrentPage(0); }}
            placeholder="Filter tasks..."
            className="w-full text-xs bg-bg border border-border rounded px-2.5 py-1.5 text-text placeholder:text-text-muted focus:outline-none focus:border-accent"
          />
          {searchFilter && (
            <button type="button" onClick={() => setSearchFilter("")} className="absolute right-2 top-1/2 -translate-y-1/2 text-text-muted hover:text-text">
              <X size={12} />
            </button>
          )}
        </div>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => { setStatusFilter(null); setCurrentPage(0); }}
            className={`px-2 py-1 text-[11px] rounded-full border transition-colors ${!statusFilter ? "border-accent text-accent bg-accent/10" : "border-border text-text-muted hover:text-text"}`}
          >
            All
          </button>
          {statuses.map(s => (
            <button
              key={s}
              type="button"
              onClick={() => { setStatusFilter(statusFilter === s ? null : s); setCurrentPage(0); }}
              className={`flex items-center gap-1 px-2 py-1 text-[11px] rounded-full border capitalize transition-colors ${statusFilter === s ? "border-accent text-accent bg-accent/10" : "border-border text-text-muted hover:text-text"}`}
            >
              <span className={`w-1.5 h-1.5 rounded-full ${STATUS_COLORS[s] ?? STATUS_COLORS.todo}`} />
              {s.replace("_", " ")}
            </button>
          ))}
        </div>
        <span className="text-[10px] text-text-muted">{filtered.length} tasks</span>
      </div>

      {/* Task list */}
      <div className="flex-1 overflow-y-auto min-h-0 px-3 py-2">
        {Object.entries(grouped).map(([section, tasks]) => (
          <div key={section} className="mb-4">
            <h4 className="text-xs font-medium text-text-muted mb-2 uppercase tracking-wide">{section}</h4>
            <div className="space-y-1">
              {tasks.map((task, idx) => {
                const id = (task.id as string) ?? String(idx);
                const title = String(task.title ?? task.name ?? "Untitled");
                const status = String(task.status ?? "todo").toLowerCase();
                const priority = String(task.priority ?? "none").toLowerCase();
                const assignee = task.assigneeName ?? task.assignee;
                const dueDate = formatDueDate(task.dueDate);
                const rawDueDate = task.dueDate ? String(task.dueDate).slice(0, 10) : "";

                // The same question as the server's, for each task (spec 088).
                const { allowed: mayEdit, reason } = rights.mayEditTask(ownersOf(task));
                const editable = canEdit && mayEdit;

                const isEditingTitle = editingTask?.id === id && editingTask.field === "title";
                const isEditingDueDate = editingTask?.id === id && editingTask.field === "dueDate";
                const isPriorityOpen = priorityDropdownId === id;

                return (
                  <div key={id} className="flex items-center gap-3 px-3 py-2 rounded-md hover:bg-surface-2 transition-colors border border-border">
                    {/* Status dot / toggle */}
                    {editable ? (
                      <button
                        type="button"
                        onClick={() => void handleStatusToggle(id)}
                        className={`w-2 h-2 rounded-full flex-shrink-0 cursor-pointer hover:ring-2 hover:ring-accent/40 transition-all ${STATUS_COLORS[status] ?? STATUS_COLORS.todo}`}
                        title={`Status: ${status} (click to cycle)`}
                      />
                    ) : (
                      <Refused reason={canEdit ? reason : undefined} className="flex-shrink-0">
                        <span className={`block w-2 h-2 rounded-full flex-shrink-0 ${STATUS_COLORS[status] ?? STATUS_COLORS.todo}`} />
                      </Refused>
                    )}

                    {/* Title - inline editable */}
                    {isEditingTitle ? (
                      <input
                        ref={editInputRef}
                        type="text"
                        value={editValue}
                        onChange={e => setEditValue(e.target.value)}
                        onBlur={() => void saveEdit()}
                        onKeyDown={e => { if (e.key === "Enter") void saveEdit(); if (e.key === "Escape") setEditingTask(null); }}
                        className="flex-1 text-sm bg-bg border border-accent rounded px-1.5 py-0.5 text-text focus:outline-none"
                      />
                    ) : (
                      <span
                        className={`flex-1 text-sm text-text truncate ${editable ? "cursor-text hover:text-accent" : ""}`}
                        onClick={editable ? () => startEditing(id, "title", title) : undefined}
                      >
                        {title}
                      </span>
                    )}

                    {/* Priority - clickable dropdown */}
                    <div className="relative flex-shrink-0">
                      {editable ? (
                        <button
                          type="button"
                          onClick={() => setPriorityDropdownId(isPriorityOpen ? null : id)}
                          className="flex items-center gap-0.5 cursor-pointer hover:opacity-80"
                          title={`Priority: ${priority}`}
                        >
                          <Circle size={10} className={`${PRIORITY_COLORS[priority] ?? PRIORITY_COLORS.none}`} fill="currentColor" />
                          <ChevronDown size={8} className="text-text-muted" />
                        </button>
                      ) : (
                        <Circle size={10} className={`${PRIORITY_COLORS[priority] ?? PRIORITY_COLORS.none}`} fill="currentColor" />
                      )}
                      {isPriorityOpen && (
                        <div className="absolute right-0 top-full mt-1 z-20 bg-surface border border-border rounded-md shadow-lg py-1 min-w-[100px]">
                          {PRIORITY_OPTIONS.map(p => (
                            <button
                              key={p}
                              type="button"
                              onClick={() => void handlePriorityChange(id, p)}
                              className={`flex items-center gap-2 w-full px-3 py-1.5 text-xs text-left hover:bg-surface-2 transition-colors ${priority === p.toLowerCase() ? "text-accent" : "text-text"}`}
                            >
                              <Circle size={8} className={PRIORITY_COLORS[p.toLowerCase()] ?? PRIORITY_COLORS.none} fill="currentColor" />
                              <span className="capitalize">{p.toLowerCase()}</span>
                              {priority === p.toLowerCase() && <Check size={10} className="ml-auto text-accent" />}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    {typeof assignee === "string" && assignee && (
                      <span className="text-xs text-text-muted flex-shrink-0 max-w-[80px] truncate">{assignee}</span>
                    )}

                    {/* Due date - inline editable */}
                    {isEditingDueDate ? (
                      <input
                        ref={editInputRef}
                        type="date"
                        value={editValue}
                        onChange={e => setEditValue(e.target.value)}
                        onBlur={() => void saveEdit()}
                        onKeyDown={e => { if (e.key === "Enter") void saveEdit(); if (e.key === "Escape") setEditingTask(null); }}
                        className="text-xs bg-bg border border-accent rounded px-1.5 py-0.5 text-text focus:outline-none flex-shrink-0"
                      />
                    ) : dueDate ? (
                      <span
                        className={`flex items-center gap-1 text-xs text-text-muted flex-shrink-0 ${editable ? "cursor-pointer hover:text-accent" : ""}`}
                        onClick={editable ? () => startEditing(id, "dueDate", rawDueDate) : undefined}
                      >
                        <Clock size={10} />{dueDate}
                      </span>
                    ) : editable ? (
                      <button
                        type="button"
                        onClick={() => startEditing(id, "dueDate", "")}
                        className="text-xs text-text-muted/40 hover:text-text-muted flex-shrink-0"
                        title="Set due date"
                      >
                        <Clock size={10} />
                      </button>
                    ) : null}
                  </div>
                );
              })}
            </div>

            {/* Add task input per section */}
            {mayAdd && (
              <div className="mt-1.5">
                {addingSection === section ? (
                  <div className="flex items-center gap-2 px-3 py-1.5">
                    <input
                      ref={addInputRef}
                      type="text"
                      value={newTaskTitle}
                      onChange={e => setNewTaskTitle(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === "Enter") void handleAddTask(section);
                        if (e.key === "Escape") { setAddingSection(null); setNewTaskTitle(""); }
                      }}
                      onBlur={() => { if (!newTaskTitle.trim()) { setAddingSection(null); setNewTaskTitle(""); } }}
                      placeholder="Task title..."
                      className="flex-1 text-xs bg-bg border border-border rounded px-2.5 py-1.5 text-text placeholder:text-text-muted focus:outline-none focus:border-accent"
                    />
                    <button
                      type="button"
                      onClick={() => void handleAddTask(section)}
                      disabled={!newTaskTitle.trim()}
                      className="px-2 py-1 text-xs text-accent hover:bg-accent/10 rounded disabled:opacity-30"
                    >
                      Add
                    </button>
                    <button
                      type="button"
                      onClick={() => { setAddingSection(null); setNewTaskTitle(""); }}
                      className="p-1 text-text-muted hover:text-text"
                    >
                      <X size={12} />
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => { setAddingSection(section); setNewTaskTitle(""); }}
                    className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-text-muted hover:text-accent transition-colors w-full"
                  >
                    <Plus size={12} />
                    Add task
                  </button>
                )}
              </div>
            )}
          </div>
        ))}

        {/* Show add task even when no tasks exist yet */}
        {mayAdd && Object.keys(grouped).length === 0 && (
          <div className="mb-4">
            <h4 className="text-xs font-medium text-text-muted mb-2 uppercase tracking-wide">Tasks</h4>
            {addingSection === "__empty__" ? (
              <div className="flex items-center gap-2 px-3 py-1.5">
                <input
                  ref={addInputRef}
                  type="text"
                  value={newTaskTitle}
                  onChange={e => setNewTaskTitle(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === "Enter") void handleAddTask("__empty__");
                    if (e.key === "Escape") { setAddingSection(null); setNewTaskTitle(""); }
                  }}
                  onBlur={() => { if (!newTaskTitle.trim()) { setAddingSection(null); setNewTaskTitle(""); } }}
                  placeholder="Task title..."
                  className="flex-1 text-xs bg-bg border border-border rounded px-2.5 py-1.5 text-text placeholder:text-text-muted focus:outline-none focus:border-accent"
                />
                <button
                  type="button"
                  onClick={() => void handleAddTask("__empty__")}
                  disabled={!newTaskTitle.trim()}
                  className="px-2 py-1 text-xs text-accent hover:bg-accent/10 rounded disabled:opacity-30"
                >
                  Add
                </button>
              </div>
            ) : (
              <button
                type="button"
                onClick={() => { setAddingSection("__empty__"); setNewTaskTitle(""); }}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs text-text-muted hover:text-accent transition-colors w-full"
              >
                <Plus size={12} />
                Add task
              </button>
            )}
          </div>
        )}
      </div>

      {/* Pagination */}
      {totalPages > 1 && (
        <div className="flex items-center justify-between px-3 py-2 border-t border-border bg-surface-2 rounded-b-md flex-shrink-0">
          <span className="text-[11px] text-text-muted">
            {currentPage * PAGE_SIZE + 1}–{Math.min((currentPage + 1) * PAGE_SIZE, filtered.length)} of {filtered.length}
          </span>
          <div className="flex items-center gap-1">
            <button type="button" onClick={() => setCurrentPage(p => Math.max(0, p - 1))} disabled={currentPage === 0} className="p-1 rounded text-text-muted hover:text-text hover:bg-surface disabled:opacity-30">
              <ChevronLeft size={14} />
            </button>
            <span className="text-[11px] text-text-muted px-2">{currentPage + 1} / {totalPages}</span>
            <button type="button" onClick={() => setCurrentPage(p => Math.min(totalPages - 1, p + 1))} disabled={currentPage >= totalPages - 1} className="p-1 rounded text-text-muted hover:text-text hover:bg-surface disabled:opacity-30">
              <ChevronRight size={14} />
            </button>
          </div>
        </div>
      )}

      {/* Click-away listener for priority dropdown */}
      {priorityDropdownId && (
        <div className="fixed inset-0 z-10" onClick={() => setPriorityDropdownId(null)} />
      )}
    </div>
  );
}
