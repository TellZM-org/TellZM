/**
 * Column-driven project tree.
 *
 * Groups are derived strictly from task values: `task.sectionId` defines the
 * first level, `task.subSectionId` the second level. Task hierarchy
 * (parentTaskId) nests inside a group but never crosses group boundaries — a
 * child whose parent is in a different (section, sub-section) is promoted to a
 * root inside its own group.
 */

export type ProjectTreeNodeKind = "section" | "milestone" | "task";

export type ProjectTreeNode = {
  kind: ProjectTreeNodeKind;
  id: string;
  parentId: string | null;
  depth: number;
  code: string;
  hasChildren: boolean;
  ancestors: string[];
  /** For task nodes the task record; for group nodes the section record or synthetic stub. */
  data: unknown;
};

type SectionLike = {
  id: string;
  name: string;
  color?: string | null;
  isMilestone?: boolean;
  /** When set, the section is a sub-section under its parent. Top-level sections
   *  have this null/undefined. */
  parentSectionId?: string | null;
  sortOrder?: number;
};

type TaskLike = {
  id: string;
  sectionId?: string | null;
  subSectionId?: string | null;
  parentTaskId?: string | null;
  sortOrder?: number;
};

const NO_SECTION = "__no_section__";
const NO_SUB = "__no_sub__";
const groupKey = (sec: string | null | undefined, sub: string | null | undefined) =>
  `${sec ?? NO_SECTION}::${sub ?? NO_SUB}`;

