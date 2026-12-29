"use client";

import { useState, useEffect, useCallback, use } from "react";
import { useRouter } from "next/navigation";
import { personName } from "../../../../../src/lib/person-name";
import { useIsGuest, useMemberNames, useWorkspaces, useWorkspaceMembers } from "../../../../../src/hooks/useWorkspace";
import { Refused } from "../../../../../src/components/access/ViewOnly";
import { useReach } from "../../../../../src/hooks/useCapabilities";
import { ViewOnlyNotice } from "../../../../../src/components/ui/ViewOnlyNotice";
import {
  useRoutine,
  useUpdateRoutine,
  useAddRoutineTask,
  useUpdateRoutineTask,
  useDeleteRoutineTask,
  useInviteParticipant,
  useRemoveParticipant,
  useRoutineRuns,
  useDeleteRoutineRun,
  useDeleteRunStep,
  useStartRun,
  useCompleteRunTask,
  useStepRefusal,
  useReorderRoutineTasks,
} from "../../../../../src/hooks/useRoutines";
import type { UpdateRoutineInput } from "@axon/shared-types";
import { DebouncedRemoteInput } from "../../../../../src/components/forms/DebouncedRemoteInput";
import {
  ArrowLeft,
  Loader2,
  Plus,
  Trash2,
  Play,
  X,
  UserPlus,
  Calendar,
  GripVertical,
  Circle,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronLeft,
  FileText,
  Power,
  GitBranch,
} from "lucide-react";
import Link from "next/link";
import { useDebouncedRemoteField } from "../../../../../src/hooks/useDebouncedRemoteField";
import { MarkdownField } from "../../../../../src/components/ui/MarkdownField";
import { Markdown } from "../../../../../src/components/ui/Markdown";
import {
  DndContext,
  closestCenter,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  arrayMove,
  SortableContext,
  verticalListSortingStrategy,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { RoutineRunTaskCard } from "../../../../../src/components/routines/RoutineRunTaskCard";
import { RoutineMetrics } from "../../../../../src/components/routines/RoutineMetrics";
import { TaskConfigEditor } from "../../../../../src/components/routines/TaskConfigEditor";
import { EntityCalendarLinker } from "../../../../../src/components/calendar/EntityCalendarLinker";
import type {
  RoutineTaskDTO,
  RoutineRunTaskDTO,
  RequiredWhen,
} from "@axon/shared-types";
import { useCompanySlug } from "../../../../../src/hooks/useCompanySlug";

const FREQUENCY_OPTIONS = [
  { value: "MINUTELY", label: "Every N Minutes" },
  { value: "HOURLY", label: "Hourly" },
  { value: "DAILY", label: "Daily" },
  { value: "WEEKLY", label: "Weekly" },
  { value: "BIWEEKLY", label: "Bi-weekly" },
  { value: "MONTHLY", label: "Monthly" },
  { value: "QUARTERLY", label: "Quarterly" },
  { value: "YEARLY", label: "Yearly" },
];

const PRIORITY_OPTIONS = [
  { value: "URGENT", label: "Urgent", color: "#F87171" },
  { value: "HIGH", label: "High", color: "#FB923C" },
  { value: "MEDIUM", label: "Medium", color: "#FBBF24" },
  { value: "LOW", label: "Low", color: "#60A5FA" },
  { value: "NONE", label: "None", color: "#888884" },
];

const DAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const TASK_TYPE_OPTIONS = [
  { value: "CONFIRMATION", label: "Confirmation" },
  { value: "DATA_COLLECTION", label: "Data Collection" },
  { value: "APPROVAL", label: "Approval" },
  { value: "VALIDATION", label: "Validation" },
  { value: "REVIEW", label: "Review" },
  { value: "CALCULATION", label: "Calculation" },
];

type TaskNode = { task: RoutineTaskDTO; depth: number };

function flattenTree(tasks: RoutineTaskDTO[]): TaskNode[] {
  const byParent = new Map<string | null, RoutineTaskDTO[]>();
  for (const t of tasks) {
    const key = t.parentId ?? null;
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key)!.push(t);
  }
  for (const arr of byParent.values()) arr.sort((a, b) => a.sortOrder - b.sortOrder);

  const result: TaskNode[] = [];
  const walk = (parentId: string | null, depth: number) => {
    const children = byParent.get(parentId) ?? [];
    for (const child of children) {
      result.push({ task: child, depth });
      walk(child.id, depth + 1);
    }
  };
  walk(null, 0);
  return result;
}

type SortableTaskRowProps = {
  mayEdit: boolean;
  task: RoutineTaskDTO;
  depth: number;
  isEditing: boolean;
  editTitle: string;
  onStartEdit: () => void;
  onChangeEditTitle: (v: string) => void;
  onSaveEdit: () => void;
  onCancelEdit: () => void;
  onTaskTypeChange: (v: string) => void;
  onAssigneeChange: (v: string) => void;
  onConfigChange: (config: Record<string, unknown>) => void;
  onDescriptionChange: (description: string | null) => void;
  onActiveChange: (isActive: boolean) => void;
  onRequiredWhenChange: (requiredWhen: RequiredWhen | null) => void;
  onDelete: () => void;
  onIndent: () => void;
  onOutdent: () => void;
  canIndent: boolean;
  canOutdent: boolean;
  participants: Array<{
    userId: string;
    user: { id: string; name: string | null };
  }>;
  siblingTasks: Array<{ id: string; title: string; taskType: string }>;
  descriptionExpanded: boolean;
  onToggleDescription: () => void;
};

/** Status options offered to the user when picking a conditional trigger for
 *  step types that complete with a discrete status (approval/validation/review/
 *  confirmation). The values match what TaskCompletionForm writes. */
const STATUS_TRIGGER_OPTIONS: Array<{
  forType: string;
  value: string;
  label: string;
}> = [
  { forType: "APPROVAL", value: "rejected", label: "No (Rejected)" },
  { forType: "APPROVAL", value: "approved", label: "Yes (Approved)" },
  { forType: "VALIDATION", value: "failed", label: "No (Failed)" },
  { forType: "VALIDATION", value: "passed", label: "Yes (Passed)" },
  { forType: "REVIEW", value: "rejected", label: "No (Rejected)" },
  { forType: "REVIEW", value: "reviewed", label: "Reviewed" },
  { forType: "CONFIRMATION", value: "rejected", label: "No (Rejected)" },
  { forType: "CONFIRMATION", value: "confirmed", label: "Yes (Confirmed)" },
];

