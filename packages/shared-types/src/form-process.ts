// ─── Form-based Process DAG Types ───────────────────────────

// ─── Enums ──────────────────────────────────────────────────

export type FormProcessStatus = "DRAFT" | "PUBLISHED" | "ARCHIVED";
export type InstanceStatus =
  | "ACTIVE"
  | "COMPLETED"
  | "CANCELLED"
  | "BLOCKED_UNRESOLVED_OWNER"
  // Set when a node submission completes successfully but no outgoing edge
  // condition evaluates true. Without this state, the instance was left "ACTIVE"
  // with empty activeNodeRefs — alive but undriveable. The accompanying
  // diagnostic on the last transitionLog entry names the source node and what
  // each evaluated edge returned.
  | "BLOCKED_NO_TRANSITION"
  // Set by the SLA worker once an instance crosses the breach threshold (default
  // 150% of its slaDeadline window). The instance keeps its assignees and remains
  // actionable — this is a flag, not a halt. Cleared only by completion or cancel.
  | "SLA_BREACHED"
  // Feature 054: a Reject action flipped this instance and reassigned the
  // active node to the trigger user. Resumable to ACTIVE via /resume.
  // The review document does NOT freeze on REJECTED.
  | "REJECTED";

// ─── SLA Escalation Policy ──────────────────────────────────

/**
 * What an SLA threshold crossing should do.
 *   - remind_assignee: notify each currently active node's assignee
 *   - escalate_responsible: notify the template's responsible user
 *     (template.createdById) — used at 100%+ to surface that the assignee
 *     hasn't moved the work
 *   - flag_instance: stamp instance.slaBreachedAt + set status SLA_BREACHED;
 *     also notifies the responsible user
 */
export type SlaActionKind = "remind_assignee" | "escalate_responsible" | "flag_instance";

export type SlaPolicy = {
  /** Ordered list of percent-of-SLA thresholds at which actions fire (e.g. [80, 100, 150]). */
  thresholds: number[];
  /** Each entry: at this threshold, run these action kinds (multiple allowed). */
  actions: { threshold: number; kinds: SlaActionKind[] }[];
};

/** Default escalation policy applied when a template doesn't override slaPolicy. */
export const DEFAULT_SLA_POLICY: SlaPolicy = {
  thresholds: [80, 100, 150],
  actions: [
    { threshold: 80, kinds: ["remind_assignee"] },
    { threshold: 100, kinds: ["escalate_responsible"] },
    { threshold: 150, kinds: ["flag_instance"] },
  ],
};
export type NodeStatus = "pending" | "active" | "completed" | "skipped" | "stale" | "blocked";
export type EdgeKind = "forward" | "back" | "skip";
export type EdgeTrigger = "on_submit" | "on_approve" | "on_reject" | "on_field_value";
export type JoinBehaviour = "wait_all" | "wait_any" | "fire_on_first";
export type OwnerResolverType = "user" | "role" | "field" | "submitter";

// ─── Template Spec (JSON authoring format) ──────────────────

export type OwnerResolver =
  | { type: "user"; userId: string }
  | { type: "role"; roleKey: string }
  | { type: "field"; nodeRef: string; fieldKey: string }
  | { type: "submitter"; nodeRef: string };

