"use client";

import type { TaskDetailData } from "../../hooks/useTasks";
import { useSections } from "../../hooks/useProjects";
import { useGuest, useViewOnlyReason } from "../access/ViewOnly";
import { BucketPicker } from "../buckets/BucketPicker";
import { TeamPicker } from "../teams/TeamPicker";
import { TaskMenu } from "./TaskMenu";
import { PRIORITY_COLUMNS, STATUS_COLUMNS } from "../../lib/group-by";

type TaskFactsProps = {
  task: TaskDetailData & {
    startDate?: string | null;
    teamId?: string | null;
    estimateMinutes?: number | null;
    tags?: Array<{ tag: { id: string; name: string } }>;
  };
  assigneeName: string | null;
  onOpenTask: (taskId: string) => void;
  onClose: () => void;
};

const day = (value: string | null | undefined): string | null => (value ? new Date(value).toLocaleDateString() : null);

/** The head of a task for somebody who may only view it: what `TaskHeader` lets others change, as text. */
export function TaskFacts({ task, assigneeName, onOpenTask, onClose }: TaskFactsProps) {
  const reason = useViewOnlyReason();
  const isGuest = useGuest();
  const { data: sections } = useSections(task.access === "assignment" ? undefined : task.projectId);
  const section = sections?.find((s) => s.id === (task.subSectionId ?? task.sectionId));
  const status = task.project?.statuses?.find((s) => s.value === task.status)?.label ?? STATUS_COLUMNS.find((s) => s.key === task.status)?.label;
  const facts: Array<[string, string | null | undefined]> = [
    ["Status", status ?? task.status],
    ["Priority", PRIORITY_COLUMNS.find((p) => p.key === task.priority)?.label ?? task.priority],
    ["Assignee", assigneeName ?? "Nobody"],
    ["Start date", day(task.startDate)],
    ["Due date", day(task.dueDate)],
    ["Estimate", task.estimateMinutes ? `${task.estimateMinutes} min` : null],
    ["Section", section?.name],
    ["Tags", task.tags?.map((t) => t.tag.name).join(", ")],
  ];
  return (
    <div className="p-4 border-b border-border space-y-3">
      <div className="flex items-start gap-2">
        <h2 className="text-lg font-semibold text-text flex-1">{task.title}</h2>
        <TaskMenu task={task} onOpenTask={onOpenTask} onClose={onClose} />
      </div>
      {/* Once for the whole task, not on every field. */}
      <p role="note" className="text-xs text-text-muted">{reason}</p>
      <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
        {facts.map(([label, value]) =>
          value ? (
            <div key={label} className="contents">
              <dt className="text-text-muted">{label}</dt>
              <dd className="text-text">{value}</dd>
            </div>
          ) : null,
        )}
        {task.teamId && (
          <div className="contents">
            <dt className="text-text-muted">Team</dt>
            <dd><TeamPicker workspaceId={task.workspaceId} entityType="task" entityId={task.id} currentTeamId={task.teamId} compact viewOnlyReason={reason ?? ""} /></dd>
          </div>
        )}
      </dl>
      {/* Private to the person: it does not change the task. */}
      {!isGuest && <BucketPicker entityType="TASK" entityId={task.id} />}
    </div>
  );
}