export function flattenProjectTree<S extends SectionLike, T extends TaskLike>(
  sections: S[],
  tasks: T[],
): ProjectTreeNode[] {
  const sectionById = new Map<string, S>();
  for (const s of sections) sectionById.set(s.id, s);

  const taskById = new Map<string, T>();
  for (const t of tasks) taskById.set(t.id, t);

  // Group tasks by (sectionId, subSectionId) pair
  const byGroup = new Map<string, T[]>();
  for (const t of tasks) {
    const k = groupKey(t.sectionId, t.subSectionId);
    if (!byGroup.has(k)) byGroup.set(k, []);
    byGroup.get(k)!.push(t);
  }
  for (const arr of byGroup.values()) {
    arr.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  }

  // A child is considered nested only when its parent is in the same group.
  const isSameGroup = (a: T, b: T) =>
    (a.sectionId ?? null) === (b.sectionId ?? null) &&
    (a.subSectionId ?? null) === (b.subSectionId ?? null);

  // Section ordering — a section is "top-level" when it has no parentSectionId.
  // We deliberately use parentSectionId rather than `isMilestone` because
  // `isMilestone` has been used inconsistently in older clones/templates and
  // can be inverted; the parent link is canonical.
  const topSections = sections
    .filter((s) => !s.parentSectionId)
    .slice()
    .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));

  const result: ProjectTreeNode[] = [];

  const walkTask = (
    task: T,
    depth: number,
    prefix: string,
    idx: number,
    ancestors: string[],
    groupSections: T[],
  ): void => {
    const code = prefix ? `${prefix}.${idx}` : `${idx}`;
    // Only children that share the same group AND whose parentTaskId points to this task
    const children = groupSections
      .filter((c) => c.parentTaskId === task.id)
      .slice()
      .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
    result.push({
      kind: "task",
      id: task.id,
      parentId: task.parentTaskId ?? null,
      depth,
      code,
      hasChildren: children.length > 0,
      ancestors,
      data: task,
    });
    const nextAncestors = [...ancestors, task.id];
    children.forEach((child, i) => {
      walkTask(child, depth + 1, code, i + 1, nextAncestors, groupSections);
    });
  };

  const emitGroupTasks = (
    groupTasks: T[],
    startDepth: number,
    prefix: string,
    ancestors: string[],
    startIdx: number,
  ): number => {
    // A task is a "root" of this group if:
    //  - parentTaskId is null, OR
    //  - parentTaskId points to a task that's missing or in a different group
    const roots = groupTasks.filter((t) => {
      if (!t.parentTaskId) return true;
      const parent = taskById.get(t.parentTaskId);
      if (!parent) return true;
      return !isSameGroup(parent, t);
    });
    roots.forEach((task, i) => {
      walkTask(task, startDepth, prefix, startIdx + i + 1, ancestors, groupTasks);
    });
    return roots.length;
  };

  // Top-level keys include all non-milestone sections in order, then any unknown
  // section IDs referenced by tasks, then the orphan bucket.
  const knownSecIds = new Set(topSections.map((s) => s.id));
  const referencedSecIds = new Set<string>();
  for (const t of tasks) {
    if (t.sectionId) referencedSecIds.add(t.sectionId);
  }
  // Extras: any section a task references that we don't already have as a
  // top-level node and isn't a sub-section under a known top-level section.
  const extraSecIds = [...referencedSecIds].filter(
    (id) => !knownSecIds.has(id) && !sectionById.get(id)?.parentSectionId,
  );
  const orderedTopKeys: (string | null)[] = [
    ...topSections.map((s) => s.id),
    ...extraSecIds,
    null, // orphan bucket
  ];

  let topIdx = 0;
  for (const secKey of orderedTopKeys) {
    // All tasks in this section, regardless of sub-section
    const inSection = tasks.filter((t) => (t.sectionId ?? null) === secKey);
    if (inSection.length === 0) continue;

    topIdx += 1;
    const sectionCode = `${topIdx}`;
    const sectionData =
      secKey === null
        ? { id: NO_SECTION, name: "No section" }
        : (sectionById.get(secKey) ?? { id: secKey, name: "Unknown section" });
    const sectionNodeId = secKey === null ? `sec:${NO_SECTION}` : `sec:${secKey}`;

    result.push({
      kind: "section",
      id: sectionNodeId,
      parentId: null,
      depth: 0,
      code: sectionCode,
      hasChildren: true,
      ancestors: [],
      data: sectionData,
    });
    const sectionAncestors = [sectionNodeId];

    // Sub-sections: NO_SUB (direct tasks) first, then milestone sections ordered by sortOrder
    const subsInSection = new Set<string | null>();
    for (const t of inSection) subsInSection.add(t.subSectionId ?? null);

    // Sub-sections of this top-level section: any section whose parentSectionId
    // points back to it AND that's actually referenced by some task in this
    // section's set. This is also independent of the `isMilestone` flag.
    const milestoneList = sections
      .filter(
        (s) => s.parentSectionId === secKey && subsInSection.has(s.id),
      )
      .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
      .map((s) => s.id);
    const extraSubs = [...subsInSection].filter(
      (id): id is string =>
        id !== null && !milestoneList.includes(id),
    );
    const orderedSubKeys: (string | null)[] = [];
    if (subsInSection.has(null)) orderedSubKeys.push(null);
    orderedSubKeys.push(...milestoneList, ...extraSubs);

    let subIdx = 0;
    for (const subKey of orderedSubKeys) {
      const groupTasks = byGroup.get(groupKey(secKey, subKey)) ?? [];
      if (groupTasks.length === 0) continue;

      if (subKey === null) {
        // Tasks with no sub-section render directly under the section
        const added = emitGroupTasks(
          groupTasks,
          1,
          sectionCode,
          sectionAncestors,
          subIdx,
        );
        subIdx += added;
      } else {
        subIdx += 1;
        const subCode = `${sectionCode}.${subIdx}`;
        const subData = sectionById.get(subKey) ?? {
          id: subKey,
          name: "Unknown sub-section",
        };
        const subNodeId = `sub:${subKey}:${secKey ?? NO_SECTION}`;
        result.push({
          kind: "milestone",
          id: subNodeId,
          parentId: sectionNodeId,
          depth: 1,
          code: subCode,
          hasChildren: true,
          ancestors: sectionAncestors,
          data: subData,
        });
        const subAncestors = [...sectionAncestors, subNodeId];
        emitGroupTasks(groupTasks, 2, subCode, subAncestors, 0);
      }
    }
  }

  return result;
}
