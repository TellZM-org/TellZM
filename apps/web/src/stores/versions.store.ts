import { create } from "zustand";
import type { EntityKind } from "@axon/shared-types";

/**
 * UI state for the version history panel:
 *   - `openFor`: which entity's history panel is currently shown (null = closed)
 *   - `selectedSnapshotId`: row chosen for preview/diff
 *
 * Server data (the snapshot list, payloads, mutation states) lives in React
 * Query — see hooks/useVersions.ts. This store is intentionally tiny.
 */
type VersionsState = {
  openFor: { entityType: EntityKind; entityId: string } | null;
  selectedSnapshotId: string | null;

  open: (entityType: EntityKind, entityId: string) => void;
  close: () => void;
  select: (snapshotId: string | null) => void;
};

export const useVersionsStore = create<VersionsState>((set) => ({
  openFor: null,
  selectedSnapshotId: null,

  open: (entityType, entityId) =>
    set({ openFor: { entityType, entityId }, selectedSnapshotId: null }),
  close: () => set({ openFor: null, selectedSnapshotId: null }),
  select: (snapshotId) => set({ selectedSnapshotId: snapshotId }),
}));
