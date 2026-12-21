import type { QueryClient } from "@tanstack/react-query";

type Row = { id?: unknown; projectId?: unknown } | null | undefined;

/**
 * Reads the project, its sections and its tasks again. The address of a board may
 * hold the project's name, and then the query key does too: such a query is known
 * by its rows. An empty list names no project, so it is read again as well.
 */
export function invalidateProjectTaskQueries(queryClient: QueryClient, projectId: string): void {
  void queryClient.invalidateQueries({
    predicate: ({ queryKey: [kind, key], state }) => {
      if (kind !== "tasks" && kind !== "sections" && kind !== "project") return false;
      if (key === projectId) return true;
      if (kind === "project") return (state.data as Row)?.id === projectId;
      if (!Array.isArray(state.data)) return false;
      const rows = state.data as Row[];
      return rows.length === 0 || rows.some((row) => row?.projectId === projectId);
    },
  });
}

/** Reads the lists again that show this task. */
export function invalidateTaskListQueries(queryClient: QueryClient, taskId: string): void {
  void queryClient.invalidateQueries({
    queryKey: ["tasks"],
    predicate: ({ state }) => Array.isArray(state.data) && (state.data as Row[]).some((task) => task?.id === taskId),
  });
}
