import type { PageBlockDTO } from "./pages.js";
import type { Scene } from "./diagrams.js";

export type EntityKind = "PAGE" | "WHITEBOARD" | "DIAGRAM" | "WORKFLOW";
export type SnapshotSource = "USER" | "MCP" | "SYSTEM";

export type WorkflowRuleSnapshot = {
  id: string;
  sortOrder: number;
  trigger: unknown;
  conditions: unknown;
  isActive: boolean;
  // A rule saved since spec 080 carries its step tree.
  triggerType?: string;
  steps?: unknown;
  layout?: unknown;
  runOnWorkflowChanges?: boolean;
  // A rule saved before spec 080 carries the v1 fields. Restore converts it (convertV1Rule).
  conditionLogic?: string | null;
  actions?: unknown;
};

export type WorkflowSnapshotPayload = {
  entityType: "WORKFLOW";
  workflow: {
    name: string;
    description: string | null;
    isActive: boolean;
    projectId: string | null;
  };
  rules: WorkflowRuleSnapshot[];
};

export type PageSnapshotPayload = {
  entityType: "PAGE";
  title: string;
  blocks: PageBlockDTO[];
};

export type WhiteboardSnapshotPayload = {
  entityType: "WHITEBOARD" | "DIAGRAM";
  title: string;
  scene: Scene;
  thumbnailSvg: string | null;
};

export type SnapshotPayload =
  | PageSnapshotPayload
  | WhiteboardSnapshotPayload
  | WorkflowSnapshotPayload;

export type EntitySnapshotDTO = {
  id: string;
  workspaceId: string;
  entityType: EntityKind;
  entityId: string;
  sequence: number;
  source: SnapshotSource;
  label: string | null;
  isPinned: boolean;
  authorId: string | null;
  authorName: string | null;
  createdAt: string;
};

export type EntitySnapshotWithPayloadDTO = EntitySnapshotDTO & {
  payload: SnapshotPayload;
};