export type FormProcessNodeDef = {
  ref: string;
  /**
   * Discriminator. Default "form" — node is a form-fill step bound to `formId`.
   * "project_step" — node spawns a project from `processTemplateId` and completes
   * when that project's `processCompletedAt` fires. The engine reuses the same
   * activation/transition/SLA/notification machinery.
   */
  nodeType?: "form" | "project_step" | "checklist";
  /**
   * Required for `nodeType === "form"` (default). Empty string accepted for
   * `project_step` and `checklist` nodes — the validator skips form-existence
   * checks on those.
   */
  formId: string;
  /**
   * Required for `nodeType === "project_step"`. Points at a `ProcessTemplate`
   * whose backing project will be cloned each time the node activates.
   */
  processTemplateId?: string;
  /**
   * Required for `nodeType === "checklist"`. Points at a
   * `ProcessChecklistTemplate` whose tree is instantiated as a run when this
   * node activates. The node completes when the run completes.
   */
  processChecklistId?: string;
  label: string;
  labelAr?: string;
  ownerResolver: OwnerResolver;
  detailTableId?: string;
  joinBehaviour?: JoinBehaviour;
  isTerminal?: boolean;
  /**
   * Optional per-stage SLA in hours, measured from the moment the node becomes
   * active. Independent from the instance-level slaHours: a node that breaches
   * its own SLA escalates (same policy thresholds apply) even when the overall
   * instance is well within budget. Validated to be ≤ template.slaHours at
   * publish time — the template SLA is the ceiling.
   */
  slaHours?: number;
  /**
   * Actions fired when this node completes AND the instance reaches a terminal
   * state (i.e. the whole process finished). Reuses the Forms v2 AutomationAction
   * shape on purpose — same `{ type, config }` envelope, same `$master.<key>` and
   * `{{key}}` substitution semantics. Only fires once per instance per terminal
   * node (engine logs each fire to transitionLog with trigger="on_complete_action"
   * for dedupe).
   *
   * Currently supported on terminal nodes only — the engine ignores
   * onCompleteActions on non-terminal nodes (they'd fire mid-flow, which is what
   * Forms v2 automations are for).
   */
  onCompleteActions?: { type: string; config: Record<string, unknown> }[];
};

export type FormProcessEdgeDef = {
  fromRef: string;
  toRef: string;
  trigger: EdgeTrigger;
  condition?: {
    conditions: { field: string; operator: string; value: unknown }[];
    logic?: string;
  };
  kind: EdgeKind;
  invalidatesDownstream?: string[];
};

// ─── Structured per-template instance-naming config ─────────
//
// The legacy `nameTemplate` is a single Mustache string resolved against the
// trigger form's submission values. `nameParts` is the structured replacement
// (and takes precedence when set): authors pick 1..N field-source pairs from
// multiple sources, and the engine joins their resolved values with a
// separator. References to sources that haven't been filled yet (e.g. a stage
// form before its owner has submitted) render as empty and are dropped from
// the join, so the name is well-defined at every point in the lifecycle.

export type NamePart =
  // A field on the trigger form (the same scope `nameTemplate` could see).
  | { source: "trigger"; fieldKey: string }
  // A field on another stage's form. `stageId` matches FormProcessNodeDef.ref.
  | { source: "stage"; stageId: string; fieldKey: string }
  // The project spawned by this instance — name or slug.
  | { source: "project"; field: "name" | "slug" }
  // A specific checklist item's value (by itemKey).
  | { source: "checklist"; itemKey: string };

export type NameTemplateConfig = {
  // When true, the template's own name is the first segment of the result.
  prependTemplateName: boolean;
  // Ordered list of parts. The engine renders each part, drops empties, then
  // joins the survivors with `separator`.
  parts: NamePart[];
  // Defaults to " — " (em-dash with surrounding spaces) when omitted. Not
  // surfaced in the v1 UI — declared here for future-proofing only.
  separator?: string;
};

export type FormProcessTemplateSpec = {
  name: string;
  nameAr?: string;
  description?: string;
  descriptionAr?: string;
  triggerFormRef: string;
  masterTableId: string;
  slaHours?: number;
  nodes: FormProcessNodeDef[];
  edges: FormProcessEdgeDef[];
  /**
   * Mustache-style template rendered against the trigger submission and written
   * to the master record's primary (Name) field. Each `{{key}}` reference must
   * exist on the trigger form (publish-time validation rejects unknowns).
   * Examples:
   *   "{{activity_name}} — {{department}}"
   *   "Change Request: {{title}}"
   * If omitted, the master record falls back to the auto-generated default
   * (the source entity name from the trigger).
   *
   * When `nameParts` is also set, `nameParts` takes precedence.
   */
  nameTemplate?: string;
  /**
   * Structured naming config — takes precedence over `nameTemplate` when set
   * (and parts.length > 0). Lets the author build instance names from multiple
   * sources, not just the trigger form. See NameTemplateConfig above for the
   * shape. Re-rendered on later events (stage submit, checklist update) so
   * the master record name picks up newly-available values.
   */
  nameParts?: NameTemplateConfig | null;
  /**
   * Per-template override of the SLA escalation policy. If omitted, the engine
   * uses DEFAULT_SLA_POLICY (80% remind assignee, 100% escalate to responsible
   * user, 150% flag SLA_BREACHED). Pass null to explicitly disable SLA escalation.
   */
  slaPolicy?: SlaPolicy | null;
};

