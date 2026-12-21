"use client";
import { useCallback, useMemo } from "react";
import { useSensors, useSensor, PointerSensor, type DragEndEvent } from "@dnd-kit/core";
import { arrayMove } from "@dnd-kit/sortable";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "../../lib/api-client";
import {
  flattenTaskTree,
  computeIndentTarget,
  computeOutdentTarget,
} from "../../lib/task-hierarchy";

type TaskWithHierarchy = {
  id: string;
  parentTaskId?: string | null;
  sortOrder?: number;
  sectionId?: string | null;
  subSectionId?: string | null;
};

export function useTaskHierarchy<T extends TaskWithHierarchy>(
  projectId: string,
  tasks: T[],
) {
  const qc = useQueryClient();
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
  );

  const tree = useMemo(() => flattenTaskTree(tasks), [tasks]);

  const taskById = useMemo(() => {
    const m = new Map<string, T>();
    for (const t of tasks) m.set(t.id, t);
    return m;
  }, [tasks]);

  const saveOrder = useCallback(
    async (
      items: Array<{ id: string; parentTaskId: string | null }>,
      overrideSection?: { id: string; sectionId: string | null; subSectionId: string | null },
    ) => {
      const enriched = items.map((it) => {
        if (overrideSection && it.id === overrideSection.id) {
          return {
            ...it,
            sectionId: overrideSection.sectionId,
            subSectionId: overrideSection.subSectionId,
          };
        }
        const task = taskById.get(it.id);
        return {
          ...it,
          sectionId: task?.sectionId ?? null,
          subSectionId: task?.subSectionId ?? null,
        };
      });

      // Optimistic: snapshot all cached task lists, apply the new
      // parent/section/sortOrder locally so the table/list refreshes
      // *before* the server responds. The reorder endpoint returns just
      // { reordered: true } — there's no payload to wait on for state.
      const queries = qc.getQueriesData<Array<Record<string, unknown>>>({
        queryKey: ["tasks", projectId],
      });
      const previous: Array<[unknown, unknown]> = [];
      const positionById = new Map<string, number>();
      enriched.forEach((it, idx) => positionById.set(it.id, idx));
      for (const [key, list] of queries) {
        if (!Array.isArray(list)) continue;
        previous.push([key, list]);
        const updateById = new Map(enriched.map((e) => [e.id, e]));
        qc.setQueryData(
          key as readonly unknown[],
          list.map((t) => {
            const upd = updateById.get(t["id"] as string);
            if (!upd) return t;
            return {
              ...t,
              parentTaskId: upd.parentTaskId,
              sectionId: upd.sectionId,
              subSectionId: upd.subSectionId,
              sortOrder: (positionById.get(t["id"] as string) ?? 0) * 1000,
            };
          }),
        );
      }

      try {
        await api.post<{ reordered: true }>(`/projects/${projectId}/tasks/reorder`, {
          items: enriched,
        });
      } catch (err) {
        for (const [key, prev] of previous) qc.setQueryData(key as readonly unknown[], prev);
        throw err;
      }
      // Background reconcile — server is source of truth.
      void qc.invalidateQueries({ queryKey: ["tasks", projectId] });
    },
    [projectId, qc, taskById],
  );

  const handleDragEnd = useCallback(
    (event: DragEndEvent) => {
      const { active, over, delta } = event;
      const activeIdx = tree.findIndex((n) => n.task.id === active.id);
      if (activeIdx < 0) return;

      const INDENT_THRESHOLD = 24;
      const horizontalSteps = Math.round(delta.x / INDENT_THRESHOLD);

      // Case 1: pure horizontal drag (no vertical move) → indent/outdent
      if (!over || active.id === over.id) {
        if (horizontalSteps > 0) {
          const newParentId = computeIndentTarget(tree, active.id as string);
          if (!newParentId) return;
          const items = tree.map((n) => ({
            id: n.task.id,
            parentTaskId:
              n.task.id === active.id ? newParentId : n.task.parentTaskId ?? null,
          }));
          void saveOrder(items);
          return;
        }
        if (horizontalSteps < 0) {
          const newParentId = computeOutdentTarget(tasks, tree, active.id as string);
          if (newParentId === undefined) return;
          const items = tree.map((n) => ({
            id: n.task.id,
            parentTaskId:
              n.task.id === active.id ? newParentId : n.task.parentTaskId ?? null,
          }));
          void saveOrder(items);
          return;
        }
        return;
      }

      // Case 2: vertical reorder (with optional horizontal indent)
      const overIdx = tree.findIndex((n) => n.task.id === over.id);
      if (overIdx < 0) return;
      const reordered = arrayMove(tree, activeIdx, overIdx);
      const items = reordered.map((n) => {
        if (n.task.id !== active.id) {
          return { id: n.task.id, parentTaskId: n.task.parentTaskId ?? null };
        }
        let newParentId: string | null = n.task.parentTaskId ?? null;
        if (horizontalSteps > 0) {
          const myNewIdx = reordered.findIndex((r) => r.task.id === active.id);
          if (myNewIdx > 0) newParentId = reordered[myNewIdx - 1]!.task.id;
        } else if (horizontalSteps < 0 && n.task.parentTaskId) {
          const parent = tasks.find((t) => t.id === n.task.parentTaskId);
          newParentId = parent?.parentTaskId ?? null;
        }
        return { id: n.task.id, parentTaskId: newParentId };
      });

      // Cross-section drop: if the user dragged a task onto a task in a
      // different (sub-)section, move the active task into that section.
      const activeTask = taskById.get(active.id as string);
      const overTask = taskById.get(over.id as string);
      let overrideSection: { id: string; sectionId: string | null; subSectionId: string | null } | undefined;
      if (activeTask && overTask) {
        const sectionChanged = (activeTask.sectionId ?? null) !== (overTask.sectionId ?? null);
        const subSectionChanged = (activeTask.subSectionId ?? null) !== (overTask.subSectionId ?? null);
        if (sectionChanged || subSectionChanged) {
          overrideSection = {
            id: active.id as string,
            sectionId: overTask.sectionId ?? null,
            subSectionId: overTask.subSectionId ?? null,
          };
        }
      }

      void saveOrder(items, overrideSection);
    },
    [tree, tasks, taskById, saveOrder],
  );

  const handleIndent = useCallback(
    (taskId: string) => {
      const newParentId = computeIndentTarget(tree, taskId);
      if (!newParentId) return;
      const items = tree.map((n) => ({
        id: n.task.id,
        parentTaskId:
          n.task.id === taskId ? newParentId : n.task.parentTaskId ?? null,
      }));
      void saveOrder(items);
    },
    [tree, saveOrder],
  );

  const handleOutdent = useCallback(
    (taskId: string) => {
      const newParentId = computeOutdentTarget(tasks, tree, taskId);
      if (newParentId === undefined) return;
      const items = tree.map((n) => ({
        id: n.task.id,
        parentTaskId:
          n.task.id === taskId ? newParentId : n.task.parentTaskId ?? null,
      }));
      void saveOrder(items);
    },
    [tasks, tree, saveOrder],
  );

  const canIndent = useCallback(
    (taskId: string) => computeIndentTarget(tree, taskId) !== null,
    [tree],
  );
  const canOutdent = useCallback(
    (taskId: string) => computeOutdentTarget(tasks, tree, taskId) !== undefined,
    [tasks, tree],
  );

  return { tree, sensors, handleDragEnd, handleIndent, handleOutdent, canIndent, canOutdent };
}
