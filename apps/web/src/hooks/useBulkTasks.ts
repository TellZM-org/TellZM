"use client";

import { useCallback, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { BULK_TASKS_MAX, type BulkTaskInput } from "@axon/shared-types";
import { api, ApiError } from "../lib/api-client";
import { useToast } from "../components/ui/Toast";

type Action = BulkTaskInput["action"];
type Answer = { requested: number; processed: number; failed: { taskId: string; code: string; message: string }[] };
const DONE: Partial<Record<Action, string>> = { delete: "moved to Trash", move: "moved", duplicate: "duplicated" };

const tasks = (count: number) => `${count} ${count === 1 ? "task" : "tasks"}`;
const inSentence = (text: string) => text.charAt(0).toLowerCase() + text.slice(1);

/** What happened, with the reasons for those left out (spec 088, FR-020). */
export function bulkResultText(action: Action, done: number, reasons: readonly string[]): string {
  const did = DONE[action] ?? "changed";
  if (reasons.length === 0) return `${tasks(done)} ${did}`;
  const why = [...new Set(reasons)].map(inSentence).join(" ");
  if (done === 0) return `No task was ${did}: ${why}`;
  return `${tasks(done)} ${did}. ${reasons.length} ${reasons.length === 1 ? "was" : "were"} left out: ${why}`;
}

/**
 * One change of many tasks. The server takes a limited number per request, so more go in parts, one after the other.
 * Says how many were changed and why others were not. Returns the ids that were left out, for the screen to keep chosen.
 */
export function useBulkTasks() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const [isRunning, setIsRunning] = useState(false);

  const run = useCallback(
    async (
      action: Action,
      taskIds: readonly string[],
      payload: Record<string, unknown> = {},
      /** Offered beside the result when something was changed. */
      next?: { label: string; onClick: () => void },
    ): Promise<string[]> => {
      if (taskIds.length === 0) return [];
      setIsRunning(true);
      const leftOut: { taskId: string; message: string }[] = [];
      for (let start = 0; start < taskIds.length; start += BULK_TASKS_MAX) {
        const part = taskIds.slice(start, start + BULK_TASKS_MAX);
        try {
          const { failed } = await api.post<Answer>("/tasks/bulk", { action, taskIds: part, payload }, { showsRefusal: true });
          leftOut.push(...failed);
        } catch (err) {
          // Refused as a whole, or not answered: the other parts still get their turn.
          const message = err instanceof ApiError ? err.message : "The server could not be reached.";
          leftOut.push(...part.map((taskId) => ({ taskId, message })));
        }
      }
      setIsRunning(false);
      void qc.invalidateQueries({ queryKey: ["tasks"] });
      const done = taskIds.length - leftOut.length;
      toast(leftOut.length === 0 ? "success" : "error", bulkResultText(action, done, leftOut.map((one) => one.message)), done > 0 ? next : undefined);
      return leftOut.map((one) => one.taskId);
    },
    [qc, toast],
  );

  return { run, isRunning };
}