function ConditionalEditor({
  task,
  siblingTasks,
  onSave,
  onCancel,
}: {
  task: RoutineTaskDTO;
  siblingTasks: Array<{ id: string; title: string; taskType: string }>;
  onSave: (next: RequiredWhen | null) => void;
  onCancel: () => void;
}) {
  const initial = task.requiredWhen ?? null;
  const candidates = siblingTasks.filter((s) => s.id !== task.id);
  const [sourceTaskId, setSourceTaskId] = useState<string>(
    initial?.sourceTaskId ?? candidates[0]?.id ?? "",
  );
  const source = candidates.find((s) => s.id === sourceTaskId);
  const sourceType = source?.taskType ?? "";
  const isCalc = sourceType === "CALCULATION";

  const [statusValue, setStatusValue] = useState<string>(() => {
    if (initial?.when.type === "status") return initial.when.equals;
    const first = STATUS_TRIGGER_OPTIONS.find((o) => o.forType === sourceType);
    return first?.value ?? "rejected";
  });

  type CalcOp = "eq" | "gt" | "lt" | "gte" | "lte" | "between";
  const [calcOp, setCalcOp] = useState<CalcOp>(
    initial?.when.type === "calculation" ? initial.when.op : "gt",
  );
  const [calcValue, setCalcValue] = useState<string>(() =>
    initial?.when.type === "calculation" ? String(initial.when.value) : "0",
  );
  const [calcValue2, setCalcValue2] = useState<string>(() =>
    initial?.when.type === "calculation" && initial.when.value2 !== undefined
      ? String(initial.when.value2)
      : "0",
  );

  const handleSave = () => {
    if (!sourceTaskId || !source) {
      onSave(null);
      return;
    }
    if (isCalc) {
      const v = Number(calcValue);
      if (Number.isNaN(v)) return;
      const v2 = Number(calcValue2);
      onSave({
        sourceTaskId,
        when: {
          type: "calculation",
          op: calcOp,
          value: v,
          ...(calcOp === "between" && !Number.isNaN(v2) ? { value2: v2 } : {}),
        },
      });
    } else {
      onSave({
        sourceTaskId,
        when: { type: "status", equals: statusValue },
      });
    }
  };

  const statusOptions = STATUS_TRIGGER_OPTIONS.filter(
    (o) => o.forType === sourceType,
  );

  return (
    <div className="ml-9 mr-2 mb-2 mt-1 rounded-md border border-warning/40 bg-warning/5 p-2 text-xs space-y-2">
      <div className="flex items-center gap-2 text-warning">
        <GitBranch size={12} />
        <span className="font-medium">Required when…</span>
      </div>

      <div className="flex items-center gap-1.5">
        <span className="text-text-muted">Source step:</span>
        <select
          value={sourceTaskId}
          onChange={(e) => setSourceTaskId(e.target.value)}
          className="flex-1 px-1.5 py-0.5 text-xs bg-surface border border-border rounded text-text outline-none focus:border-accent"
        >
          <option value="">— pick a step —</option>
          {candidates.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title} ({c.taskType})
            </option>
          ))}
        </select>
      </div>

      {source && (
        <div className="flex items-center gap-1.5 flex-wrap">
          <span className="text-text-muted">Trigger when result is</span>
          {isCalc ? (
            <>
              <select
                value={calcOp}
                onChange={(e) =>
                  setCalcOp(e.target.value as typeof calcOp)
                }
                className="px-1.5 py-0.5 text-xs bg-surface border border-border rounded text-text outline-none focus:border-accent"
              >
                <option value="eq">= equal to</option>
                <option value="gt">&gt; greater than</option>
                <option value="lt">&lt; less than</option>
                <option value="gte">≥ at least</option>
                <option value="lte">≤ at most</option>
                <option value="between">between</option>
              </select>
              <input
                type="number"
                value={calcValue}
                onChange={(e) => setCalcValue(e.target.value)}
                className="w-20 px-1.5 py-0.5 text-xs bg-surface border border-border rounded text-text outline-none focus:border-accent"
              />
              {calcOp === "between" && (
                <>
                  <span className="text-text-muted">and</span>
                  <input
                    type="number"
                    value={calcValue2}
                    onChange={(e) => setCalcValue2(e.target.value)}
                    className="w-20 px-1.5 py-0.5 text-xs bg-surface border border-border rounded text-text outline-none focus:border-accent"
                  />
                </>
              )}
            </>
          ) : statusOptions.length > 0 ? (
            <select
              value={statusValue}
              onChange={(e) => setStatusValue(e.target.value)}
              className="px-1.5 py-0.5 text-xs bg-surface border border-border rounded text-text outline-none focus:border-accent"
            >
              {statusOptions.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          ) : (
            <span className="text-text-muted italic">
              Source step type ({sourceType}) has no status trigger configured.
            </span>
          )}
        </div>
      )}

      <div className="flex items-center justify-end gap-2 pt-1">
        {initial && (
          <button
            type="button"
            onClick={() => onSave(null)}
            className="px-2 py-1 text-[11px] text-danger hover:underline mr-auto"
          >
            Clear condition
          </button>
        )}
        <button
          type="button"
          onClick={onCancel}
          className="px-2 py-1 text-[11px] text-text-muted hover:text-text"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={handleSave}
          className="px-2 py-1 text-[11px] font-medium text-bg bg-warning hover:bg-warning/90 rounded"
        >
          Save
        </button>
      </div>
    </div>
  );
}

