"use client";

import { useState } from "react";
import { useParams } from "next/navigation";
import { MoreHorizontal, Copy, Trash2, FolderInput, CopyPlus, Lock, Clock, Tag, X } from "lucide-react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { DatePicker } from "../ui/DatePicker";
import { MemberPicker } from "../ui/MemberPicker";
import { BucketPicker } from "../buckets/BucketPicker";
import { TeamPicker } from "../teams/TeamPicker";
import { taskPath } from "@axon/shared-types";
import { useUpdateTask, useDeleteTask, type TaskDetailData } from "../../hooks/useTasks";
import { useCompanySlug } from "../../hooks/useCompanySlug";
import { useSections } from "../../hooks/useProjects";
import { useReopenTask } from "../../hooks/useProcessTemplates";
import { useToast } from "../ui/Toast";
import { ApiError, api } from "../../lib/api-client";
import { ErrorReasonModal } from "../process/ErrorReasonModal";
import { STATUS_COLUMNS } from "../../lib/group-by";

type ChecklistBlockedDetails = {
  blockingItems: Array<{ id: string; title: string; sortOrder: number }>;
};


const PRIORITIES = [
  { value: "URGENT", label: "Urgent", color: "bg-priority-urgent" },
  { value: "HIGH", label: "High", color: "bg-priority-high" },
  { value: "MEDIUM", label: "Medium", color: "bg-priority-medium" },
  { value: "LOW", label: "Low", color: "bg-priority-low" },
  { value: "NONE", label: "None", color: "bg-priority-none" },
];

const STANDARD_STATUSES = STATUS_COLUMNS.map((s) => ({ value: s.key, label: s.label }));

type TaskTagEntry = { tag: { id: string; name: string; color: string | null } };

type TaskHeaderProps = {
  task: TaskDetailData & { startDate?: string | null; teamId?: string | null; estimateMinutes?: number | null; tags?: TaskTagEntry[] };
  members: { userId: string; name: string | null; avatarUrl: string | null }[];
  onOpenTask: (taskId: string) => void;
  onClose: () => void;
};

