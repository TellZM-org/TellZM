"use client";

const TYPE_COLORS: Record<string, string> = {
  DATA_COLLECTION: "#60A5FA",
  CONFIRMATION: "#FBBF24",
  APPROVAL: "#7C6FF7",
  VALIDATION: "#34D399",
  REVIEW: "#22D3EE",
  CALCULATION: "#FB923C",
};

type ChainTask = {
  id: string;
  title: string;
  taskType: string;
  dependencies: string[];
};

type Props = {
  tasks: ChainTask[];
  completedTaskIds: Set<string>;
};

export function DependencyChain({ tasks, completedTaskIds }: Props) {
  if (tasks.length === 0) return null;

  // Build adjacency for ordering: tasks with no deps first, then dependents
  const taskMap = new Map(tasks.map((t) => [t.id, t]));
  const ordered = topologicalSort(tasks);

  return (
    <div className="flex flex-col gap-0">
      {ordered.map((task, i) => {
        const isCompleted = completedTaskIds.has(task.id);
        const allDepsCompleted = task.dependencies.every((d) => completedTaskIds.has(d));
        const isAvailable = !isCompleted && allDepsCompleted;
        const isLocked = !isCompleted && !allDepsCompleted;

        const dotColor = TYPE_COLORS[task.taskType] ?? "var(--color-text-muted)";
        const hasDeps = task.dependencies.length > 0;

        // Find which task in ordered list is the immediate predecessor (for arrows)
        const depTasks = task.dependencies
          .map((d) => taskMap.get(d))
          .filter((t): t is ChainTask => t !== undefined);

        return (
          <div key={task.id} className="relative">
            {/* Arrow from previous */}
            {hasDeps && (
              <div className="flex justify-center">
                <div className="w-px h-4 bg-border" />
              </div>
            )}
            {hasDeps && (
              <div className="flex justify-center -mt-px">
                <div
                  className="w-0 h-0"
                  style={{
                    borderLeft: "4px solid transparent",
                    borderRight: "4px solid transparent",
                    borderTop: "5px solid var(--color-border)",
                  }}
                />
              </div>
            )}

            {/* Node */}
            <div
              className={`flex items-center gap-2 px-3 py-2 rounded-md border transition-colors ${
                isCompleted
                  ? "bg-success/10 border-success/30"
                  : isLocked
                    ? "bg-surface border-border opacity-50"
                    : "bg-surface border-border"
              }`}
            >
              <div
                className="w-2.5 h-2.5 rounded-full flex-shrink-0"
                style={{
                  backgroundColor: isCompleted ? "#34D399" : dotColor,
                  opacity: isLocked ? 0.4 : 1,
                }}
              />
              <span
                className={`text-xs flex-1 ${
                  isCompleted
                    ? "text-text-muted line-through"
                    : isLocked
                      ? "text-text-muted"
                      : "text-text"
                }`}
              >
                {task.title}
              </span>
              {isCompleted && (
                <span className="text-[10px] text-success font-medium">Done</span>
              )}
              {isAvailable && (
                <span className="text-[10px] text-accent font-medium">Ready</span>
              )}
              {isLocked && (
                <span className="text-[10px] text-text-muted">Blocked</span>
              )}
            </div>

            {/* Arrow connector after node (to next node, if this isn't the last) */}
            {i < ordered.length - 1 && !hasDepsFromNext(task.id, ordered[i + 1]) && (
              <div className="flex justify-center">
                <div className="w-px h-2 bg-border" />
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}

function hasDepsFromNext(currentId: string, nextTask: ChainTask | undefined): boolean {
  if (!nextTask) return false;
  return nextTask.dependencies.includes(currentId);
}

function topologicalSort(tasks: ChainTask[]): ChainTask[] {
  const taskMap = new Map(tasks.map((t) => [t.id, t]));
  const visited = new Set<string>();
  const result: ChainTask[] = [];

  function visit(id: string) {
    if (visited.has(id)) return;
    visited.add(id);
    const task = taskMap.get(id);
    if (!task) return;
    for (const dep of task.dependencies) {
      visit(dep);
    }
    result.push(task);
  }

  for (const task of tasks) {
    visit(task.id);
  }

  return result;
}
