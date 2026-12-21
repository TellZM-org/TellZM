"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useSocketEvent } from "../lib/socket";
import { qk } from "../lib/queryKeys";

/**
 * `workflow:updated` (spec 080, T125): a workflow changed or was deleted, by someone else in the workspace or by a
 * change the server made (a plan pause, an owner leaving). The event names the workflow only, so the detail is
 * read again by its key and the lists, the approval queue and the usage meters by their prefixes. The server
 * never sends the event to the person who made the change, so their own mutation hook still updates its screen.
 *
 * Mounted once by the socket bridge, so the detail page, the list and the approvals screen all receive it.
 */
export function useWorkflowSocketEvents(): void {
  const queryClient = useQueryClient();

  useSocketEvent("workflow:updated", (payload) => {
    const workflowId = payload["workflowId"];
    if (typeof workflowId !== "string") return;
    void queryClient.invalidateQueries({ queryKey: qk.workflow(workflowId) });
    void queryClient.invalidateQueries({ queryKey: ["workflows"] });
    void queryClient.invalidateQueries({ queryKey: ["workflowApprovals"] });
    void queryClient.invalidateQueries({ queryKey: ["workflowUsage"] });
  });
}