// ─── Instance Runtime Types ─────────────────────────────────

export type CompletedNodeEntry = {
  nodeRef: string;
  submissionId: string;
  submitterId: string;
  completedAt: string;
  revisionNumber: number;
};

export type TransitionLogEntry = {
  fromRef: string;
  // Empty string when this entry is a no-transition diagnostic (kind === "no_match"),
  // since no target node was activated.
  toRef: string;
  // "no_match" is a synthetic kind written when a node submitted but no outgoing
  // forward/skip edge condition passed — see noMatchEvaluation for the per-edge breakdown.
  kind: EdgeKind | "no_match";
  trigger: EdgeTrigger;
  firedAt: string;
  byUserId: string;
  /** Comment supplied by the actor making the transition (submit/reject). */
  comment?: string;
  /**
   * Populated only on kind === "no_match". One row per outgoing edge that was
   * evaluated and rejected, with the operator/expected/actual triple so the
   * author can see exactly why nothing matched.
   */
  noMatchEvaluation?: {
    toRef: string;
    edgeKind: EdgeKind;
    passed: boolean;
    conditions?: { field: string; operator: string; expected: unknown; actual: unknown; matched: boolean }[];
  }[];
};

export type NodeState = {
  ref: string;
  status: NodeStatus;
  assigneeId?: string | null;
  assigneeFallback?: boolean;   // true if assignee is a fallback (no user found for role)
  assigneeRoleKey?: string;     // the role that couldn't be resolved (for display)
  blockedReason?: string;       // reason for BLOCKED status
  currentRevision: number;
  submissions: {
    submissionId: string;
    revisionNumber: number;
    submitterId: string;
    completedAt: string;
  }[];
  /** ISO timestamp when this node entered "active" status. Used by the SLA
   *  worker to compute per-node elapsed % against node.slaHours. Reset on
   *  back-transition (rejectStep) so a re-opened node gets a fresh window. */
  activatedAt?: string;
  /** Per-node SLA thresholds already notified, deduped just like the
   *  instance-level transitionLog dedupe. Cleared whenever activatedAt resets. */
  slaNotificationsSent?: number[];
  /**
   * For `project_step` nodes: id of the project cloned when this node became
   * active. The project-completion hook looks up nodes by this id to advance
   * the engine when the cloned project's `processCompletedAt` is set.
   */
  spawnedProjectId?: string;
  /**
   * For `checklist` nodes: id of the run spawned when this node became active.
   * The run-completion hook (`onChecklistRunCompleted`) advances the engine.
   */
  spawnedChecklistRunId?: string;
};

// ─── DTOs ───────────────────────────────────────────────────

export type FormProcessTemplateDTO = {
  id: string;
  workspaceId: string;
  name: string;
  nameAr?: string | null;
  description?: string | null;
  status: FormProcessStatus;
  triggerFormId: string;
  triggerFormRef: string;
  masterTableId: string;
  slaHours: number;
  nodes: FormProcessNodeDef[];
  edges: FormProcessEdgeDef[];
  nameTemplate: string | null;
  /** Structured naming config — when set, takes precedence over `nameTemplate`. */
  nameParts: NameTemplateConfig | null;
  instanceCount: number;
  createdAt: string;
  updatedAt: string;
};

export type SpawnedProjectSummary = {
  id: string;
  name: string;
  slug: string;
  color: string | null;
  icon: string | null;
  workspaceSlug: string;
  /** Name of the master project behind the ProcessTemplate this was cloned from. */
  processTemplateName: string | null;
  createdAt: string;
};