export function TaskHeader({ task, members, onOpenTask, onClose }: TaskHeaderProps) {
  const taskId = task.id;
  // The project is closed to the person: nothing that needs more of it than this task.
  const taskOnly = task.access === "assignment";
  const statuses = task.project?.statuses ?? STANDARD_STATUSES;
  const params = useParams<{ workspaceSlug?: string }>();
  const companySlug = useCompanySlug();
  const [title, setTitle] = useState(task.title);
  const [isEditingTitle, setIsEditingTitle] = useState(false);
  const [blockedItems, setBlockedItems] = useState<ChecklistBlockedDetails["blockingItems"] | null>(null);
  const [reopenPrompt, setReopenPrompt] = useState<{ targetStatus: string } | null>(null);
  const updateTask = useUpdateTask();
  const deleteTask = useDeleteTask();
  const reopenTask = useReopenTask();
  const queryClient = useQueryClient();
  const { toast } = useToast();

  const handleDeleteTask = () => {
    if (!window.confirm(`Delete "${task.title}"? Subtasks, comments, checklist items and attachments will be deleted with it. You can restore from Trash within 30 days.`)) {
      return;
    }
    deleteTask.mutate(taskId, {
      onSuccess: () => {
        toast("success", "Task deleted — restore from Trash within 30 days");
        onClose();
      },
      onError: (err: unknown) => {
        const msg = err instanceof ApiError ? err.message : "Failed to delete task";
        toast("error", msg);
      },
    });
  };

  const handleDuplicateTask = async () => {
    try {
      const dupe = await api.post<{ id: string }>(`/tasks/${taskId}/duplicate`, {});
      void queryClient.invalidateQueries({ queryKey: ["tasks"] });
      toast("success", "Task duplicated");
      // Open the new task so the user lands in its detail panel.
      if (dupe?.id) onOpenTask(dupe.id);
    } catch (err) {
      const msg = err instanceof ApiError ? err.message : "Failed to duplicate";
      toast("error", msg);
    }
  };

  const handleCopyLink = async () => {
    try {
      const path = params?.workspaceSlug ? taskPath(params.workspaceSlug, taskId, companySlug) : window.location.pathname;
      await navigator.clipboard.writeText(`${window.location.origin}${path}`);
      toast("success", "Link copied to clipboard");
    } catch {
      toast("error", "Could not copy link");
    }
  };

  const currentStatus = task.status;
  // Whether this task belongs to a process template instance — used to decide
  // if the reopen reason is required vs. optional.
  const projectProcessTemplateId = task.project?.processTemplateId ?? null;

  // Checklist completion % — shown next to the status badge so the user sees
  // process progress without scrolling to the checklist section.
  const checklistItems = task.checklistItems ?? [];
  const checklistTotal = checklistItems.length;
  const checklistDone = checklistItems.filter((i) => i.isCompleted).length;
  const checklistPct =
    checklistTotal > 0 ? Math.round((checklistDone / checklistTotal) * 100) : null;

  const saveTitle = () => {
    setIsEditingTitle(false);
    if (title.trim() && title !== task.title) {
      updateTask.mutate({ taskId, data: { title: title.trim() } });
    }
  };

  // Mandatory-checklist enforcement (feature 031, FR-003 / SC-006):
  // when a status change is rejected by the API with CHECKLIST_BLOCKED,
  // surface the list of blocking items so the user knows what to check.
  const changeStatus = (next: string) => {
    setBlockedItems(null);
    // Reopen flow (feature 031, FR-019): if the task is currently in a
    // terminal status and the user picks a non-terminal status, prompt for
    // an error reason before applying.
    const isReopen =
      (currentStatus === "done" || currentStatus === "completed") &&
      next !== "done" &&
      next !== "completed";
    if (isReopen) {
      setReopenPrompt({ targetStatus: next });
      return;
    }
    updateTask.mutate(
      { taskId, data: { status: next } },
      {
        onError: (err) => {
          if (err instanceof ApiError && err.code === "CHECKLIST_BLOCKED") {
            const details = err.details as ChecklistBlockedDetails | undefined;
            setBlockedItems(details?.blockingItems ?? []);
          }
        },
      },
    );
  };

  const submitReopen = (
    reasonCategory: Parameters<typeof reopenTask.mutate>[0]["reasonCategory"],
    reasonNote: string | undefined,
  ) => {
    setReopenPrompt(null);
    reopenTask.mutate({ taskId, reasonCategory, reasonNote });
  };

  return (
    <div className="p-4 border-b border-border space-y-3">
      {/* Title */}
      {isEditingTitle ? (
        <input
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onBlur={saveTitle}
          onKeyDown={(e) => { if (e.key === "Enter") saveTitle(); }}
          autoFocus
          className="w-full text-lg font-semibold bg-transparent text-text border-b border-accent outline-none"
        />
      ) : (
        <h2
          onClick={() => setIsEditingTitle(true)}
          className="text-lg font-semibold text-text cursor-text hover:text-accent transition-colors"
        >
          {title}
        </h2>
      )}

      {/* Field row */}
      <div className="flex flex-wrap items-center gap-2">
        {/* Priority */}
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button className="flex items-center gap-1.5 px-2 py-1 text-xs rounded-md text-text-muted hover:bg-surface-2">
              <div className={`w-2 h-2 rounded-full ${PRIORITIES.find((p) => p.value === task.priority)?.color ?? "bg-priority-none"}`} />
              {task.priority}
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content className="bg-surface border border-border rounded-lg shadow-lg p-1 z-50" sideOffset={4}>
              {PRIORITIES.map((p) => (
                <DropdownMenu.Item
                  key={p.value}
                  onClick={() => updateTask.mutate({ taskId, data: { priority: p.value } })}
                  className="flex items-center gap-2 px-2 py-1.5 text-sm text-text rounded-md hover:bg-surface-2 cursor-pointer outline-none"
                >
                  <div className={`w-2 h-2 rounded-full ${p.color}`} />
                  {p.label}
                </DropdownMenu.Item>
              ))}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>

        {/* Status */}
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button className="px-2 py-0.5 text-xs rounded-full bg-surface-2 text-text hover:bg-accent/20 transition-colors">
              {statuses.find((s) => s.value === task.status)?.label ?? task.status}
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content className="bg-surface border border-border rounded-lg shadow-lg p-1 z-50" sideOffset={4}>
              {statuses.map((s) => (
                <DropdownMenu.Item
                  key={s.value}
                  onClick={() => changeStatus(s.value)}
                  className="px-2 py-1.5 text-sm text-text rounded-md hover:bg-surface-2 cursor-pointer outline-none"
                >
                  {s.label}
                </DropdownMenu.Item>
              ))}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>

        {/* Checklist progress (feature 031, FR-004) */}
        {checklistPct !== null && (
          <div
            className="flex items-center gap-1.5"
            title={`${checklistDone}/${checklistTotal} checklist items complete`}
          >
            <div className="w-12 h-1.5 bg-surface-2 rounded-full overflow-hidden">
              <div
                className={`h-full transition-all ${checklistPct === 100 ? "bg-success" : "bg-accent"}`}
                style={{ width: `${checklistPct}%` }}
              />
            </div>
            <span className="text-[10px] text-text-muted tabular-nums">{checklistPct}%</span>
          </div>
        )}

        {/* Assignee */}
        <MemberPicker
          members={members}
          value={task.assigneeId}
          projectId={taskOnly ? undefined : task.projectId}
          workspaceId={task.workspaceId}
          onChange={(userId) => updateTask.mutate({ taskId, data: { assigneeId: userId } })}
        />

        {/* Due date */}
        <DatePicker
          value={task.dueDate ? new Date(task.dueDate) : null}
          onChange={(date) => updateTask.mutate({ taskId, data: { dueDate: date?.toISOString() ?? null } })}
          placeholder="Due date"
        />

        {/* Bucket (private per-user) */}
        <BucketPicker entityType="TASK" entityId={taskId} />

        {/* Team (workspace-level) */}
        <TeamPicker
          workspaceId={task.workspaceId}
          entityType="task"
          entityId={taskId}
          currentTeamId={task.teamId ?? null}
          compact
        />

        {/* Start date */}
        <DatePicker
          value={task.startDate ? new Date(task.startDate) : null}
          onChange={(date) => updateTask.mutate({ taskId, data: { startDate: date?.toISOString() ?? null } })}
          placeholder="Start date"
        />

        {/* Estimate */}
        <EstimateInput
          value={task.estimateMinutes ?? null}
          onChange={(mins) => updateTask.mutate({ taskId, data: { estimateMinutes: mins } })}
        />
      </div>

      {/* Second row: Section, Tags */}
      <div className="flex flex-wrap items-center gap-2">
        {/* Section */}
        {!taskOnly && (
          <SectionPicker
            projectId={task.projectId}
            sectionId={task.sectionId}
            subSectionId={task.subSectionId}
            onChange={(sectionId, subSectionId) => updateTask.mutate({ taskId, data: { sectionId, subSectionId } })}
          />
        )}

        {/* Tags */}
        <TagManager
          taskId={taskId}
          workspaceId={task.workspaceId}
          currentTags={task.tags ?? []}
        />

        {/* Overflow menu */}
        {/* (placeholder anchor) */}
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button className="p-1 rounded text-text-muted hover:text-text hover:bg-surface-2 ml-auto">
              <MoreHorizontal size={16} />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content className="bg-surface border border-border rounded-lg shadow-lg p-1 z-50 w-48" sideOffset={4} align="end">
              {!taskOnly && (
                <DropdownMenu.Item
                  onSelect={() => { void handleDuplicateTask(); }}
                  className="flex items-center gap-2 px-2 py-1.5 text-sm text-text rounded-md hover:bg-surface-2 cursor-pointer outline-none"
                >
                  <CopyPlus size={14} /> Duplicate
                </DropdownMenu.Item>
              )}
              <DropdownMenu.Item
                onSelect={() => { void handleCopyLink(); }}
                className="flex items-center gap-2 px-2 py-1.5 text-sm text-text rounded-md hover:bg-surface-2 cursor-pointer outline-none"
              >
                <Copy size={14} /> Copy link
              </DropdownMenu.Item>
              <DropdownMenu.Separator className="h-px bg-border my-1" />
              <DropdownMenu.Item
                onSelect={handleDeleteTask}
                className="flex items-center gap-2 px-2 py-1.5 text-sm text-danger rounded-md hover:bg-surface-2 cursor-pointer outline-none"
              >
                <Trash2 size={14} /> Delete
              </DropdownMenu.Item>
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
      </div>

      {blockedItems && blockedItems.length > 0 && (
        <div className="px-3 py-2 rounded border border-warning/40 bg-warning/10 text-xs text-warning">
          <div className="flex items-center gap-1.5 font-medium mb-1">
            <Lock size={12} />
            Cannot complete: mandatory checklist items unchecked
          </div>
          <ul className="ml-4 list-disc space-y-0.5">
            {blockedItems.map((item) => (
              <li key={item.id}>{item.title}</li>
            ))}
          </ul>
        </div>
      )}

      <ErrorReasonModal
        open={!!reopenPrompt}
        required={!!projectProcessTemplateId}
        taskTitle={title}
        onCancel={() => setReopenPrompt(null)}
        onSubmit={submitReopen}
      />
    </div>
  );
}

