"use client";

import type { EntitySnapshotWithPayloadDTO } from "@axon/shared-types";
import { PageDiffView } from "./PageDiffView";
import { WhiteboardDiffView } from "./WhiteboardDiffView";
import { WorkflowDiffView } from "./WorkflowDiffView";

/**
 * Dispatcher: routes a payload to the right per-type diff view. The discriminator
 * lives on `payload.entityType` (a discriminated union from `@axon/shared-types`),
 * so TypeScript narrows each branch correctly.
 */
export function VersionDiff({ snapshot }: { snapshot: EntitySnapshotWithPayloadDTO }) {
  const { payload } = snapshot;
  switch (payload.entityType) {
    case "PAGE":
      return <PageDiffView payload={payload} />;
    case "WHITEBOARD":
    case "DIAGRAM":
      return <WhiteboardDiffView payload={payload} />;
    case "WORKFLOW":
      return <WorkflowDiffView payload={payload} />;
  }
}
