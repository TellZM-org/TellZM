"use client";

import { Eye } from "lucide-react";
import { useMe } from "../../hooks/useWorkspace";
import { useTaskWatchers, useWatchTask, useUnwatchTask } from "../../hooks/useTaskWatchers";

type TaskWatchSectionProps = {
  taskId: string;
};

/**
 * The "Watch" toggle and the watcher list of a task (spec 080, T120). The toggle is a native button, so
 * it takes the keyboard; `aria-pressed` carries the state for assistive tech.
 */
export function TaskWatchSection({ taskId }: TaskWatchSectionProps) {
  const me = useMe();
  const { data: watchers, isPending, isError } = useTaskWatchers(taskId);
  const watch = useWatchTask(taskId);
  const unwatch = useUnwatchTask(taskId);

  const myId = me.data?.id;
  const list = watchers ?? [];
  const watching = myId !== undefined && list.some((w) => w.userId === myId);
  const busy = watch.isPending || unwatch.isPending;
  const failed = watch.isError || unwatch.isError;

  const toggle = () => {
    if (myId === undefined) return;
    if (watching) unwatch.mutate(myId);
    else watch.mutate({ userId: myId, name: me.data?.name ?? null });
  };

  return (
    <div className="px-4 py-3 border-b border-border">
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-1">
          <Eye size={14} className="text-text-muted" aria-hidden="true" />
          <span className="text-sm font-medium text-text">Followers</span>
        </div>
        <button
          type="button"
          onClick={toggle}
          disabled={myId === undefined || busy}
          aria-pressed={watching}
          className={
            watching
              ? "px-2.5 py-1 text-xs bg-accent/20 text-accent rounded-md hover:bg-accent/30 disabled:opacity-50"
              : "px-2.5 py-1 text-xs text-text-muted hover:text-text rounded-md hover:bg-surface-2 disabled:opacity-50"
          }
        >
          {watching ? "Following" : "Follow"}
        </button>
      </div>

      {failed && (
        <p role="alert" className="text-xs text-danger mb-2">
          Could not follow or unfollow the task. Try again.
        </p>
      )}

      {isError && <p className="text-xs text-danger">The followers could not be loaded.</p>}
      {!isError && isPending && <p className="text-xs text-text-muted">Loading followers…</p>}
      {!isError && !isPending && list.length === 0 && (
        <p className="text-xs text-text-muted">No one is following this task</p>
      )}
      {!isError && list.length > 0 && (
        <ul aria-label="Followers" className="space-y-1">
          {list.map((w) => (
            <li key={w.userId} className="text-xs text-text-muted">
              {w.name?.trim() ? w.name : "Unnamed member"}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
