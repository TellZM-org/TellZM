"use client";

import { useState } from "react";
import {
  CheckSquare,
  Plus,
  X,
  RotateCcw,
  Lock,
  LockOpen,
  Flag,
  GripVertical,
} from "lucide-react";
import {
  DndContext,
  closestCenter,
  PointerSensor,
  useSensor,
  useSensors,
  type DragEndEvent,
} from "@dnd-kit/core";
import {
  SortableContext,
  arrayMove,
  useSortable,
  verticalListSortingStrategy,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useViewOnly } from "../access/ViewOnly";
import { api, errorText } from "../../lib/api-client";
import { useToast } from "../ui/Toast";
import {
  useToggleChecklistItem,
  useToggleChecklistItemMandatory,
  useFlagChecklistItem,
} from "../../hooks/useChecklist";

type ChecklistItem = {
  id: string;
  title: string;
  isCompleted: boolean;
  isRecurring: boolean;
  sortOrder: number;
  mandatory?: boolean;
  flagCount?: number;
};

type ChecklistSectionProps = {
  taskId: string;
  items: ChecklistItem[];
  onRefresh: () => void;
};

export function ChecklistSection({ taskId, items, onRefresh }: ChecklistSectionProps) {
  const isViewOnly = useViewOnly();
  const { toast } = useToast();
  const [newTitle, setNewTitle] = useState("");
  const [isAdding, setIsAdding] = useState(false);
  const [orderedIds, setOrderedIds] = useState<string[] | null>(null);

  const toggleMutation = useToggleChecklistItem(taskId);
  const mandatoryMutation = useToggleChecklistItemMandatory(taskId);
  const flagMutation = useFlagChecklistItem(taskId);

  // Allow local reorder during a drag without waiting for the server round-trip
  const visibleItems = orderedIds
    ? (orderedIds.map((id) => items.find((i) => i.id === id)).filter(Boolean) as ChecklistItem[])
    : items;

  const completed = visibleItems.filter((i) => i.isCompleted).length;
  const total = visibleItems.length;
  const progress = total > 0 ? (completed / total) * 100 : 0;
  const blockingMandatory = visibleItems.filter((i) => i.mandatory && !i.isCompleted);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));

  const handleDragEnd = async (e: DragEndEvent) => {
    const { active, over } = e;
    if (!over || active.id === over.id) return;
    const ids = visibleItems.map((i) => i.id);
    const oldIdx = ids.indexOf(active.id as string);
    const newIdx = ids.indexOf(over.id as string);
    if (oldIdx < 0 || newIdx < 0) return;
    const next = arrayMove(ids, oldIdx, newIdx);
    setOrderedIds(next);

    // Compute new sortOrder values: simple monotonic ramp 1, 2, 3...
    // Backend's reorderItems verifies all IDs belong to the task and accepts any float.
    const payload = next.map((id, i) => ({ id, sortOrder: (i + 1) * 1024 }));
    try {
      await api.post(`/tasks/${taskId}/checklist/reorder`, { items: payload });
      onRefresh();
    } catch {
      setOrderedIds(null); // rollback to server order
    }
  };

  const addItem = async () => {
    if (!newTitle.trim()) return;
    try {
      await api.post(`/tasks/${taskId}/checklist`, { title: newTitle.trim() });
    } catch (err) {
      toast("error", errorText(err, "The item could not be added. Try again."));
      return;
    }
    setNewTitle("");
    setIsAdding(false);
    onRefresh();
  };

  const deleteItem = async (itemId: string) => {
    try {
      await api.delete(`/tasks/${taskId}/checklist/${itemId}`);
    } catch (err) {
      toast("error", errorText(err, "The item could not be deleted. Try again."));
    }
    onRefresh();
  };

  const completeAll = () => {
    for (const item of visibleItems.filter((i) => !i.isCompleted)) {
      toggleMutation.mutate({ itemId: item.id, isCompleted: true });
    }
  };

  return (
    <div className="px-4 py-3 border-b border-border">
      {/* Header + progress */}
      <button onClick={completeAll} disabled={isViewOnly} className="flex items-center gap-2 mb-2 group">
        <CheckSquare size={16} className="text-text-muted" />
        <span className="text-sm font-medium text-text">Checklist</span>
        <span className="text-xs text-text-muted">{completed}/{total}</span>
      </button>
      <div className="w-full h-1.5 bg-surface-2 rounded-full mb-3">
        <div
          className="h-full bg-success rounded-full transition-all"
          style={{ width: `${progress}%` }}
        />
      </div>

      {blockingMandatory.length > 0 && (
        <div className="mb-3 px-2 py-1.5 rounded border border-warning/40 bg-warning/10 text-xs text-warning flex items-start gap-1.5">
          <Lock size={12} className="mt-0.5 flex-shrink-0" />
          <span>
            {blockingMandatory.length} mandatory{" "}
            {blockingMandatory.length === 1 ? "item" : "items"} must be checked before this task
            can be completed.
          </span>
        </div>
      )}

      {/* Items */}
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
        <SortableContext items={visibleItems.map((i) => i.id)} strategy={verticalListSortingStrategy}>
          <div className="space-y-1">
            {visibleItems.map((item) => (
              <SortableChecklistRow
                key={item.id}
                item={item}
                onToggle={() =>
                  toggleMutation.mutate({ itemId: item.id, isCompleted: !item.isCompleted })
                }
                onToggleMandatory={() =>
                  mandatoryMutation.mutate({ itemId: item.id, mandatory: !item.mandatory })
                }
                onFlag={() => flagMutation.mutate({ itemId: item.id })}
                onDelete={() => deleteItem(item.id)}
              />
            ))}
          </div>
        </SortableContext>
      </DndContext>

      {/* Add item */}
      {isViewOnly ? null : isAdding ? (
        <div className="mt-2">
          <input
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") void addItem();
              if (e.key === "Escape") setIsAdding(false);
            }}
            onBlur={() => setIsAdding(false)}
            autoFocus
            placeholder="Item title..."
            className="w-full px-2 py-1 text-sm bg-surface border border-border rounded text-text placeholder:text-text-muted focus:outline-none focus:border-accent"
          />
        </div>
      ) : (
        <button
          onClick={() => setIsAdding(true)}
          className="flex items-center gap-1 mt-2 text-xs text-text-muted hover:text-text"
        >
          <Plus size={14} /> Add item
        </button>
      )}
    </div>
  );
}

