// Feature 074 US2 — workspace-scoped formula socket events.

import type { SocketService } from "../../lib/socket-service.js";
import type { FormulaUpdatedEvent } from "@axon/shared-types";

/** Notify workspace clients that a formula changed (embeds should refetch). */
export function emitFormulaUpdated(
  socketService: SocketService | null | undefined,
  payload: FormulaUpdatedEvent,
): void {
  if (!socketService) return;
  socketService.emitToWorkspace(payload.workspaceId, "formula:updated", payload);
}