function SortableTaskRow({
  mayEdit,
  task,
  depth,
  isEditing,
  editTitle,
  onStartEdit,
  onChangeEditTitle,
  onSaveEdit,
  onCancelEdit,
  onTaskTypeChange,
  onAssigneeChange,
  onConfigChange,
  onDescriptionChange,
  onActiveChange,
  onRequiredWhenChange,
  onDelete,
  onIndent,
  onOutdent,
  canIndent,
  canOutdent,
  participants,
  siblingTasks,
  descriptionExpanded,
  onToggleDescription,
}: SortableTaskRowProps) {
  const [showConditional, setShowConditional] = useState(false);
  const isActive = task.isActive !== false;
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: task.id, disabled: !mayEdit });

  const style = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.4 : 1,
    paddingLeft: 8 + depth * 24,
  };

  const hasDescription = !!task.description && task.description.trim().length > 0;
  // Local buffer for the markdown editor so typing isn't disrupted by upstream
  // refetches; we flush on blur.
  const [descDraft, setDescDraft] = useState(task.description ?? "");
  useEffect(() => {
    if (!descriptionExpanded) setDescDraft(task.description ?? "");
  }, [task.description, descriptionExpanded]);

  return (
    <div
      ref={setNodeRef}
      style={style}
      className={`rounded-md hover:bg-surface-2 group transition-colors ${
        isActive ? "" : "opacity-50"
      }`}
    >
      <fieldset disabled={!mayEdit} className="min-w-0 m-0 border-0 p-0 flex items-center gap-2 pr-2 py-1.5">
        <button
          type="button"
          className="text-text-muted/40 opacity-0 group-hover:opacity-100 cursor-grab active:cursor-grabbing touch-none"
          {...attributes}
          {...listeners}
          aria-label="Drag to reorder"
        >
          <GripVertical size={14} />
        </button>
        <Circle size={14} className="text-text-muted/50 flex-shrink-0" />

        {isEditing ? (
          <input
            value={editTitle}
            onChange={(e) => onChangeEditTitle(e.target.value)}
            onBlur={onSaveEdit}
            onKeyDown={(e) => {
              if (e.key === "Enter") onSaveEdit();
              if (e.key === "Escape") onCancelEdit();
            }}
            autoFocus
            className="flex-1 bg-transparent text-sm text-text outline-none"
          />
        ) : (
          <span onClick={mayEdit ? onStartEdit : undefined} className={`flex-1 text-sm text-text ${mayEdit ? "cursor-text" : ""}`}>
            {task.title}
          </span>
        )}

      <select
        value={task.taskType ?? "CONFIRMATION"}
        onChange={(e) => onTaskTypeChange(e.target.value)}
        className="text-[10px] text-accent bg-accent/10 px-1.5 py-0.5 rounded border-none outline-none cursor-pointer appearance-none"
        title="Step type"
      >
        {TASK_TYPE_OPTIONS.map((t) => (
          <option key={t.value} value={t.value}>{t.label}</option>
        ))}
      </select>

      {(task.taskType === "DATA_COLLECTION" || task.taskType === "CALCULATION") && (
        <TaskConfigEditor
          taskType={task.taskType}
          stepTitle={task.title}
          config={(task.config ?? null) as Record<string, unknown> | null}
          onConfigChange={onConfigChange}
          siblingTasks={siblingTasks}
        />
      )}

      <select
        value={task.assigneeId ?? ""}
        onChange={(e) => onAssigneeChange(e.target.value)}
        className="text-[10px] text-text-muted bg-surface-2 px-1.5 py-0.5 rounded border-none outline-none cursor-pointer appearance-none max-w-[120px] truncate"
        title="Assignee"
      >
        <option value="">Unassigned</option>
        {participants.map((p) => (
          <option key={p.userId} value={p.userId}>
            {personName(p.user)}
          </option>
        ))}
      </select>

      <button
        onClick={onOutdent}
        disabled={!canOutdent}
        className="p-1 rounded opacity-0 group-hover:opacity-100 text-text-muted hover:text-accent transition-all disabled:opacity-0 disabled:pointer-events-none"
        title="Outdent"
      >
        <ChevronLeft size={12} />
      </button>
      <button
        onClick={onIndent}
        disabled={!canIndent}
        className="p-1 rounded opacity-0 group-hover:opacity-100 text-text-muted hover:text-accent transition-all disabled:opacity-0 disabled:pointer-events-none"
        title="Indent"
      >
        <ChevronRight size={12} />
      </button>

      <button
        type="button"
        onClick={onToggleDescription}
        title={
          hasDescription
            ? descriptionExpanded
              ? "Hide instructions"
              : "Show instructions"
            : "Add instructions"
        }
        className={`p-1 rounded transition-all ${
          hasDescription
            ? "opacity-100 text-accent hover:text-accent-hover"
            : "opacity-0 group-hover:opacity-100 text-text-muted hover:text-accent"
        }`}
      >
        <FileText size={12} />
      </button>

      <button
        type="button"
        onClick={() => setShowConditional((v) => !v)}
        title={
          task.requiredWhen
            ? "This step is conditional — click to edit"
            : "Make this step conditional on another step's outcome"
        }
        className={`p-1 rounded transition-all ${
          task.requiredWhen
            ? "opacity-100 text-warning hover:text-warning/80"
            : "opacity-0 group-hover:opacity-100 text-text-muted hover:text-warning"
        }`}
      >
        <GitBranch size={12} />
      </button>

      <button
        type="button"
        onClick={() => onActiveChange(!isActive)}
        title={
          isActive
            ? "Active — included in new runs. Click to deactivate."
            : "Inactive — skipped in new runs. Click to reactivate."
        }
        className={`p-1 rounded transition-all ${
          isActive
            ? "opacity-0 group-hover:opacity-100 text-text-muted hover:text-text"
            : "opacity-100 text-warning hover:text-warning/80"
        }`}
      >
        <Power size={12} />
      </button>

      <button
        onClick={onDelete}
        className="p-1 rounded opacity-0 group-hover:opacity-100 text-text-muted hover:text-danger transition-all"
      >
        <Trash2 size={12} />
      </button>
      </fieldset>

      {showConditional && (
        <ConditionalEditor
          task={task}
          siblingTasks={siblingTasks}
          onSave={(next) => {
            onRequiredWhenChange(next);
            setShowConditional(false);
          }}
          onCancel={() => setShowConditional(false)}
        />
      )}

      {!isActive && (
        <div className="pl-9 pb-1 text-[10px] uppercase tracking-wider text-warning">
          Inactive — skipped in new runs
        </div>
      )}

      {descriptionExpanded ? (
        <div className="pb-2 pl-9 pr-2">
          <MarkdownField
            value={descDraft}
            onChange={setDescDraft}
            placeholder="Add instructions, links, or guidelines for this step..."
            rows={3}
            maxRows={12}
          />
          <div className="mt-1 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => {
                setDescDraft(task.description ?? "");
                onToggleDescription();
              }}
              className="px-2 py-1 text-[11px] text-text-muted hover:text-text"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                const next = descDraft.trim();
                if (next === (task.description ?? "")) {
                  onToggleDescription();
                  return;
                }
                onDescriptionChange(next.length === 0 ? null : next);
                onToggleDescription();
              }}
              className="px-2 py-1 text-[11px] font-medium text-white bg-accent hover:bg-accent-hover rounded"
            >
              Save
            </button>
          </div>
        </div>
      ) : hasDescription ? (
        <div
          onClick={mayEdit ? onToggleDescription : undefined}
          className={`pb-2 pl-9 pr-2 text-xs text-text-muted ${mayEdit ? "hover:text-text cursor-text" : ""}`}
          title={mayEdit ? "Click to edit instructions" : undefined}
        >
          <Markdown source={task.description!} />
        </div>
      ) : null}
    </div>
  );
}

