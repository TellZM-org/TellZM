import { getRealtimeSocketService } from "../../../lib/realtime-slot.js";
import { reportError } from "../../../lib/instrument.js";

/**
 * Sends `report:updated { reportId }` to the workspace room (spec 084), after the write has committed. It holds no
 * figure: the screens read again, each with the rights of its own viewer. It never throws.
 */
export function publishReportUpdated(workspaceId: string, reportId: string, senderSocketId?: string): void {
  try {
    getRealtimeSocketService()?.emitToWorkspace(workspaceId, "report:updated", { reportId }, senderSocketId);
  } catch (err) {
    reportError(err, { tags: { area: "report-socket" }, extra: { workspaceId, reportId } });
  }
}
