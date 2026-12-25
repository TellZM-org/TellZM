"use client";

import { useMemo } from "react";
import { getGroupByConfig, groupTasksByField } from "../lib/group-by";
import type { GroupColumn, GroupByConfig } from "../lib/group-by";

type TaskRecord = Record<string, unknown>;

type Section = { id: string; name: string; color: string | null };
type Member = { id: string; userId: string; user: { id: string; name: string | null; email: string } };
type CustomField = { id: string; name: string; type: string; config: Record<string, unknown> | null };

type UseGroupedTasksParams = {
  tasks: TaskRecord[];
  groupBy: string;
  sections: Section[];
  members: Member[];
  customFields: CustomField[];
};

type UseGroupedTasksResult = {
  columns: GroupColumn[];
  groups: Map<string, TaskRecord[]>;
  config: GroupByConfig;
};

export function useGroupedTasks({
  tasks,
  groupBy,
  sections,
  members,
  customFields,
}: UseGroupedTasksParams): UseGroupedTasksResult {
  const assigned = groupBy === "assignee" ? tasks : undefined;
  const config = useMemo(
    () => getGroupByConfig(groupBy, sections, members, customFields, assigned),
    [groupBy, sections, members, customFields, assigned],
  );

  const groups = useMemo(
    () => groupTasksByField(tasks, config),
    [tasks, config],
  );

  return { columns: config.columns, groups, config };
}
