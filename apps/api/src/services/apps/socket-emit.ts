// Typed Socket.io emission helper for the Composable Apps feature (056).
//
// All app events go to the whole workspace, so they carry ids only (spec 086):
// a component or an entry can bear the name of a project that is closed to
// some. No per-app rooms in v1.

import type { SocketService } from "../../lib/socket-service.js";
import type {
  AppCreatedEvent,
  AppDeletedEvent,
  AppUpdatedEvent,
  AppComponentCreatedEvent,
  AppComponentDeletedEvent,
  AppComponentReorderedEvent,
  AppComponentUpdatedEvent,
  AppInstanceCreatedEvent,
  AppInstanceDeletedEvent,
  AppInstancePointerPopulatedEvent,
  AppInstanceUpdatedEvent,
  AppWireCreatedEvent,
  AppWireDeletedEvent,
  AppWireUpdatedEvent,
} from "@axon/shared-types";

type AppEventMap = {
  "app:created": AppCreatedEvent;
  "app:updated": AppUpdatedEvent;
  "app:deleted": AppDeletedEvent;
  "app_component:created": AppComponentCreatedEvent;
  "app_component:updated": AppComponentUpdatedEvent;
  "app_component:deleted": AppComponentDeletedEvent;
  "app_component:reordered": AppComponentReorderedEvent;
  "app_wire:created": AppWireCreatedEvent;
  "app_wire:updated": AppWireUpdatedEvent;
  "app_wire:deleted": AppWireDeletedEvent;
  "app_instance:created": AppInstanceCreatedEvent;
  "app_instance:updated": AppInstanceUpdatedEvent;
  "app_instance:deleted": AppInstanceDeletedEvent;
  "app_instance:pointer_populated": AppInstancePointerPopulatedEvent;
};

/**
 * Emit an app socket event to the workspace room. Type-checks the payload
 * against the event name.
 */
export function emitAppEvent<K extends keyof AppEventMap>(
  socketService: SocketService | null,
  eventName: K,
  payload: AppEventMap[K],
): void {
  if (!socketService) return;
  // All app events carry workspaceId in their payload.
  socketService.emitToWorkspace(payload.workspaceId, eventName, payload);
}