export default function RoutineDetailPage(props: { params: Promise<{ workspaceSlug: string; routineId: string }> }) {
  const params = use(props.params);
  const companySlug = useCompanySlug();
  const router = useRouter();
  const { data: workspaces } = useWorkspaces();
  const workspace = workspaces?.find((w) => w.slug === params.workspaceSlug);
  const workspaceId = workspace?.id ?? "";

  const { data: routine, isLoading } = useRoutine(params.routineId);
  const refused = useReach(workspaceId || undefined, "manage_routines", "routines")(routine?.creatorId);
  const mayEdit = refused === undefined;
  const memberNames = useMemberNames(workspaceId || undefined);
  const isGuest = useIsGuest(workspaceId || undefined);
  const { data: members } = useWorkspaceMembers(workspaceId);
  const { data: runs } = useRoutineRuns(params.routineId);
  const deleteRun = useDeleteRoutineRun(params.routineId);
  const deleteRunStep = useDeleteRunStep(params.routineId);

  const updateMutation = useUpdateRoutine(params.routineId, workspaceId);
  const routineNameField = useDebouncedRemoteField({
    remoteValue: routine?.name ?? "",
    onPersist: (name) => updateMutation.mutateAsync({ name }),
  });
  const routineDescriptionField = useDebouncedRemoteField({
    remoteValue: routine?.description ?? "",
    onPersist: (description) => updateMutation.mutateAsync({ description: description.trim() ? description : null }),
  });
  const addTaskMutation = useAddRoutineTask(params.routineId, workspaceId);
  const deleteTaskMutation = useDeleteRoutineTask(params.routineId, workspaceId);
  const updateTaskMutation = useUpdateRoutineTask(params.routineId);
  const inviteMutation = useInviteParticipant(params.routineId);
  const removeMutation = useRemoveParticipant(params.routineId);
  const startRunMutation = useStartRun(params.routineId);

  const [newTaskTitle, setNewTaskTitle] = useState("");
  const [newTaskType, setNewTaskType] = useState("CONFIRMATION");
  const [showInvite, setShowInvite] = useState(false);
  const [editingTask, setEditingTask] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [expandedRun, setExpandedRun] = useState<string | null>(null);
  const [expandedDescriptions, setExpandedDescriptions] = useState<Set<string>>(
    new Set(),
  );
  const toggleDescription = useCallback((taskId: string) => {
    setExpandedDescriptions((prev) => {
      const next = new Set(prev);
      if (next.has(taskId)) next.delete(taskId);
      else next.add(taskId);
      return next;
    });
  }, []);

  const reorderMutation = useReorderRoutineTasks(params.routineId);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
  );

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over, delta } = event;
      if (!routine) return;

      const tree = flattenTree(routine.tasks);
      const activeIdx = tree.findIndex((n) => n.task.id === active.id);
      if (activeIdx < 0) return;

      const INDENT_THRESHOLD = 24;
      const horizontalSteps = Math.round(delta.x / INDENT_THRESHOLD);

      // Case 1: same position — pure horizontal drag → indent/outdent
      if (!over || active.id === over.id) {
        if (horizontalSteps > 0) {
          // Indent: previous sibling at same depth becomes parent
          const currentDepth = tree[activeIdx]!.depth;
          let prevSiblingId: string | null = null;
          for (let i = activeIdx - 1; i >= 0; i--) {
            if (tree[i]!.depth === currentDepth) { prevSiblingId = tree[i]!.task.id; break; }
            if (tree[i]!.depth < currentDepth) break;
          }
          if (!prevSiblingId) return;
          const items = tree.map((n) => ({
            id: n.task.id,
            parentId: n.task.id === active.id ? prevSiblingId : (n.task.parentId ?? null),
          }));
          reorderMutation.mutate(items);
          return;
        }
        if (horizontalSteps < 0) {
          // Outdent: parent becomes grandparent (or null)
          const node = tree[activeIdx]!;
          if (!node.task.parentId) return;
          const parent = routine.tasks.find((t) => t.id === node.task.parentId);
          const newParentId = parent?.parentId ?? null;
          const items = tree.map((n) => ({
            id: n.task.id,
            parentId: n.task.id === active.id ? newParentId : (n.task.parentId ?? null),
          }));
          reorderMutation.mutate(items);
          return;
        }
        return;
      }

      // Case 2: vertical reorder, optionally with horizontal indent
      const overIdx = tree.findIndex((n) => n.task.id === over.id);
      if (overIdx < 0) return;

      const reordered = arrayMove(tree, activeIdx, overIdx);
      const items = reordered.map((n) => {
        if (n.task.id !== active.id) {
          return { id: n.task.id, parentId: n.task.parentId ?? null };
        }
        let newParentId = n.task.parentId ?? null;
        if (horizontalSteps > 0) {
          const myNewIdx = reordered.findIndex((r) => r.task.id === active.id);
          if (myNewIdx > 0) newParentId = reordered[myNewIdx - 1]!.task.id;
        } else if (horizontalSteps < 0 && n.task.parentId) {
          const parent = routine.tasks.find((t) => t.id === n.task.parentId);
          newParentId = parent?.parentId ?? null;
        }
        return { id: n.task.id, parentId: newParentId };
      });
      reorderMutation.mutate(items);
    },
    [routine, reorderMutation],
  );

  const handleIndent = useCallback(
    (taskId: string) => {
      if (!routine) return;
      const tree = flattenTree(routine.tasks);
      const idx = tree.findIndex((n) => n.task.id === taskId);
      if (idx <= 0) return;
      const currentDepth = tree[idx]!.depth;
      // Find previous sibling at same depth
      let prevSibling: RoutineTaskDTO | null = null;
      for (let i = idx - 1; i >= 0; i--) {
        if (tree[i]!.depth === currentDepth) {
          prevSibling = tree[i]!.task;
          break;
        }
        if (tree[i]!.depth < currentDepth) break;
      }
      if (!prevSibling) return;
      const newParentId = prevSibling.id;
      const items = tree.map((n) => ({
        id: n.task.id,
        parentId: n.task.id === taskId ? newParentId : (n.task.parentId ?? null),
      }));
      reorderMutation.mutate(items);
    },
    [routine, reorderMutation],
  );

  const handleOutdent = useCallback(
    (taskId: string) => {
      if (!routine) return;
      const tree = flattenTree(routine.tasks);
      const node = tree.find((n) => n.task.id === taskId);
      if (!node || !node.task.parentId) return;
      const parent = routine.tasks.find((t) => t.id === node.task.parentId);
      const newParentId = parent?.parentId ?? null;
      const items = tree.map((n) => ({
        id: n.task.id,
        parentId: n.task.id === taskId ? newParentId : (n.task.parentId ?? null),
      }));
      reorderMutation.mutate(items);
    },
    [routine, reorderMutation],
  );

  const handleAddTask = () => {
    if (!newTaskTitle.trim()) return;
    addTaskMutation.mutate({
      title: newTaskTitle.trim(),
      taskType: newTaskType as "DATA_COLLECTION" | "CALCULATION" | "CONFIRMATION" | "VALIDATION" | "REVIEW" | "APPROVAL",
    });
    setNewTaskTitle("");
    setNewTaskType("CONFIRMATION");
  };

  const handleStartEdit = (taskId: string, title: string) => {
    setEditingTask(taskId);
    setEditTitle(title);
  };

  const handleSaveEdit = (taskId: string) => {
    if (editTitle.trim()) {
      // When renaming a DATA_COLLECTION step, also update the field name to match
      const task = routine?.tasks.find((t) => t.id === taskId);
      const isDataCollection = task?.taskType === "DATA_COLLECTION";
      const existingConfig = (task?.config ?? null) as Record<string, unknown> | null;
      const existingFields = Array.isArray(existingConfig?.fields) ? existingConfig!.fields as Array<{ name: string; type: string; options?: string[] }> : [];

      if (isDataCollection && existingFields.length > 0) {
        updateTaskMutation.mutate({
          taskId,
          data: {
            title: editTitle.trim(),
            config: { fields: [{ ...existingFields[0], name: editTitle.trim() }] },
          },
        });
      } else {
        updateTaskMutation.mutate({ taskId, data: { title: editTitle.trim() } });
      }
    }
    setEditingTask(null);
  };

  const handleInvite = (userId: string) => {
    inviteMutation.mutate({ userId });
    setShowInvite(false);
  };

  const activeRun = runs?.find((r) => r.status === "IN_PROGRESS" || r.status === "PENDING");

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 size={24} className="animate-spin text-text-muted" />
      </div>
    );
  }

  if (!routine) {
    return (
      <div className="flex items-center justify-center h-full text-text-muted">
        Routine not found
      </div>
    );
  }

  const existingParticipantIds = new Set(routine.participants.map((p) => p.userId));
  const availableMembers = members?.filter((m) => !existingParticipantIds.has(m.user.id)) ?? [];

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center gap-3 px-6 py-4 border-b border-border">
        <Link
          href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/routines`}
          className="p-1.5 rounded-md text-text-muted hover:text-text hover:bg-surface-2 transition-colors no-underline"
        >
          <ArrowLeft size={16} />
        </Link>
        <div className="w-px h-5 bg-border" />
        <input
          type="text"
          aria-label="Name of the routine"
          {...routineNameField.inputProps}
          readOnly={!mayEdit}
          className="flex-1 bg-transparent text-lg font-semibold text-text outline-none"
        />
        <div className="flex items-center gap-2">
          <button
            disabled={!mayEdit}
            onClick={() => updateMutation.mutate({ isActive: !routine.isActive })}
            className={`px-3 py-1 text-xs font-medium rounded-full transition-colors ${
              routine.isActive
                ? "bg-success/10 text-success"
                : "bg-surface-2 text-text-muted"
            }`}
          >
            {routine.isActive ? "Active" : "Paused"}
          </button>
          <Refused reason={refused}><button
            onClick={() => startRunMutation.mutate()}
            disabled={!mayEdit || startRunMutation.isPending || routine.tasks.length === 0}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors disabled:opacity-50"
          >
            {startRunMutation.isPending ? (
              <Loader2 size={12} className="animate-spin" />
            ) : (
              <Play size={12} />
            )}
            Start Run
          </button></Refused>
        </div>
      </div>
      {!mayEdit && (
        <div className="px-6 pt-4">
          <ViewOnlyNotice what="routine" reason={refused} />
        </div>
      )}

      <div className="flex-1 overflow-y-auto">
        <div className="max-w-3xl mx-auto p-6 space-y-6">
          {/* Sub-calendar memberships */}
          <div className="bg-surface border border-border rounded-lg p-4">
            <EntityCalendarLinker
              workspaceId={workspaceId}
              entityType="ROUTINE"
              entityId={params.routineId}
              canEdit={!isGuest}
              compact
            />
          </div>

          {/* Settings */}
          <fieldset disabled={!mayEdit} className="min-w-0 m-0 bg-surface border border-border rounded-lg p-4 space-y-4">
            <h2 className="text-sm font-medium text-text">Schedule</h2>

            {/* Description */}
            <div>
              <label className="block text-xs text-text-muted mb-1">Description</label>
              <textarea
                {...routineDescriptionField.inputProps}
                placeholder="What is this routine about?"
                rows={2}
                className="w-full px-3 py-2 text-sm bg-bg border border-border rounded-md text-text placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent/50 resize-none"
              />
              {routineDescriptionField.saveError ? (
                <p className="text-xs text-danger mt-1" role="alert">{routineDescriptionField.saveError}</p>
              ) : null}
            </div>

            <div className="grid grid-cols-3 gap-4">
              {/* Frequency */}
              <div>
                <label className="block text-xs text-text-muted mb-1">Frequency</label>
                <select
                  value={routine.frequency}
                  onChange={(e) =>
                    updateMutation.mutate({ frequency: e.target.value as UpdateRoutineInput["frequency"] })
                  }
                  className="w-full px-3 py-1.5 text-sm bg-bg border border-border rounded-md text-text focus:outline-none focus:ring-1 focus:ring-accent/50"
                >
                  {FREQUENCY_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>
              </div>

              {/* Interval */}
              <div>
                <label className="block text-xs text-text-muted mb-1">Every N</label>
                <DebouncedRemoteInput
                  type="number"
                  min={1}
                  remoteValue={String(routine.interval)}
                  onPersist={(text) => updateMutation.mutateAsync({ interval: Math.max(1, parseInt(text, 10) || 1) })}
                  className="w-full px-3 py-1.5 text-sm bg-bg border border-border rounded-md text-text focus:outline-none focus:ring-1 focus:ring-accent/50"
                />
              </div>

              {/* Priority */}
              <div>
                <label className="block text-xs text-text-muted mb-1">Priority</label>
                <select
                  value={routine.priority}
                  onChange={(e) =>
                    updateMutation.mutate({ priority: e.target.value as UpdateRoutineInput["priority"] })
                  }
                  className="w-full px-3 py-1.5 text-sm bg-bg border border-border rounded-md text-text focus:outline-none focus:ring-1 focus:ring-accent/50"
                >
                  {PRIORITY_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>{o.label}</option>
                  ))}
                </select>
              </div>

              {/* Time of day (optional) — feature #5 */}
              <div>
                <label className="block text-xs text-text-muted mb-1">Time (optional)</label>
                <input
                  type="time"
                  value={
                    routine.runHour != null
                      ? `${String(routine.runHour).padStart(2, "0")}:${String(routine.runMinute ?? 0).padStart(2, "0")}`
                      : ""
                  }
                  onChange={(e) => {
                    const v = e.target.value;
                    if (!v) {
                      updateMutation.mutate({ runHour: null, runMinute: null });
                      return;
                    }
                    const [h, m] = v.split(":").map((n) => parseInt(n, 10));
                    updateMutation.mutate({ runHour: h, runMinute: m });
                  }}
                  className="w-full px-3 py-1.5 text-sm bg-bg border border-border rounded-md text-text focus:outline-none focus:ring-1 focus:ring-accent/50"
                />
              </div>
            </div>

            {/* Days of week (for daily/weekly — select which days to run) */}
            {(routine.frequency === "DAILY" || routine.frequency === "WEEKLY" || routine.frequency === "BIWEEKLY") && (
              <div>
                <label className="block text-xs text-text-muted mb-2">
                  {routine.frequency === "DAILY" ? "Run on days (leave empty for every day)" : "Days"}
                </label>
                <div className="flex gap-1">
                  {DAY_LABELS.map((day, i) => {
                    const selected = routine.daysOfWeek.includes(i);
                    return (
                      <button
                        key={day}
                        onClick={() => {
                          const next = selected
                            ? routine.daysOfWeek.filter((d) => d !== i)
                            : [...routine.daysOfWeek, i];
                          updateMutation.mutate({ daysOfWeek: next });
                        }}
                        className={`w-9 h-9 text-xs font-medium rounded-md transition-colors ${
                          selected
                            ? "bg-accent text-white"
                            : "bg-bg border border-border text-text-muted hover:text-text"
                        }`}
                      >
                        {day}
                      </button>
                    );
                  })}
                </div>
                <div className="flex gap-2 mt-2">
                  <button
                    type="button"
                    onClick={() => updateMutation.mutate({ daysOfWeek: [1, 2, 3, 4, 5] })}
                    className="text-[10px] text-accent hover:underline"
                  >
                    Weekdays only
                  </button>
                  <button
                    type="button"
                    onClick={() => updateMutation.mutate({ daysOfWeek: [0, 1, 2, 3, 4, 5, 6] })}
                    className="text-[10px] text-accent hover:underline"
                  >
                    Every day
                  </button>
                  <button
                    type="button"
                    onClick={() => updateMutation.mutate({ daysOfWeek: [] })}
                    className="text-[10px] text-text-muted hover:underline"
                  >
                    Clear
                  </button>
                </div>
              </div>
            )}
          </fieldset>

          {/* Tasks */}
          <div className="bg-surface border border-border rounded-lg p-4">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-sm font-medium text-text">
                Steps ({routine.tasks.length})
              </h2>
            </div>

            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
              {(() => {
                const tree = flattenTree(routine.tasks);
                return (
                  <SortableContext items={tree.map((n) => n.task.id)} strategy={verticalListSortingStrategy}>
                    <div className="space-y-1">
                      {tree.map(({ task, depth }, idx) => {
                        // canIndent: there must be a previous sibling at the same depth
                        let canIndent = false;
                        for (let i = idx - 1; i >= 0; i--) {
                          if (tree[i]!.depth === depth) { canIndent = true; break; }
                          if (tree[i]!.depth < depth) break;
                        }
                        const canOutdent = depth > 0;
                        return (
                          <SortableTaskRow
                            key={task.id}
                            mayEdit={mayEdit}
                            task={task}
                            depth={depth}
                            isEditing={editingTask === task.id}
                            editTitle={editTitle}
                            onStartEdit={() => handleStartEdit(task.id, task.title)}
                            onChangeEditTitle={setEditTitle}
                            onSaveEdit={() => handleSaveEdit(task.id)}
                            onCancelEdit={() => setEditingTask(null)}
                            onTaskTypeChange={(v) => {
                              const taskType = v as "CONFIRMATION" | "DATA_COLLECTION" | "APPROVAL" | "VALIDATION" | "REVIEW" | "CALCULATION";
                              // Auto-seed config when switching to DATA_COLLECTION or CALCULATION
                              const config =
                                taskType === "DATA_COLLECTION"
                                  ? { fields: [{ name: task.title, type: "number" }] }
                                  : taskType === "CALCULATION"
                                    ? { formula: "" }
                                    : undefined;
                              updateTaskMutation.mutate({
                                taskId: task.id,
                                data: { taskType, ...(config ? { config } : {}) },
                              });
                            }}
                            onConfigChange={(config) =>
                              updateTaskMutation.mutate({
                                taskId: task.id,
                                data: { config },
                              })
                            }
                            onAssigneeChange={(v) =>
                              updateTaskMutation.mutate({ taskId: task.id, data: { assigneeId: v || null } })
                            }
                            onDescriptionChange={(description) =>
                              updateTaskMutation.mutate({
                                taskId: task.id,
                                data: { description },
                              })
                            }
                            onActiveChange={(isActive) =>
                              updateTaskMutation.mutate({
                                taskId: task.id,
                                data: { isActive },
                              })
                            }
                            onRequiredWhenChange={(requiredWhen) =>
                              updateTaskMutation.mutate({
                                taskId: task.id,
                                data: { requiredWhen },
                              })
                            }
                            onDelete={() => deleteTaskMutation.mutate(task.id)}
                            onIndent={() => handleIndent(task.id)}
                            onOutdent={() => handleOutdent(task.id)}
                            canIndent={canIndent}
                            canOutdent={canOutdent}
                            participants={routine.participants.map((p) => ({ ...p, user: { ...p.user, name: personName(p.user, memberNames) } }))}
                            siblingTasks={routine.tasks.map((t) => ({
                              id: t.id,
                              title: t.title,
                              taskType: t.taskType ?? "CONFIRMATION",
                            }))}
                            descriptionExpanded={expandedDescriptions.has(task.id)}
                            onToggleDescription={() => toggleDescription(task.id)}
                          />
                        );
                      })}
                    </div>
                  </SortableContext>
                );
              })()}
            </DndContext>

            {/* Add task */}
            {mayEdit && <div className="flex items-center gap-2 mt-2 pt-2 border-t border-border">
              <Plus size={14} className="text-text-muted" />
              <input
                value={newTaskTitle}
                onChange={(e) => setNewTaskTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") handleAddTask();
                }}
                placeholder="Add a step..."
                className="flex-1 bg-transparent text-sm text-text placeholder:text-text-muted outline-none"
              />
              <select
                value={newTaskType}
                onChange={(e) => setNewTaskType(e.target.value)}
                className="px-2 py-1 text-[10px] bg-bg border border-border rounded text-text-muted focus:outline-none focus:ring-1 focus:ring-accent/50"
              >
                {TASK_TYPE_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
              {newTaskTitle.trim() && (
                <button
                  onClick={handleAddTask}
                  className="text-xs text-accent hover:text-accent-hover"
                >
                  Add
                </button>
              )}
            </div>}
          </div>

          {/* Participants */}
          <div className="bg-surface border border-border rounded-lg p-4">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-sm font-medium text-text">
                Participants ({routine.participants.length})
              </h2>
              {mayEdit && <button
                onClick={() => setShowInvite(!showInvite)}
                className="flex items-center gap-1 text-xs text-accent hover:text-accent-hover"
              >
                <UserPlus size={12} />
                Invite
              </button>}
            </div>

            {showInvite && availableMembers.length > 0 && (
              <div className="mb-3 p-2 bg-bg border border-border rounded-md max-h-[150px] overflow-y-auto">
                {availableMembers.map((m) => (
                  <button
                    key={m.user.id}
                    onClick={() => handleInvite(m.user.id)}
                    className="flex items-center gap-2 w-full px-2 py-1.5 text-xs text-text hover:bg-surface-2 rounded transition-colors"
                  >
                    <div className="w-5 h-5 rounded-full bg-accent/20 flex items-center justify-center text-[10px] font-medium text-accent">
                      {personName(m.user)[0]?.toUpperCase()}
                    </div>
                    <span>{personName(m.user)}</span>
                    <span className="text-text-muted ml-auto">{m.role}</span>
                  </button>
                ))}
              </div>
            )}
            {showInvite && availableMembers.length === 0 && (
              <p className="mb-3 text-xs text-text-muted">All workspace members are already participants.</p>
            )}

            <div className="space-y-1">
              {routine.participants.map((p) => (
                <div
                  key={p.id}
                  className="flex items-center gap-2 px-2 py-1.5 rounded-md hover:bg-surface-2 group transition-colors"
                >
                  <div className="w-6 h-6 rounded-full bg-accent/20 flex items-center justify-center text-xs font-medium text-accent">
                    {personName(p.user, memberNames)[0]?.toUpperCase()}
                  </div>
                  <div className="flex-1 min-w-0">
                    <span className="text-sm text-text truncate block">
                      {personName(p.user, memberNames)}
                    </span>
                  </div>
                  <span className="text-[10px] text-text-muted bg-surface-2 px-1.5 py-0.5 rounded">
                    {p.role}
                  </span>
                  {mayEdit && p.role !== "OWNER" && (
                    <button
                      onClick={() => removeMutation.mutate(p.id)}
                      className="p-1 rounded opacity-0 group-hover:opacity-100 text-text-muted hover:text-danger transition-all"
                    >
                      <X size={12} />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>

          {/* Runs */}
          <div className="bg-surface border border-border rounded-lg p-4">
            <h2 className="text-sm font-medium text-text mb-3">
              Run History
            </h2>

            {/* Active run */}
            {activeRun && (
              <ActiveRunCard
                run={activeRun}
                routineId={params.routineId}
                workspaceId={workspaceId}
                routineTasks={routine.tasks}
                creatorId={routine.creatorId}
              />
            )}

            {/* Past runs */}
            {runs && runs.length > 0 ? (
              <div className="space-y-1 mt-2">
                {runs
                  .filter((r) => r.id !== activeRun?.id)
                  .map((run) => (
                    <div key={run.id} className="group">
                      <button
                        onClick={() => setExpandedRun(expandedRun === run.id ? null : run.id)}
                        className="flex items-center gap-2 w-full px-2 py-1.5 text-xs rounded-md hover:bg-surface-2 transition-colors"
                      >
                        {expandedRun === run.id ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                        <Calendar size={12} className="text-text-muted" />
                        <span className="text-text-muted">
                          {new Date(run.scheduledAt).toLocaleDateString()}
                        </span>
                        <span
                          className={`ml-auto px-1.5 py-0.5 rounded-full text-[10px] font-medium ${
                            run.status === "COMPLETED"
                              ? "bg-success/10 text-success"
                              : run.status === "SKIPPED"
                                ? "bg-warning/10 text-warning"
                                : "bg-surface-2 text-text-muted"
                          }`}
                        >
                          {run.status.toLowerCase()}
                        </span>
                        <span className="text-text-muted">
                          {run.progress.completed}/{run.progress.total}
                        </span>
                        {mayEdit && <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            if (confirm(`Delete run from ${new Date(run.scheduledAt).toLocaleDateString()}?`)) {
                              deleteRun.mutate(run.id);
                            }
                          }}
                          disabled={deleteRun.isPending}
                          className="opacity-0 group-hover:opacity-100 p-0.5 text-text-muted hover:text-danger rounded transition-all ml-1"
                          title="Delete this run"
                        >
                          <Trash2 size={11} />
                        </button>}
                      </button>
                      {expandedRun === run.id && (
                        <div className="ml-6 mt-1 space-y-0.5">
                          {run.runTasks.map((rt) => {
                            let rawData = (rt as Record<string, unknown>).completionData;
                            if (typeof rawData === "string") { try { rawData = JSON.parse(rawData); } catch { rawData = null; } }
                            const data = (rawData && typeof rawData === "object" && !Array.isArray(rawData)) ? rawData as Record<string, unknown> : null;
                            const hasData = data && Object.keys(data).length > 0;
                            return (
                              <div key={rt.id} className="flex items-start gap-2 px-2 py-1 text-xs">
                                {rt.isCompleted ? (
                                  <CheckCircle2 size={12} className="text-success flex-shrink-0 mt-0.5" />
                                ) : (
                                  <Circle size={12} className="text-text-muted/40 flex-shrink-0 mt-0.5" />
                                )}
                                <div className="min-w-0">
                                  <span className={rt.isCompleted ? "text-text-muted line-through" : "text-text"}>
                                    {rt.title}
                                  </span>
                                  {hasData && (
                                    <span className="ml-2 text-text-muted">
                                      {Object.entries(data).map(([key, rawVal], i) => {
                                        let val = rawVal;
                                        if (typeof val === "string") { try { val = JSON.parse(val); } catch { /* keep as string */ } }
                                        if (val === null || val === undefined || (typeof val === "object" && Object.keys(val as object).length === 0)) return null;
                                        const display = typeof val === "number" ? val.toLocaleString() : String(val);
                                        return (
                                          <span key={key}>
                                            {i > 0 && <span className="mx-1">·</span>}
                                            <span className="text-text-muted">{key}: </span>
                                            <span className="text-accent tabular-nums">{display}</span>
                                          </span>
                                        );
                                      })}
                                    </span>
                                  )}
                                </div>
                                {mayEdit && <button
                                  type="button"
                                  onClick={() => deleteRunStep.mutate({ runId: run.id, runTaskId: rt.id })}
                                  disabled={deleteRunStep.isPending}
                                  className="ml-auto p-0.5 rounded text-text-muted/50 hover:text-danger hover:bg-surface-2 transition-colors disabled:opacity-50"
                                  title="Delete this step"
                                  aria-label="Delete this step"
                                >
                                  <Trash2 size={11} />
                                </button>}
                              </div>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  ))}
              </div>
            ) : (
              !activeRun && (
                <p className="text-xs text-text-muted">No runs yet. Start one to begin tracking.</p>
              )
            )}
          </div>

          {/* Metrics */}
          <div className="bg-surface border border-border rounded-lg p-4">
            <h2 className="text-sm font-medium text-text mb-3">
              Metrics
            </h2>
            <RoutineMetrics routineId={params.routineId} />
          </div>
        </div>
      </div>
    </div>
  );
}

function ActiveRunCard({
  run,
  routineId,
  workspaceId,
  routineTasks,
  creatorId,
}: {
  run: {
    id: string;
    status: string;
    runTasks: RoutineRunTaskDTO[];
    progress: { total: number; completed: number };
  };
  routineId: string;
  workspaceId: string;
  routineTasks: RoutineTaskDTO[];
  creatorId: string;
}) {
  const completeMutation = useCompleteRunTask(routineId, run.id);
  const refusedStep = useStepRefusal(workspaceId || undefined, creatorId);

  const pct = run.progress.total > 0 ? (run.progress.completed / run.progress.total) * 100 : 0;

  // Build a map of routineTaskId -> RoutineTaskDTO
  const taskMap = new Map(routineTasks.map((t) => [t.id, t]));

  // Build a set of completed routineTaskIds from run tasks
  const completedRoutineTaskIds = new Set(
    run.runTasks.filter((rt) => rt.isCompleted).map((rt) => rt.routineTaskId),
  );

  return (
    <div className="border border-accent/30 bg-accent/5 rounded-lg p-3">
      <div className="flex items-center justify-between mb-2">
        <span className="text-xs font-medium text-accent">Active Run</span>
        <span className="text-xs text-text-muted">
          {run.progress.completed}/{run.progress.total} done
        </span>
      </div>

      {/* Progress bar */}
      <div className="h-1.5 bg-surface rounded-full mb-3 overflow-hidden">
        <div
          className="h-full bg-accent rounded-full transition-all duration-300"
          style={{ width: `${pct}%` }}
        />
      </div>

      <div className="space-y-2">
        {run.runTasks.map((rt) => {
          const routineTask = taskMap.get(rt.routineTaskId);
          if (!routineTask) return null;

          // Check dependencies: all prerequisite routine tasks must be completed
          const deps = routineTask.dependencies;
          const allDepsCompleted = deps.every((depId) => completedRoutineTaskIds.has(depId));

          // Conditional rule: if this step has a `requiredWhen` clause, it
          // stays skipped (not required, hidden from the active list) until
          // the source step completes with the matching outcome. Once the
          // source matches, the step becomes required like any other.
          const conditional = routineTask.requiredWhen ?? null;
          let conditionMatched = true;
          let conditionPending = false;
          if (conditional) {
            const srcRunTask = run.runTasks.find(
              (x) => x.routineTaskId === conditional.sourceTaskId,
            );
            if (!srcRunTask || !srcRunTask.isCompleted) {
              conditionMatched = false;
              conditionPending = true;
            } else if (conditional.when.type === "status") {
              conditionMatched = srcRunTask.completionStatus === conditional.when.equals;
            } else if (conditional.when.type === "calculation") {
              const cd = srcRunTask.completionData as Record<string, unknown> | null;
              const raw = cd?.result ?? cd?.value;
              const n = typeof raw === "number" ? raw : Number(raw);
              if (Number.isNaN(n)) {
                conditionMatched = false;
              } else {
                const { op, value, value2 } = conditional.when;
                conditionMatched =
                  op === "eq" ? n === value :
                  op === "gt" ? n > value :
                  op === "lt" ? n < value :
                  op === "gte" ? n >= value :
                  op === "lte" ? n <= value :
                  op === "between" ? value2 !== undefined && n >= Math.min(value, value2) && n <= Math.max(value, value2) :
                  false;
              }
            }
          }

          // Hide skipped conditional steps entirely (the user shouldn't even
          // see them clogging the run). Pending ones are shown with a "waiting"
          // hint so users know they MAY appear. Already-auto-skipped steps
          // (the backend marks them isCompleted=true with status auto_skipped
          // once the source step completes with a non-matching outcome) are
          // also hidden from the list.
          if (!rt.isCompleted && conditional && !conditionMatched && !conditionPending) {
            return null;
          }
          if (rt.isCompleted && rt.completionStatus === "auto_skipped") {
            return null;
          }

          const isLocked =
            !rt.isCompleted &&
            (!allDepsCompleted || (conditional ? !conditionMatched : false));

          const missingDeps = deps
            .filter((depId) => !completedRoutineTaskIds.has(depId))
            .map((depId) => taskMap.get(depId)?.title ?? "Unknown step");

          const sourceTitle = conditional
            ? taskMap.get(conditional.sourceTaskId)?.title ?? "another step"
            : null;
          const notMine = rt.isCompleted ? undefined : refusedStep(routineTask.assigneeId);
          const lockReason = notMine ?? (missingDeps.length > 0
            ? `Waiting for: ${missingDeps.join(", ")}`
            : conditional && conditionPending
              ? `Conditional — waiting for "${sourceTitle}" to complete`
              : undefined);

          return (
            <RoutineRunTaskCard
              key={rt.id}
              runTask={{
                id: rt.id,
                routineTaskId: rt.routineTaskId,
                isCompleted: rt.isCompleted,
                completedAt: rt.completedAt,
                completedById: rt.completedById,
                completionData: rt.completionData ?? undefined,
                completionStatus: rt.completionStatus ?? undefined,
                title: rt.title,
              }}
              routineTask={{
                taskType: routineTask.taskType,
                config: routineTask.config,
                assigneeId: routineTask.assigneeId,
                assignee: routineTask.assignee
                  ? { name: routineTask.assignee.name }
                  : undefined,
              }}
              isLocked={isLocked || notMine !== undefined}
              lockReason={lockReason}
              onComplete={(data) => {
                completeMutation.mutate({
                  runTaskId: rt.id,
                  completed: true,
                  completionData: data.completionData,
                  completionStatus: data.completionStatus,
                });
              }}
            />
          );
        })}
      </div>
    </div>
  );
}
