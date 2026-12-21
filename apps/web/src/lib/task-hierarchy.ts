export type TaskNode<T> = {
  task: T;
  depth: number;
  /** Outline code, e.g. "1", "2", "2.1", "2.1.1" */
  code: string;
  /** True when this task has at least one direct child. */
  hasChildren: boolean;
  /** Ids of ancestors in order root → parent. */
  ancestors: string[];
};

/**
 * Flatten a list of tasks with parentTaskId into a depth-first ordered list.
 * Each node has { task, depth }. Siblings are sorted by sortOrder.
 */
export function flattenTaskTree<
  T extends { id: string; parentTaskId?: string | null; sortOrder?: number },
>(tasks: T[], rootPredicate?: (task: T) => boolean): TaskNode<T>[] {
  const byParent = new Map<string | null, T[]>();
  for (const t of tasks) {
    const key = t.parentTaskId ?? null;
    if (!byParent.has(key)) byParent.set(key, []);
    byParent.get(key)!.push(t);
  }
  for (const arr of byParent.values()) {
    arr.sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  }

  const result: TaskNode<T>[] = [];
  const walk = (
    parentId: string | null,
    depth: number,
    prefix: string,
    ancestors: string[],
  ) => {
    const children = byParent.get(parentId) ?? [];
    let idx = 0;
    for (const child of children) {
      if (depth === 0 && rootPredicate && !rootPredicate(child)) continue;
      idx += 1;
      const code = prefix ? `${prefix}.${idx}` : `${idx}`;
      const hasChildren = (byParent.get(child.id) ?? []).length > 0;
      result.push({ task: child, depth, code, hasChildren, ancestors });
      walk(child.id, depth + 1, code, [...ancestors, child.id]);
    }
  };
  walk(null, 0, "", []);
  return result;
}

/**
 * Compute indent target: the previous sibling at the same depth becomes the new parent.
 * Returns the new parentTaskId, or null if can't indent.
 */
export function computeIndentTarget<T extends { id: string }>(
  tree: TaskNode<T>[],
  taskId: string,
): string | null {
  const idx = tree.findIndex((n) => n.task.id === taskId);
  if (idx <= 0) return null;
  const currentDepth = tree[idx]!.depth;
  for (let i = idx - 1; i >= 0; i--) {
    if (tree[i]!.depth === currentDepth) return tree[i]!.task.id;
    if (tree[i]!.depth < currentDepth) return null;
  }
  return null;
}

/**
 * Compute outdent target: parent becomes grandparent (or null).
 * Returns the new parentTaskId, or undefined if already at root.
 */
export function computeOutdentTarget<
  T extends { id: string; parentTaskId?: string | null },
>(allTasks: T[], tree: TaskNode<T>[], taskId: string): string | null | undefined {
  const node = tree.find((n) => n.task.id === taskId);
  if (!node || !node.task.parentTaskId) return undefined;
  const parent = allTasks.find((t) => t.id === node.task.parentTaskId);
  return parent?.parentTaskId ?? null;
}
