import { getRealtimeSocketService } from "../../lib/realtime-slot.js";
import { reportError } from "../../lib/instrument.js";

// `workflow:updated` (spec 080, T125): the live event a workflow change sends to its workspace.
//
// Services call `publishWorkflowUpdated` after their write has committed, once per mutation. The event names the
// workflow only; the screens that show it (detail, list, approvals, usage) read it again. The sender's socket is
// left out (CLAUDE.md §6): the person who made the change already has the answer. With realtime off there is no
// socket service and nothing is sent. It never throws: a failed send is reported and the change stands.

/** Sends `workflow:updated { workflowId }` to the workspace room, except to `senderSocketId` when given. */
export function publishWorkflowUpdated(workspaceId: string, workflowId: string, senderSocketId?: string): void {
  try {
    getRealtimeSocketService()?.emitToWorkspace(workspaceId, "workflow:updated", { workflowId }, senderSocketId);
  } catch (err) {
    reportError(err, { tags: { area: "workflow-socket" }, extra: { workspaceId, workflowId } });
  }
}