export type FormProcessInstanceDTO = {
  id: string;
  templateId: string;
  templateName: string;
  masterRecordId: string;
  triggeredById: string;
  triggeredAt: string;
  slaDeadline: string | null;
  status: InstanceStatus;
  activeNodeRefs: string[];
  nodeStates: NodeState[];
  completedNodes: CompletedNodeEntry[];
  transitionLog: TransitionLogEntry[];
  /** Projects spawned by this instance's terminal on_complete actions. */
  spawnedProjects: SpawnedProjectSummary[];

  // ─── Document renderer payload (PR-O Phase A) ─────────────
  // These fields are returned by getInstance to power the canonical
  // A4-document view on the instance status page (Document tab). They are
  // optional because list/summary endpoints don't include them.

  /** Raw values blob from the BaseRecord backing this instance's master row.
   *  Keys are typically BaseField IDs (canonical) but may also include trigger
   *  form field keys spread in at instance creation — the renderer matches by
   *  field id and silently skips unknown keys. */
  masterRecordValues?: Record<string, unknown>;
  /** Pre-rendered display name of the master record (sourceEntityName), used
   *  as the document subtitle. */
  masterRecordName?: string | null;
  /** BaseFields of the master table, ordered by position. The renderer uses
   *  these to label and type-aware render each entry in masterRecordValues. */
  masterFields?: Array<{
    id: string;
    key: string | null;
    name: string;
    type: string;
    position: number;
    config: unknown;
  }>;
  /** All FormSubmission rows referenced by nodeStates[].submissions[],
   *  excluding the "trigger" sentinel (those values are on the master record).
   *  Keyed by submission id for O(1) lookup during rendering. */
  submissionsById?: Record<string, {
    id: string;
    values: Record<string, unknown>;
    status: string;
    createdAt: string;
    submitterId: string;
    submitterName: string;
  }>;
  /** All forms referenced by template.nodes[].formId. The renderer pulls each
   *  form's `fields` JSON to get authored field labels, types, and configs
   *  when rendering submission values. */
  formsById?: Record<string, {
    id: string;
    name: string;
    fields: unknown[];
  }>;
};

// ─── Validation ─────────────────────────────────────────────

export type ValidationIssue = {
  path: string;
  code: string;
  message: string;
  severity: "error" | "warning";
};

// ─── Simulation ─────────────────────────────────────────────

export type SimulationStep = {
  stepNumber: number;
  action: "submit" | "reject" | "skip";
  nodeRef: string;
  values?: Record<string, unknown>;
};

export type SimulationResult = {
  steps: {
    stepNumber: number;
    nodeRef: string;
    action: string;
    activatedNodes: string[];
    skippedNodes: string[];
    staleNodes: string[];
    completedNodes: string[];
    instanceStatus: InstanceStatus;
  }[];
  finalStatus: InstanceStatus;
  valid: boolean;
  errors: string[];
};

// ─── Feature 054: Stage Action Buttons ──────────────────────

export type FormProcessActionType = "request" | "review" | "cancel" | "reject" | "complete";

export type StageActionDef = {
  id: string;
  sourceStageRef: string;
  targetStageRef?: string;
  actionType: FormProcessActionType;
  label?: string;
  labelAr?: string;
  position: number;
};

export type ActionTransitionLogEntry = {
  kind: "action";
  actionType: FormProcessActionType;
  fromRef: string;
  toRef?: string;
  byUserId: string;
  firedAt: string;
  reason?: string;
  comment?: string;
  previousAssigneeId?: string;
};

export type ResumeTransitionLogEntry = {
  kind: "resume";
  byUserId: string;
  firedAt: string;
  fromStatus: "REJECTED";
};

export type InstanceActionFiredEvent = {
  type: "instance:action_fired";
  instanceId: string;
  actionType: FormProcessActionType;
  fromStatus: "ACTIVE";
  toStatus: InstanceStatus;
  activeNodeRefs: string[];
  byUserId: string;
  byName: string | null;
  firedAt: string;
};

export type InstanceResumedEvent = {
  type: "instance:resumed";
  instanceId: string;
  by: { id: string; name: string | null };
  resumedAt: string;
  activeNodeRefs: string[];
};
