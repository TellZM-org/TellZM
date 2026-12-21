/**
 * Process Review Document — payload types shared between API and Web.
 *
 * Two render modes:
 *   - Blueprint: rendered on demand from a FormProcessTemplate. No storage.
 *   - Instance: read from a stored ProcessReviewDocument row (1:1 with FormProcessInstance).
 *
 * See specs/052-process-review-page/{spec,data-model,contracts/api-contracts}.md.
 */

import type { EdgeKind } from "./form-process.js";

export type StageState =
  | "pending"
  | "active"
  | "submitted"
  | "skipped"
  | "rejected"
  | "invalidated";
export type ReviewDocumentStatus = "active" | "frozen";

// ─── Snapshot shape (frozen at launch in instance mode; live for blueprint) ──

export type SnapshotTemplate = {
  id: string;
  name: string;
  nameAr: string | null;
  description: string | null;
  status: string; // "PUBLISHED" | "DRAFT" | "ARCHIVED" — captured at launch in instance mode
  slaHours: number;
  nameTemplate: string | null;
};

export type SnapshotOwnerResolver =
  | { type: "role"; roleKey: string }
  | { type: "user"; userId: string }
  | null;

export type SnapshotNode = {
  ref: string;
  label: string;
  labelAr: string | null;
  formId: string;
  ownerResolver: SnapshotOwnerResolver;
  joinBehaviour?: "wait_all" | "wait_any";
  isTerminal?: boolean;
  onCompleteActions?: unknown[];
};

export type SnapshotEdge = {
  kind: EdgeKind;
  fromRef: string;
  toRef: string;
  trigger: "on_submit" | "on_reject";
  condition?: { logic: "AND" | "OR"; conditions: unknown[] };
  invalidatesDownstream?: string[];
};

export type SnapshotForm = {
  id: string;
  name: string;
  slug: string;
  fields: unknown[]; // verbatim Form.fields JSON
  layout: unknown[]; // verbatim Form.layout JSON
};

export type SnapshotOptionSource = {
  id: string;
  name: string;
  nameAr: string | null;
  type: "static" | "base_table" | "entity_list";
  options: unknown[] | null;
  rowCount: number;
};

export type TemplateSnapshot = {
  template: SnapshotTemplate;
  nodes: SnapshotNode[];
  edges: SnapshotEdge[];
  forms: SnapshotForm[];
  optionSources: SnapshotOptionSource[];
};

// ─── Current state (instance mode only) ─────────────────────────────────────

export type StageCurrentState = {
  ref: string;
  state: StageState;
  ownerUserId: string | null;
  ownerName: string | null;
  submittedAt: string | null;
  submittedByName: string | null;
  submittedValues: Record<string, unknown> | null;
  skipReason: string | null;
};

export type ReviewTransitionLogEntry = {
  at: string; // ISO 8601
  fromRef: string | null;
  toRef: string;
  kind: EdgeKind;
  actorName: string | null;
  note: string | null;
};

export type CurrentState = {
  instance: {
    id: string;
    masterRecordId: string;
    masterRecordName: string | null;
    status: string;
    triggeredById: string;
    triggeredByName: string | null;
    triggeredAt: string;
    completedAt: string | null;
  };
  stages: StageCurrentState[];
  transitionLog: ReviewTransitionLogEntry[];
};

// ─── Design-time warnings (blueprint mode and freshly-launched instance) ────

export type ReviewDocumentWarning = {
  code: "EMPTY_OPTION_SOURCE" | "MISSING_OWNER_RESOLVER" | "ORPHAN_EDGE";
  message: string;
  optionSourceId?: string;
  nodeRef?: string;
  name?: string;
};

// ─── Top-level payloads returned by the API ─────────────────────────────────

export type BlueprintPayload = {
  mode: "blueprint";
  template: SnapshotTemplate & { lastUpdatedAt: string };
  nodes: SnapshotNode[];
  edges: SnapshotEdge[];
  forms: SnapshotForm[];
  optionSources: SnapshotOptionSource[];
  warnings: ReviewDocumentWarning[];
};

export type InstancePayload = {
  mode: "instance";
  documentId: string;
  status: ReviewDocumentStatus;
  createdAt: string;
  updatedAt: string;
  frozenAt: string | null;
  templateSnapshot: TemplateSnapshot;
  currentState: CurrentState;
};

export type ReviewDocumentResponse = BlueprintPayload | InstancePayload;