function EstimateInput({ value, onChange }: { value: number | null; onChange: (v: number | null) => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value ? String(value) : "");
  const display = value ? (value >= 60 ? `${Math.floor(value / 60)}h ${value % 60 > 0 ? `${value % 60}m` : ""}` : `${value}m`) : null;
  if (editing) {
    return (
      <input
        type="number"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={() => { setEditing(false); onChange(draft ? parseInt(draft, 10) || null : null); }}
        onKeyDown={(e) => { if (e.key === "Enter") { setEditing(false); onChange(draft ? parseInt(draft, 10) || null : null); } if (e.key === "Escape") setEditing(false); }}
        autoFocus
        placeholder="minutes"
        className="w-20 px-2 py-1 text-xs bg-surface-2 border border-border rounded text-text outline-none"
      />
    );
  }
  return (
    <button type="button" onClick={() => { setDraft(value ? String(value) : ""); setEditing(true); }} className="flex items-center gap-1 px-2 py-1 text-xs text-text-muted hover:bg-surface-2 rounded-md">
      <Clock size={12} />
      {display ?? "Estimate"}
    </button>
  );
}

function SectionPicker({ projectId, sectionId, subSectionId, onChange }: {
  projectId: string;
  sectionId: string | null;
  subSectionId: string | null;
  onChange: (sectionId: string | null, subSectionId: string | null) => void;
}) {
  const { data: sections = [] } = useSections(projectId);
  const allSections = sections as Array<{ id: string; name: string; parentSectionId?: string | null }>;
  const parents = allSections.filter((s) => !s.parentSectionId);
  const currentSection = allSections.find((s) => s.id === sectionId);
  const currentSub = allSections.find((s) => s.id === subSectionId);

  return (
    <div className="flex items-center gap-1">
      <select
        value={sectionId ?? ""}
        onChange={(e) => onChange(e.target.value || null, null)}
        className="px-2 py-1 text-xs bg-surface-2 border border-border rounded text-text outline-none max-w-[140px]"
      >
        <option value="">No section</option>
        {parents.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
      </select>
      {sectionId && allSections.some((s) => s.parentSectionId === sectionId) && (
        <select
          value={subSectionId ?? ""}
          onChange={(e) => onChange(sectionId, e.target.value || null)}
          className="px-2 py-1 text-xs bg-surface-2 border border-border rounded text-text outline-none max-w-[140px]"
        >
          <option value="">No milestone</option>
          {allSections.filter((s) => s.parentSectionId === sectionId).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
        </select>
      )}
    </div>
  );
}

function TagManager({ taskId, workspaceId, currentTags }: {
  taskId: string;
  workspaceId: string;
  currentTags: TaskTagEntry[];
}) {
  const [adding, setAdding] = useState(false);
  const qc = useQueryClient();
  const { data: allTags } = useQuery({
    queryKey: ["tags", workspaceId],
    queryFn: () => api.get<Array<{ id: string; name: string; color: string | null }>>(`/workspaces/${workspaceId}/tags`),
    enabled: !!workspaceId && adding,
  });
  const addTag = useMutation({
    mutationFn: (tagId: string) => api.post(`/tasks/${taskId}/tags/${tagId}`),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["task", taskId] }); },
  });
  const removeTag = useMutation({
    mutationFn: (tagId: string) => api.delete(`/tasks/${taskId}/tags/${tagId}`),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["task", taskId] }); },
  });

  const currentIds = new Set(currentTags.map((t) => t.tag.id));
  const available = (allTags ?? []).filter((t) => !currentIds.has(t.id));

  return (
    <div className="flex items-center gap-1 flex-wrap">
      <Tag size={12} className="text-text-muted shrink-0" />
      {currentTags.map((t) => (
        <span key={t.tag.id} className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] rounded border border-border bg-surface-2 text-text">
          {t.tag.color && <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: t.tag.color }} />}
          {t.tag.name}
          <button type="button" onClick={() => removeTag.mutate(t.tag.id)} className="hover:text-danger"><X size={8} /></button>
        </span>
      ))}
      {adding ? (
        <select
          autoFocus
          value=""
          onChange={(e) => { if (e.target.value) addTag.mutate(e.target.value); setAdding(false); }}
          onBlur={() => setAdding(false)}
          className="px-1 py-0.5 text-[10px] bg-surface-2 border border-border rounded text-text outline-none"
        >
          <option value="">Select tag...</option>
          {available.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
      ) : (
        <button type="button" onClick={() => setAdding(true)} className="text-[10px] text-accent hover:text-accent-hover">+ tag</button>
      )}
    </div>
  );
}
