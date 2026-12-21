"use client";

import { useQueryClient, useMutation } from "@tanstack/react-query";
import { api } from "../lib/api-client";

type SectionLike = {
  id: string;
  sortOrder?: number | null;
  parentSectionId?: string | null;
};

type CachedSection = SectionLike & Record<string, unknown>;

/**
 * Persist a new order for a project's sections. Optimistic — the React Query
 * cache is updated immediately so the views re-render before the network
 * round trip completes. On error the previous snapshot is restored.
 */
export function useSectionReorder(projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (orderedIds: string[]) =>
      api.post(`/projects/${projectId}/sections/reorder`, {
        sections: orderedIds.map((id, idx) => ({ id, sortOrder: (idx + 1) * 1000 })),
      }),
    onMutate: async (orderedIds) => {
      await qc.cancelQueries({ queryKey: ["sections", projectId] });
      const previous = qc.getQueryData<CachedSection[]>(["sections", projectId]);
      if (previous) {
        qc.setQueryData<CachedSection[]>(
          ["sections", projectId],
          previous.map((s) => {
            const idx = orderedIds.indexOf(s.id);
            return idx >= 0 ? { ...s, sortOrder: (idx + 1) * 1000 } : s;
          }),
        );
      }
      return { previous };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.previous) {
        qc.setQueryData(["sections", projectId], ctx.previous);
      }
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["sections", projectId] });
      void qc.invalidateQueries({ queryKey: ["tasks", projectId] });
    },
  });
}

/**
 * Reparent a section. Optimistic: cache is patched immediately; tasks
 * attached to this section via subSectionId get their `sectionId` pointed
 * at the new parent locally (the server cascade mirrors this).
 */
export function useSectionReparent(projectId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ sectionId, parentSectionId }: { sectionId: string; parentSectionId: string | null }) =>
      api.patch(`/sections/${sectionId}`, { parentSectionId }),
    onMutate: async ({ sectionId, parentSectionId }) => {
      await Promise.all([
        qc.cancelQueries({ queryKey: ["sections", projectId] }),
        qc.cancelQueries({ queryKey: ["tasks", projectId] }),
      ]);
      const prevSections = qc.getQueryData<CachedSection[]>(["sections", projectId]);
      const prevTaskCaches: Array<[unknown, unknown]> = [];
      if (prevSections) {
        qc.setQueryData<CachedSection[]>(
          ["sections", projectId],
          prevSections.map((s) => (s.id === sectionId ? { ...s, parentSectionId } : s)),
        );
      }
      // Patch every tasks-list variant in the cache so the kanban/list/table
      // views pick up the new sectionId for tasks attached to the moved
      // section as a milestone. The query key shape is
      // ["tasks", projectId, includeSubtasks-flag, includeChecklists-flag].
      const taskQueries = qc.getQueriesData<Array<Record<string, unknown>>>({
        queryKey: ["tasks", projectId],
      });
      for (const [key, data] of taskQueries) {
        if (!Array.isArray(data)) continue;
        prevTaskCaches.push([key, data]);
        const next = data.map((t) =>
          t["subSectionId"] === sectionId ? { ...t, sectionId: parentSectionId } : t,
        );
        qc.setQueryData(key as readonly unknown[], next);
      }
      return { prevSections, prevTaskCaches };
    },
    onError: (_err, _vars, ctx) => {
      if (ctx?.prevSections) {
        qc.setQueryData(["sections", projectId], ctx.prevSections);
      }
      for (const [key, prev] of ctx?.prevTaskCaches ?? []) {
        qc.setQueryData(key as readonly unknown[], prev);
      }
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["sections", projectId] });
      void qc.invalidateQueries({ queryKey: ["tasks", projectId] });
    },
  });
}

/**
 * Given the FULL section list (parents + milestones) and a (activeId, overId)
 * pair from dnd-kit, return the new ordered id array — clamped so milestones
 * never escape their parent section. Returns null when the move would land
 * outside the same scope.
 */
export function computeSectionReorder(
  sections: SectionLike[],
  activeId: string,
  overId: string,
): string[] | null {
  if (activeId === overId) return null;
  const active = sections.find((s) => s.id === activeId);
  const over = sections.find((s) => s.id === overId);
  if (!active || !over) return null;
  const activeParent = active.parentSectionId ?? null;
  const overParent = over.parentSectionId ?? null;
  if (activeParent !== overParent) return null;

  const scopeIds = sections
    .filter((s) => (s.parentSectionId ?? null) === activeParent)
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
    .map((s) => s.id);
  const from = scopeIds.indexOf(activeId);
  const to = scopeIds.indexOf(overId);
  if (from < 0 || to < 0 || from === to) return null;

  const next = scopeIds.slice();
  next.splice(from, 1);
  next.splice(to, 0, activeId);

  const others = sections
    .filter((s) => (s.parentSectionId ?? null) !== activeParent)
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
    .map((s) => s.id);
  return [...next, ...others];
}