function SortableChecklistRow({
  item,
  onToggle,
  onToggleMandatory,
  onFlag,
  onDelete,
}: {
  item: ChecklistItem;
  onToggle: () => void;
  onToggleMandatory: () => void;
  onFlag: () => void;
  onDelete: () => void;
}) {
  const isViewOnly = useViewOnly();
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: item.id,
    disabled: isViewOnly,
  });
  const blocking = item.mandatory && !item.isCompleted;
  const flagged = (item.flagCount ?? 0) > 0;

  return (
    <div
      ref={setNodeRef}
      style={{
        transform: CSS.Transform.toString(transform),
        transition,
        opacity: isDragging ? 0.5 : 1,
      }}
      className={`flex items-center gap-2 group py-0.5 px-1 -mx-1 rounded ${blocking ? "bg-warning/5" : ""}`}
    >
      {!isViewOnly && (
        <button
          {...attributes}
          {...listeners}
          className="opacity-0 group-hover:opacity-100 text-text-muted cursor-grab active:cursor-grabbing"
          title="Drag to reorder"
        >
          <GripVertical size={12} />
        </button>
      )}
      <input
        type="checkbox"
        checked={item.isCompleted}
        onChange={onToggle}
        disabled={isViewOnly}
        aria-label={item.title}
        className="rounded border-border accent-accent"
      />
      <span
        className={`text-sm flex-1 ${item.isCompleted ? "line-through text-text-muted" : "text-text"}`}
      >
        {item.title}
      </span>
      {item.isRecurring && (
        <span title="Recurring" className="inline-flex">
          <RotateCcw size={12} className="text-text-muted" />
        </span>
      )}
      {!isViewOnly && (
        <>
          <button
            onClick={onFlag}
            className={`opacity-0 group-hover:opacity-100 transition-opacity ${
              flagged ? "opacity-100 text-warning" : "text-text-muted hover:text-warning"
            }`}
            title={
              flagged
                ? `Flagged as confusing (${item.flagCount} ${item.flagCount === 1 ? "person" : "people"})`
                : "Flag as confusing"
            }
          >
            <Flag size={12} />
          </button>
          <button
            onClick={onToggleMandatory}
            className={`opacity-0 group-hover:opacity-100 transition-opacity ${
              item.mandatory ? "opacity-100 text-warning" : "text-text-muted hover:text-warning"
            }`}
            title={
              item.mandatory ? "Mandatory — task cannot complete until checked" : "Mark as mandatory"
            }
          >
            {item.mandatory ? <Lock size={12} /> : <LockOpen size={12} />}
          </button>
          <button
            onClick={onDelete}
            className="opacity-0 group-hover:opacity-100 text-text-muted hover:text-danger"
          >
            <X size={14} />
          </button>
        </>
      )}
    </div>
  );
}
