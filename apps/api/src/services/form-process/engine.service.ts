/**
 * FormProcess DAG Execution Engine.
 *
 * Handles: instance creation, step submission, edge evaluation,
 * join semantics, back-transitions, revision tracking, conditional skips,
 * and simulation.
 */
import type { PrismaClient, Prisma } from "@prisma/client";
import type { DetailedError, DetailedResult, ServiceResult } from "../../lib/service-result.js";
import { validateSubmission } from "../../lib/form-conditions.js";
import { capabilityName } from "@axon/shared-types";
import type {
  FormProcessNodeDef, FormProcessEdgeDef, NodeStatus, InstanceStatus,
  CompletedNodeEntry, TransitionLogEntry, NodeState, SimulationStep, SimulationResult,
} from "@axon/shared-types";
import { evaluateEdgeCondition, buildNodeSubmissionsMap, evaluateEdgeConditionTrace } from "./dag-condition.js";
import { hasCapability, decideScopedAccess, reachesAnyOf } from "../permission-resolver.service.js";
import { isActiveWorkspaceMember } from "../../lib/workspace-guard.js";
import { renderNameTemplate, renderNameParts, type NameRenderContext } from "../../lib/name-template.js";
import type { NameTemplateConfig } from "@axon/shared-types";
import { executeOnCompleteActions } from "./on-complete-actions.js";
import { fireAndForget } from "../../lib/fire-and-forget.js";
import { publishWorkflowEvents, type WorkflowEvent } from "../workflow/events.js";
import { publishNodeTransitions, snapshotNodeStatuses } from "./node-events.js";
import { randomUUID } from "node:crypto";
import {
  notifyNodeActive, notifyNodeStale, notifyInstanceComplete, notifyInstanceBlocked,
} from "./notification.service.js";
import { refreshIndexColumnsSafe } from "./search-index.js";
import * as reviewDocService from "./review-document.service.js";
import { isProcessFinished } from "./instance-completion.js";
import { addStageHolders } from "./stage-holders.js";
import { hideClosedProjects, RUN_NAME_TEMPLATE, runName, runNameIsClosed, runSearch } from "./run-projects.js";
import { canOpen, getProjectAccess, projectWhere } from "../project-access/index.js";
import { makerRefusal } from "../space/maker-right.service.js";
import { PERSON } from "../../lib/person-select.js";

// Review-document hook helper. Runs the given operation and swallows any failure
// so the engine's primary state advance is never blocked by a doc-update failure.
// See specs/052-process-review-page/research.md D5 (FR-016 — engine integrity > doc integrity).
async function reviewDocHookSafe(
  prisma: PrismaClient,
  instanceId: string,
  hookKind: "create" | "update" | "freeze",
  ctx?: { triggerKind?: "trigger" | "submit" | "reject" | "cancel" | "terminal" },
): Promise<void> {
  const t0 = Date.now();
  try {
    if (hookKind === "create") await reviewDocService.createReviewDocument(prisma, instanceId);
    else if (hookKind === "update") await reviewDocService.updateReviewDocument(prisma, instanceId);
    else await reviewDocService.freezeReviewDocument(prisma, instanceId);
    // eslint-disable-next-line no-console
    console.info(`[review-doc-hook] ok kind=${hookKind} trigger=${ctx?.triggerKind ?? "?"} instance=${instanceId} ms=${Date.now() - t0}`);
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(`[review-doc-hook] failed kind=${hookKind} trigger=${ctx?.triggerKind ?? "?"} instance=${instanceId} err=${(err as Error)?.message ?? err}`);
  }
}

/**
 * The event for a process instance that has just completed (spec 080, contracts/events.md).
 * A process instance has no project of its own, so the event carries none. `actorId` is the
 * person whose action completed the instance, or null when no person's action did.
 */
function instanceCompletedEvent(args: {
  instanceId: string;
  templateId: string;
  templateName: string;
  masterRecordId: string;
  workspaceId: string;
  actorId: string | null;
}): WorkflowEvent {
  return {
    eventId: randomUUID(),
    type: "form_process.instance_completed",
    workspaceId: args.workspaceId,
    actorId: args.actorId,
    item: { kind: "process", id: args.instanceId },
    // The template's name and the instance's master record ride along for the app wires' legacy payload.
    data: { templateId: args.templateId, templateName: args.templateName, masterRecordId: args.masterRecordId },
  };
}

// ─── Types ──────────────────────────────────────────────────

type InstanceData = {
  id: string;
  templateId: string;
  workspaceId: string;
  masterRecordId: string;
  triggeredById: string;
  status: string;
  activeNodeRefs: string[];
  nodeStates: NodeState[];
  completedNodes: CompletedNodeEntry[];
  transitionLog: TransitionLogEntry[];
};

// ─── Stage-actor authorisation (spec 078, access-control.md §2a) ────────────
//
// Acting on a step is allowed for a fully active member holding
// `act_on_process_stages` OR assigned to the step, and for the step's assigned
// participant when they hold no WorkspaceMember row at all (an external
// collaborator). Everyone else is refused: a non-member gets the same
// NOT_FOUND as a missing instance (so a probe learns nothing), a member
// without the capability gets FORBIDDEN.
//
// The carve-out is for people who were never members, not for people who were
// shut out: it is checked AFTER the workspace and membership state, so an
// admin-deactivated member (isActive false) or a member of a soft-deleted
// workspace is refused even on the step assigned to them. The carve-out also
// covers a caller only when EVERY step they touch is assigned to them — a
// mixed payload (their step plus someone else's) is refused whole.
type StageAuthzError = { error: "NOT_FOUND" | "FORBIDDEN"; message: string };

export async function requireInstanceReader(
  prisma: PrismaClient,
  instanceId: string,
  userId: string,
): Promise<StageAuthzError | null> {
  const inst = await prisma.formProcessInstance.findUnique({
    where: { id: instanceId },
    select: { workspaceId: true, nodeStates: true },
  });
  if (!inst) return { error: "NOT_FOUND", message: "Instance not found" };
  if (await hasCapability(prisma, userId, inst.workspaceId, "view_processes")) return null;

  // Spec 078 T251 — whoever holds a step here, now or one already done, may
  // open this process (a guest has no view_processes). Membership of the
  // workspace is the route guard's job and has been checked before this.
  const states = (Array.isArray(inst.nodeStates) ? inst.nodeStates : []) as NodeState[];
  if (states.some((s) => s.assigneeId === userId)) return null;
  return { error: "FORBIDDEN", message: "Insufficient permissions" };
}

export async function requireStageActor(
  prisma: PrismaClient,
  instanceId: string,
  nodeRefs: string[],
  userId: string,
): Promise<StageAuthzError | null> {
  const inst = await prisma.formProcessInstance.findUnique({
    where: { id: instanceId },
    select: { workspaceId: true, nodeStates: true, triggeredById: true },
  });
  if (!inst) return { error: "NOT_FOUND", message: "Instance not found" };

  // Workspace state and the caller's membership row first (one query).
  const ws = await prisma.workspace.findUnique({
    where: { id: inst.workspaceId },
    select: {
      deletedAt: true,
      members: {
        where: { userId },
        select: { isActive: true, user: { select: { deletedAt: true } } },
      },
    },
  });
  if (!ws || ws.deletedAt !== null) {
    return { error: "NOT_FOUND", message: "Instance not found" };
  }

  const states = (Array.isArray(inst.nodeStates) ? inst.nodeStates : []) as NodeState[];
  const assignedToEveryRef =
    nodeRefs.length > 0 &&
    nodeRefs.every((ref) => states.find((s) => s.ref === ref)?.assigneeId === userId);

  const membership = ws.members[0] ?? null;
  if (!membership) {
    // No membership row at all — the external participant: allowed only when
    // every step they touch is assigned to them.
    if (assignedToEveryRef) return null;
    return { error: "NOT_FOUND", message: "Instance not found" };
  }

  // A membership row that exists but is not fully active (deactivated by an
  // admin, or the user was soft-deleted) refuses even the assigned participant.
  const isFullyActive = membership.isActive && membership.user.deletedAt === null;
  if (!isFullyActive) return { error: "NOT_FOUND", message: "Instance not found" };

  // Fully active member: assigned to the step, or holds the capability.
  if (assignedToEveryRef) return null;

  // The capability is scoped (spec 078 T209): "workspace" reaches any step,
  // "team" a step that is the caller's own or a teammate's, "own" only the
  // caller's own. A step belongs to its assignee; an unassigned step belongs
  // to the person who started the instance.
  const stepOwners =
    nodeRefs.length > 0
      ? nodeRefs.map((ref) => states.find((s) => s.ref === ref)?.assigneeId ?? inst.triggeredById)
      : [inst.triggeredById];
  const decision = await decideScopedAccess(
    prisma,
    userId,
    inst.workspaceId,
    "act_on_process_stages",
    stepOwners,
  );
  if (decision === "no_capability") {
    return { error: "FORBIDDEN", message: `Your role does not include "${capabilityName("act_on_process_stages")}".` };
  }
  if (decision === "out_of_scope") {
    return {
      error: "FORBIDDEN",
      message: "Your role allows acting only on steps that are yours or your team's",
    };
  }
  return null;
}

/**
 * True when the caller has no business knowing the instance exists: not an
 * active member of its workspace and not the assignee of any of its steps.
 * The step-action functions ask this BEFORE they report the instance's status
 * or its active steps, so a stranger holding an instance id gets the same
 * NOT_FOUND as for a missing one (requireStageActor decides the rest).
 */
async function isStrangerToInstance(
  prisma: PrismaClient,
  instance: { workspaceId: string; nodeStates: unknown },
  userId: string,
): Promise<boolean> {
  if (await isActiveWorkspaceMember(prisma, instance.workspaceId, userId)) return false;
  // Not an active member. Someone who HAS a membership row here (deactivated
  // by an admin, soft-deleted, or the workspace is deleted) is a stranger even
  // when a step still names them; only the external participant — no
  // membership row at all — is known by being a step's assignee. This mirrors
  // requireStageActor.
  const row = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId: instance.workspaceId, userId } },
    select: { id: true },
  });
  if (row) return true;
  const states = (Array.isArray(instance.nodeStates) ? instance.nodeStates : []) as NodeState[];
  return !states.some((st) => st.assigneeId === userId);
}

// ─── Trigger Instance ───────────────────────────────────────

export async function triggerInstance(
  prisma: PrismaClient,
  templateId: string,
  userId: string,
  triggerValues: Record<string, unknown>,
  /**
   * Per-stage pre-fill payload (feature 053). When the trigger user drafted
   * values for non-trigger stages on the single-page draft surface, those
   * values are passed in here. The engine attaches them to nodeStates[i].prefills
   * for each named ref so the eventual stage owner sees them populated and
   * must explicitly accept (FR-013a) before submitting that stage.
   */
  prefills?: Record<string, Record<string, unknown>>,
): Promise<ServiceResult<{ instanceId: string; masterRecordId: string; activeNodes: string[] }>> {
  const template = await prisma.formProcessTemplate.findUnique({
    where: { id: templateId },
    include: { workspace: { select: { slug: true } } },
  });
  if (!template) return { error: "NOT_FOUND", message: "Template not found" };
  if (template.status !== "PUBLISHED") return { error: "BAD_REQUEST", message: "Template must be PUBLISHED to trigger" };

  // Use-time re-check (spec 078 R2): a template saved before the spec-id
  // tenancy check may hold a masterTableId of ANOTHER workspace — refusing
  // here keeps the trigger from writing a record into it. Same NOT_FOUND a
  // missing id gets; the message carries nothing read from the foreign row.
  const masterTableOwned = await prisma.baseTable.findFirst({
    where: { id: template.masterTableId, workspaceId: template.workspaceId },
    select: { id: true },
  });
  if (!masterTableOwned) return { error: "NOT_FOUND", message: "Not found" };
  // Whoever starts it needs no role in the space of the table: the process writes there for the person who chose the table (spec 088).
  const makerId = template.tableSetById ?? template.createdById;
  const refusal = await makerRefusal(prisma, { tableId: template.masterTableId, makerId, write: { kind: "contribute" } });
  if (refusal) return { error: "FORBIDDEN", message: `This process cannot save its record: ${refusal.message}` };

  const wsSlug = (template as any).workspace?.slug ?? "app";

  const nodes = template.nodes as FormProcessNodeDef[];
  const edges = template.edges as FormProcessEdgeDef[];
  const triggerNode = nodes.find(n => n.ref === template.triggerFormRef);
  if (!triggerNode) return { error: "BAD_REQUEST", message: "Trigger node not found in template" };

  // Render the master record's primary (Name) field. Two paths:
  //   1. Structured `nameParts` (preferred when set + has parts) — composes the
  //      name from trigger + stage + project + checklist sources.
  //   2. Legacy `nameTemplate` (Mustache string) — fallback for back-compat.
  // Without this, master tables are an opaque list of IDs — ops can't tell which
  // row is "1.4.2 Cart Abandoned" vs "STC Pay for B2B" without opening each.
  let renderedName: string | null = null;
  let primaryFieldId: string | null = null;
  const nameParts = (template as { nameParts?: NameTemplateConfig | null }).nameParts ?? null;
  if (nameParts && Array.isArray(nameParts.parts) && (nameParts.parts.length > 0 || nameParts.prependTemplateName)) {
    // No spawned project yet at trigger time (the engine spawns project-step
    // children downstream), so project refs render as empty and drop out. Same
    // for stages — only the trigger source has values right now.
    const ctx: NameRenderContext = {
      trigger: triggerValues,
      stages: {},
      project: null,
      checklist: {},
    };
    renderedName = renderNameParts(nameParts, template.name, ctx);
  }
  if (renderedName === null && template.nameTemplate) {
    renderedName = renderNameTemplate(template.nameTemplate, triggerValues);
  }
  if (renderedName) {
    const masterTable = await prisma.baseTable.findUnique({
      where: { id: template.masterTableId },
      select: { primaryFieldId: true },
    });
    primaryFieldId = masterTable?.primaryFieldId ?? null;
  }

  // Seed the values blob: trigger fields + (if available) the rendered name keyed
  // by the primary field id so the table view shows it in the Name column.
  const masterValues: Record<string, unknown> = { ...triggerValues };
  if (renderedName && primaryFieldId) {
    masterValues[primaryFieldId] = renderedName;
  }

  // Create master record
  const masterRecord = await prisma.baseRecord.create({
    data: {
      tableId: template.masterTableId,
      values: masterValues as Prisma.InputJsonValue,
      createdById: userId,
      sourceType: "form_process",
      sourceEntityId: templateId,
      // sourceEntityName drives the human-readable label in record listings — use
      // the rendered name when we have one, otherwise fall back to the template name.
      sourceEntityName: renderedName ?? template.name,
    },
  });

  // Initialize node states — trigger node is completed, others are pending.
  // Feature 053: attach prefills sub-object to each non-trigger node that has
  // drafted values from the trigger user. Stage owners must Accept before submit.
  const nowIso = new Date().toISOString();
  const nodeStates: NodeState[] = nodes.map(n => {
    const isTrigger = n.ref === template.triggerFormRef;
    const stagePrefills = !isTrigger && prefills?.[n.ref];
    const hasPrefills = !!stagePrefills && Object.keys(stagePrefills).length > 0;
    return {
      ref: n.ref,
      status: isTrigger ? "completed" as NodeStatus : "pending" as NodeStatus,
      assigneeId: null,
      currentRevision: isTrigger ? 1 : 0,
      submissions: isTrigger ? [{
        submissionId: "trigger",
        revisionNumber: 1,
        submitterId: userId,
        completedAt: nowIso,
      }] : [],
      ...(hasPrefills ? {
        prefills: {
          values: stagePrefills,
          byUserId: userId,
          draftedAt: nowIso,
          accepted: false,
          acceptedById: null,
          acceptedAt: null,
        },
      } : {}),
    };
  });

  const completedNodes: CompletedNodeEntry[] = [{
    nodeRef: template.triggerFormRef,
    submissionId: "trigger",
    submitterId: userId,
    completedAt: new Date().toISOString(),
    revisionNumber: 1,
  }];

  // Walk forward from trigger node
  const nodeSubmissions = new Map<string, Record<string, unknown>>();
  nodeSubmissions.set(template.triggerFormRef, triggerValues);
  // Trigger submitter is the user who triggered the instance.
  const nodeSubmitters = new Map<string, string>();
  nodeSubmitters.set(template.triggerFormRef, userId);

  const transitionLog: TransitionLogEntry[] = [];
  const activated: string[] = [];

  // The node statuses before the walk: the trigger node is already completed here, so it publishes nothing.
  const statusesBeforeWalk = snapshotNodeStatuses(nodeStates);
  const triggerEvaluations = walkForward(
    template.triggerFormRef, nodes, edges, nodeStates,
    triggerValues, nodeSubmissions, transitionLog, activated, userId,
  );

  // Resolve owners for activated nodes — hard fail on unresolved
  // Fallback: template creator as last-resort responsible user
  const responsibleUserId = template.createdById;
  let blocked = false;
  for (const ref of activated) {
    const node = nodes.find(n => n.ref === ref)!;
    const state = nodeStates.find(s => s.ref === ref)!;
    const result = await resolveOwner(prisma, node, nodeSubmissions, template.workspaceId, responsibleUserId, nodeSubmitters);
    if (result.resolved) {
      state.assigneeId = result.userId;
      state.assigneeFallback = result.fallback;
      if (result.fallback) state.assigneeRoleKey = result.roleKey;
    } else {
      state.status = "blocked";
      state.blockedReason = result.reason;
      blocked = true;
    }
  }

  // BLOCKED_NO_TRANSITION at trigger: trigger node has outgoing edges but none match.
  // Symptom would otherwise be an instance that triggers cleanly and immediately sits idle.
  const triggerNoEdgeFired = triggerEvaluations.length > 0 && activated.length === 0;
  if (triggerNoEdgeFired) {
    transitionLog.push({
      fromRef: template.triggerFormRef,
      toRef: "",
      kind: "no_match",
      trigger: "on_submit",
      firedAt: new Date().toISOString(),
      byUserId: userId,
      noMatchEvaluation: triggerEvaluations.map(e => ({
        toRef: e.toRef, edgeKind: e.edgeKind, passed: e.passed, conditions: e.conditions,
      })),
    });
  }

  const slaDeadline = template.slaHours ? new Date(Date.now() + template.slaHours * 3600000) : null;
  const instanceStatus: InstanceStatus = blocked
    ? "BLOCKED_UNRESOLVED_OWNER"
    : triggerNoEdgeFired
      ? "BLOCKED_NO_TRANSITION"
      : "ACTIVE";

  const instance = await prisma.formProcessInstance.create({
    data: {
      templateId,
      // Freeze the template's spec at trigger time so future template edits
      // don't affect this instance's behavior. The engine prefers these over
      // the live template (see resolveTemplateSpec below).
      templateVersion: (template as { version?: number }).version ?? 1,
      nodesSnapshot: nodes as unknown as Prisma.InputJsonValue,
      edgesSnapshot: edges as unknown as Prisma.InputJsonValue,
      // Feature 054: freeze action-button placement at trigger time so live
      // template edits don't affect this instance's runtime button surface.
      actionsSnapshot: ((template as { actions?: unknown }).actions ?? []) as unknown as Prisma.InputJsonValue,
      workspaceId: template.workspaceId,
      masterRecordId: masterRecord.id,
      triggeredById: userId,
      slaDeadline,
      status: instanceStatus,
      activeNodeRefs: (blocked ? [] : activated) as unknown as Prisma.InputJsonValue,
      nodeStates: nodeStates as unknown as Prisma.InputJsonValue,
      completedNodes: completedNodes as unknown as Prisma.InputJsonValue,
      transitionLog: transitionLog as unknown as Prisma.InputJsonValue,
    },
  });

  await refreshIndexColumnsSafe(prisma, { instanceId: instance.id });

  // The instance is committed: publish the steps the trigger started (spec 080, T116).
  await publishNodeTransitions(
    prisma,
    { workspaceId: template.workspaceId, templateId: template.id, instanceId: instance.id, actorId: userId },
    statusesBeforeWalk,
    nodeStates,
  );

  // Spawn project-step nodes' projects with the real instance id so the
  // sourceFormProcessInstanceId back-link is correct. Persist the updated
  // node states so spawnedProjectId survives.
  const projectStepResult = await spawnProjectStepsForActivatedNodes(
    prisma,
    { instanceId: instance.id, workspaceId: template.workspaceId, userId, masterValues },
    nodes,
    nodeStates,
    activated,
  );
  const checklistResult = await spawnChecklistsForActivatedNodes(
    prisma,
    { instanceId: instance.id, userId },
    nodes,
    nodeStates,
    activated,
  );
  if (
    projectStepResult.spawned.length > 0 ||
    projectStepResult.errors.length > 0 ||
    checklistResult.spawned.length > 0 ||
    checklistResult.errors.length > 0
  ) {
    await prisma.formProcessInstance.update({
      where: { id: instance.id },
      data: { nodeStates: nodeStates as unknown as Prisma.InputJsonValue },
    });
  }

  await addStageHolders(prisma, template.workspaceId, nodeStates);

  // Notifications (preference-aware: in-app + email)
  if (blocked) {
    const blockedNodes = nodeStates.filter(s => s.status === "blocked").map(s => ({ ref: s.ref, reason: s.blockedReason ?? "Unknown" }));
    await notifyInstanceBlocked(prisma, template.createdById, blockedNodes, instance.id, template.name, wsSlug);
  }
  for (const ref of activated) {
    const state = nodeStates.find(s => s.ref === ref)!;
    const node = nodes.find(n => n.ref === ref)!;
    if (state.assigneeId) {
      await notifyNodeActive(prisma, state.assigneeId, node.label, node.labelAr, instance.id, template.name, wsSlug);
    }
  }

  // Pre-populate every NON-activated project_step + checklist node so the
  // trigger user sees full content (tasks, items, assignees) for every stage
  // from day one, regardless of where each stage falls in the sequence. The
  // node stays pending; the spawn just happens early so users can preview /
  // pre-fill / start early. Owners are pre-resolved (best-effort) so each
  // spawned resource has the right assignee.
  const allRefs = nodes.map((n) => n.ref);
  const pendingRefs = allRefs.filter((r) => !activated.includes(r) && r !== template.triggerFormRef);
  for (const ref of pendingRefs) {
    const node = nodes.find((n) => n.ref === ref);
    const state = nodeStates.find((s) => s.ref === ref);
    if (!node || !state) continue;
    if (node.nodeType !== "project_step" && node.nodeType !== "checklist") continue;
    if (state.spawnedProjectId || state.spawnedChecklistRunId) continue;
    if (!state.assigneeId) {
      // Pre-resolve owner so spawned resources are assigned correctly. Failures
      // are silent — the resolver will run again on real activation.
      try {
        const r = await resolveOwner(prisma, node, nodeSubmissions, template.workspaceId, responsibleUserId, nodeSubmitters);
        if (r.resolved) state.assigneeId = r.userId;
      } catch { /* ignore */ }
    }
  }
  await spawnProjectStepsForActivatedNodes(
    prisma,
    { instanceId: instance.id, workspaceId: template.workspaceId, userId, masterValues },
    nodes,
    nodeStates,
    pendingRefs,
  );
  await spawnChecklistsForActivatedNodes(
    prisma,
    { instanceId: instance.id, userId },
    nodes,
    nodeStates,
    pendingRefs,
  );
  await prisma.formProcessInstance.update({
    where: { id: instance.id },
    data: { nodeStates: nodeStates as unknown as Prisma.InputJsonValue },
  });

  // Review-document hook (feature 052): create the per-instance doc post-commit.
  await reviewDocHookSafe(prisma, instance.id, "create", { triggerKind: "trigger" });

  return { data: { instanceId: instance.id, masterRecordId: masterRecord.id, activeNodes: activated } };
}

// ─── Recompute Instance Name (structured nameParts re-render) ───────
//
// Called from the submit/checklist/project completion hooks to keep the
// master record name in sync with newly-available stage/checklist/project
// values. Idempotent: returns early when the rendered name is unchanged.
// Best-effort: errors are swallowed so a naming hiccup never blocks the
// engine's primary state advance (same policy as the review-doc hook).
export async function recomputeInstanceName(
  prisma: PrismaClient,
  instanceId: string,
): Promise<void> {
  try {
    const instance = await prisma.formProcessInstance.findUnique({
      where: { id: instanceId },
      select: {
        id: true, templateId: true, masterRecordId: true,
        nodeStates: true, completedNodes: true,
        nodesSnapshot: true,
      },
    });
    if (!instance) return;

    const template = await prisma.formProcessTemplate.findUnique({
      where: { id: instance.templateId },
      select: { id: true, name: true, nameTemplate: true, nameParts: true, masterTableId: true, triggerFormRef: true, nodes: true },
    });
    if (!template) return;

    const nameParts = (template as { nameParts?: NameTemplateConfig | null }).nameParts ?? null;
    // No structured naming → nothing to recompute. The legacy nameTemplate is
    // a pure function of trigger values, which never change post-trigger, so
    // there's nothing useful to do here.
    if (!nameParts || !Array.isArray(nameParts.parts) || (nameParts.parts.length === 0 && !nameParts.prependTemplateName)) {
      return;
    }

    const nodes = (
      (Array.isArray(instance.nodesSnapshot) && (instance.nodesSnapshot as unknown[]).length > 0)
        ? instance.nodesSnapshot
        : template.nodes
    ) as FormProcessNodeDef[];

    const masterRecord = await prisma.baseRecord.findUnique({
      where: { id: instance.masterRecordId },
      select: { values: true, tableId: true },
    });
    const masterValues = (masterRecord?.values as Record<string, unknown> | null) ?? {};

    // Trigger values live on the master record (keyed by trigger form field
    // slugs because triggerValues was spread into masterValues at trigger time).
    const triggerCtx: Record<string, unknown> = { ...masterValues };

    // Stage values: walk nodeStates → submissions → FormSubmission rows for
    // non-trigger nodes. We index by node ref (stageId) so a NamePart with
    // source="stage" can look up its values directly.
    const nodeStates = (Array.isArray(instance.nodeStates) ? instance.nodeStates : []) as unknown as NodeState[];
    const stageIdBySubmissionId: Record<string, string> = {};
    const submissionIds = new Set<string>();
    for (const s of nodeStates) {
      // Use the latest submission per node (highest revision). Stages can be
      // re-submitted on back-transition; the latest value is canonical.
      const latest = (s.submissions ?? [])
        .filter((sub) => sub.submissionId && sub.submissionId !== "trigger")
        .sort((a, b) => b.revisionNumber - a.revisionNumber)[0];
      if (latest) {
        stageIdBySubmissionId[latest.submissionId] = s.ref;
        submissionIds.add(latest.submissionId);
      }
    }
    const stages: Record<string, Record<string, unknown>> = {};
    if (submissionIds.size > 0) {
      const subRows = await prisma.formSubmission.findMany({
        where: { id: { in: Array.from(submissionIds) } },
        select: { id: true, values: true },
      });
      for (const r of subRows) {
        const stageId = stageIdBySubmissionId[r.id];
        if (stageId) {
          stages[stageId] = (r.values as Record<string, unknown> | null) ?? {};
        }
      }
    }

    // Project context: prefer the first spawned project (project_step) so
    // refs like "project.name" / "project.slug" resolve. Tolerant when no
    // project has been spawned yet — the part renders as empty.
    let projectCtx: { name?: string; slug?: string } | null = null;
    const firstSpawned = nodeStates.find((s) => s.spawnedProjectId);
    if (firstSpawned?.spawnedProjectId) {
      const proj = await prisma.project.findUnique({
        where: { id: firstSpawned.spawnedProjectId },
        select: { name: true, slug: true },
      });
      if (proj) projectCtx = { name: proj.name, slug: proj.slug };
    }

    // Checklist context: for each spawned run, emit the completed items' status
    // as the "value" the author references. The data model stores done/skipped
    // state, not free-form values, so status ("completed" / "skipped") is the
    // closest readable label available. Items are keyed by their TEMPLATE item
    // id (stable under renames) — picker stores the id, engine resolves by id.
    const checklistCtx: Record<string, unknown> = {};
    const runIds = nodeStates.map((s) => s.spawnedChecklistRunId).filter((id): id is string => !!id);
    if (runIds.length > 0) {
      const items = await prisma.processChecklistRunItem.findMany({
        where: { runId: { in: runIds }, status: { in: ["completed", "skipped"] } },
        select: {
          itemId: true,
          status: true,
          completedAt: true,
        },
        orderBy: { completedAt: "asc" },
      });
      for (const it of items) {
        checklistCtx[it.itemId] = it.status;
      }
    }

    const ctx: NameRenderContext = {
      trigger: triggerCtx,
      stages,
      project: projectCtx,
      checklist: checklistCtx,
    };

    const newName = renderNameParts(nameParts, template.name, ctx);
    if (!newName) return;

    const masterTable = await prisma.baseTable.findUnique({
      where: { id: template.masterTableId },
      select: { primaryFieldId: true },
    });
    const primaryFieldId = masterTable?.primaryFieldId ?? null;

    // Skip the write when nothing changed (idempotent re-render).
    const currentMasterRecord = await prisma.baseRecord.findUnique({
      where: { id: instance.masterRecordId },
      select: { values: true, sourceEntityName: true },
    });
    const currentValues = (currentMasterRecord?.values as Record<string, unknown> | null) ?? {};
    const currentName = primaryFieldId ? (currentValues[primaryFieldId] as string | undefined) : undefined;
    if (currentName === newName && currentMasterRecord?.sourceEntityName === newName) {
      return;
    }

    const updatedValues = { ...currentValues };
    if (primaryFieldId) updatedValues[primaryFieldId] = newName;

    await prisma.baseRecord.update({
      where: { id: instance.masterRecordId },
      data: {
        values: updatedValues as Prisma.InputJsonValue,
        sourceEntityName: newName,
      },
    });
  } catch (err) {
    // eslint-disable-next-line no-console
    console.warn(`[recomputeInstanceName] failed instance=${instanceId} err=${(err as Error)?.message ?? err}`);
  }
}

// ─── Submit Step ────────────────────────────────────────────

/** Null when the start form is filled in as it asks; else the refusal, with the fields to mark. */
export async function refuseIncompleteStart(
  prisma: PrismaClient,
  templateId: string,
  triggerValues: Record<string, unknown>,
): Promise<DetailedError | null> {
  const template = await prisma.formProcessTemplate.findUnique({
    where: { id: templateId },
    select: { nodes: true, triggerFormRef: true },
  });
  const nodes = (template?.nodes ?? []) as FormProcessNodeDef[];
  return refuseIncompleteStage(prisma, nodes.find((n) => n.ref === template?.triggerFormRef), triggerValues);
}

/** Null when the form of the stage is filled in as it asks; else the refusal, with the fields to mark. */
async function refuseIncompleteStage(
  prisma: PrismaClient,
  node: FormProcessNodeDef | undefined,
  values: Record<string, unknown>,
): Promise<DetailedError | null> {
  if (!node?.formId) return null;
  const form = await prisma.form.findUnique({ where: { id: node.formId }, select: { fields: true } });
  const fields = (form?.fields ?? []) as Array<Parameters<typeof validateSubmission>[0][number] & { label?: string }>;
  const wrong = new Set(validateSubmission(fields, values).map((e) => e.field));
  if (wrong.size === 0) return null;
  const names = fields.filter((f) => wrong.has(f.key)).map((f) => f.label || f.key);
  return {
    error: "VALIDATION",
    message: `Please fill in first: ${names.join(", ")}`,
    details: { fields: [...wrong] },
  };
}

export async function submitStep(
  prisma: PrismaClient,
  instanceId: string,
  nodeRef: string,
  userId: string,
  submissionId: string,
  values: Record<string, unknown>,
  comment?: string,
  /** Refuse when a required field of the stage's form is empty: for a person who finishes it on the screen. */
  { checkFields = false }: { checkFields?: boolean } = {},
): Promise<DetailedResult<{ activatedNodes: string[]; skippedNodes: string[]; staleNodes: string[]; instanceStatus: InstanceStatus; blockedDiagnostic?: { fromRef: string; evaluatedEdges: { toRef: string; passed: boolean }[] } }>> {
  const instance = await prisma.formProcessInstance.findUnique({ where: { id: instanceId } });
  if (!instance) return { error: "NOT_FOUND", message: "Instance not found" };
  if (await isStrangerToInstance(prisma, instance, userId)) {
    return { error: "NOT_FOUND", message: "Instance not found" };
  }

  // §2a: member with act_on_process_stages OR the step's assigned participant.
  // Spec 078 T225 — the RIGHT is checked before the instance's state is
  // disclosed: an external participant assigned to a different step used to
  // be told `Instance is ${status}` here before requireStageActor refused
  // them. Authorisation first, state second.
  const stageAuthz = await requireStageActor(prisma, instanceId, [nodeRef], userId);
  if (stageAuthz) return stageAuthz;

  if (instance.status !== "ACTIVE") return { error: "BAD_REQUEST", message: "Instance is not active" };

  // Feature 053: prefill acceptance gate.
  // If this node has prefills attached and they have not been explicitly
  // accepted yet (FR-013a), refuse submission. The owner must call
  // `acceptPrefills` first; that flips `accepted=true` and writes a
  // `prefill_accepted` event to the transition log.
  const preGateNodeStates = (Array.isArray(instance.nodeStates) ? instance.nodeStates : []) as unknown as NodeState[];
  const targetState = preGateNodeStates.find((s) => s.ref === nodeRef);
  const targetPrefills = (targetState as unknown as { prefills?: { accepted?: boolean } } | undefined)?.prefills;
  if (targetPrefills && targetPrefills.accepted === false) {
    return {
      error: "PREFILLS_PENDING",
      message: "Pre-fills from the trigger user must be accepted before this stage can be submitted.",
    };
  }

  const template = await prisma.formProcessTemplate.findUnique({
    where: { id: instance.templateId },
    include: { workspace: { select: { slug: true } } },
  });
  if (!template) return { error: "NOT_FOUND", message: "Template not found" };
  const wsSlug = (template as any).workspace?.slug ?? "app";

  // Prefer the instance-level snapshot (frozen at trigger) so template edits
  // don't impact in-flight or completed instances. Older instances created
  // before snapshotting fall back to the live template spec.
  const instSnap = instance as unknown as { nodesSnapshot?: unknown; edgesSnapshot?: unknown };
  const nodes = (
    Array.isArray(instSnap.nodesSnapshot) && instSnap.nodesSnapshot.length > 0
      ? instSnap.nodesSnapshot
      : template.nodes
  ) as FormProcessNodeDef[];
  const edges = (
    Array.isArray(instSnap.edgesSnapshot)
      ? instSnap.edgesSnapshot
      : template.edges
  ) as FormProcessEdgeDef[];
  const activeNodeRefs = instance.activeNodeRefs as string[];
  const nodeStates = instance.nodeStates as NodeState[];
  const completedNodes = instance.completedNodes as CompletedNodeEntry[];
  const statusesBeforeSubmit = snapshotNodeStatuses(nodeStates);
  const transitionLog = instance.transitionLog as TransitionLogEntry[];

  // Validate node is active
  if (!activeNodeRefs.includes(nodeRef)) {
    return { error: "BAD_REQUEST", message: `Node '${nodeRef}' is not active` };
  }

  if (checkFields) {
    const refused = await refuseIncompleteStage(prisma, nodes.find((n) => n.ref === nodeRef), values);
    if (refused) return refused;
  }

  // ─── Body-id tenancy (spec 078 R2) ─────────────────────────
  // submissionId and the values arrive in the request BODY, invisible to the
  // route-level workspaceGuard — the service tenancy-checks them here, BEFORE
  // any state mutation (refuse rather than write).
  const nodeDef = nodes.find(n => n.ref === nodeRef);

  // 1. submissionId: a REAL FormSubmission row with this id must belong to
  // this instance's workspace and, for a form node, to the node's own form.
  // Synthetic engine ids ("trigger", "action-…", acceptance-test ids) do not
  // resolve to a row and pass through unchanged.
  if (submissionId) {
    const sub = await prisma.formSubmission.findFirst({
      where: { id: submissionId },
      select: { id: true, formId: true, form: { select: { workspaceId: true } } },
    });
    if (sub) {
      const inWorkspace = sub.form?.workspaceId === instance.workspaceId;
      const nodeIsForm = (nodeDef?.nodeType ?? "form") === "form";
      const matchesNodeForm = !nodeIsForm || sub.formId === nodeDef?.formId;
      if (!inWorkspace || !matchesNodeForm) {
        return { error: "NOT_FOUND", message: "Submission not found" };
      }
    }
  }

  // 2. Relation values: a form node's relation/link field values are record
  // ids — every id present must be a live record of THIS instance's workspace
  // (the same NOT_FOUND a missing record id gets).
  if (nodeDef && (nodeDef.nodeType ?? "form") === "form" && nodeDef.formId && Object.keys(values).length > 0) {
    const formRow = await prisma.form.findUnique({
      where: { id: nodeDef.formId },
      select: { fields: true },
    });
    const relationKeys = new Set(
      (((formRow?.fields as { key?: unknown; type?: unknown }[] | null) ?? []))
        .filter((f) => f.type === "relation" || f.type === "link")
        .map((f) => String(f.key)),
    );
    const relationIds = new Set<string>();
    for (const [key, v] of Object.entries(values)) {
      if (!relationKeys.has(key)) continue;
      for (const item of Array.isArray(v) ? v : [v]) {
        if (typeof item === "string" && item) relationIds.add(item);
      }
    }
    if (relationIds.size > 0) {
      const ownedRecords = await prisma.baseRecord.findMany({
        where: { id: { in: [...relationIds] }, deletedAt: null, table: { workspaceId: instance.workspaceId } },
        select: { id: true },
      });
      if (ownedRecords.length !== relationIds.size) {
        return { error: "NOT_FOUND", message: "Not found" };
      }
    }
  }

  // Record submission
  const state = nodeStates.find(s => s.ref === nodeRef)!;
  const revisionNumber = state.currentRevision + 1;
  state.status = "completed";
  state.currentRevision = revisionNumber;
  state.submissions.push({
    submissionId,
    revisionNumber,
    submitterId: userId,
    completedAt: new Date().toISOString(),
  });

  completedNodes.push({
    nodeRef,
    submissionId,
    submitterId: userId,
    completedAt: new Date().toISOString(),
    revisionNumber,
  });

  // Remove from active
  const newActive = activeNodeRefs.filter(r => r !== nodeRef);

  // Build node submissions map for condition evaluation
  const nodeSubmissions = buildSubmissionsMap(completedNodes, nodes, values, nodeRef);
  nodeSubmissions.set(nodeRef, values);
  // Build per-node submitter map (mirrors nodeSubmissions). The currently
  // submitted node is included via currentRef/currentSubmitterId so the
  // immediate next-stage owner resolution sees this submitter.
  const nodeSubmitters = buildSubmittersMap(completedNodes, nodeRef, userId);

  const activated: string[] = [];
  const skipped: string[] = [];

  // Walk forward — keep the per-edge evaluation trace so we can detect "no edge matched"
  // and emit a BLOCKED_NO_TRANSITION diagnostic instead of silently leaving the instance
  // ACTIVE with empty activeNodeRefs.
  const edgeEvaluations = walkForward(
    nodeRef, nodes, edges, nodeStates, values, nodeSubmissions, transitionLog, activated, userId, comment,
  );

  // Collect skipped
  for (const s of nodeStates) {
    if (s.status === "skipped" && !skipped.includes(s.ref)) skipped.push(s.ref);
  }

  const submittedNode = nodes.find(n => n.ref === nodeRef);
  let instanceStatus: InstanceStatus = "ACTIVE";

  // Resolve owners for newly activated nodes — hard fail on unresolved
  const responsibleUserId = template.createdById;
  const staleNodes: string[] = [];
  let blocked = false;
  for (const ref of activated) {
    const node = nodes.find(n => n.ref === ref)!;
    const ns = nodeStates.find(s => s.ref === ref)!;
    const result = await resolveOwner(prisma, node, nodeSubmissions, template.workspaceId, responsibleUserId, nodeSubmitters);
    if (result.resolved) {
      ns.assigneeId = result.userId;
      ns.assigneeFallback = result.fallback;
      if (result.fallback) ns.assigneeRoleKey = result.roleKey;
    } else {
      ns.status = "blocked";
      ns.blockedReason = result.reason;
      blocked = true;
    }
  }
  if (blocked) instanceStatus = "BLOCKED_UNRESOLVED_OWNER";

  // Spawn project-step nodes' projects + checklist runs for newly activated refs.
  const masterValuesForSubmit = (await prisma.baseRecord.findUnique({
    where: { id: instance.masterRecordId },
    select: { values: true },
  }))?.values as Record<string, unknown> | undefined;
  await spawnProjectStepsForActivatedNodes(
    prisma,
    {
      instanceId,
      workspaceId: template.workspaceId,
      userId,
      masterValues: masterValuesForSubmit ?? {},
    },
    nodes,
    nodeStates,
    activated,
  );
  await spawnChecklistsForActivatedNodes(
    prisma,
    { instanceId, userId },
    nodes,
    nodeStates,
    activated,
  );

  // Auto-advance pre-spawned nodes whose work was completed during pending —
  // so completing the upstream stage doesn't leave a "ready but already done"
  // child stage stuck in active state. Cascades downstream until none remain.
  const cascade = await advanceCompletedPreSpawnedNodes(
    prisma,
    template.workspaceId,
    template.createdById,
    nodes, edges, nodeStates, completedNodes, transitionLog, activated, userId,
  );
  if (cascade.length > 0) {
    activated.push(...cascade);
    await spawnProjectStepsForActivatedNodes(
      prisma,
      { instanceId, workspaceId: template.workspaceId, userId, masterValues: masterValuesForSubmit ?? {} },
      nodes, nodeStates, cascade,
    );
    await spawnChecklistsForActivatedNodes(
      prisma,
      { instanceId, userId },
      nodes, nodeStates, cascade,
    );
  }

  const finalActive = [...newActive, ...activated.filter((r) => {
    const s = nodeStates.find((ss) => ss.ref === r);
    return s?.status === "active";
  })];

  // BLOCKED_NO_TRANSITION: this submission completed but produced no path forward.
  // - Some edges existed (else there'd be nothing to evaluate — terminal nodes are valid)
  // - No edge condition matched
  // - Submitted node is not terminal and no other nodes are still active
  // - Instance is not already COMPLETED or owner-blocked
  // Without this, the instance stays ACTIVE with activeNodeRefs:[] — alive but undriveable.
  let blockedDiagnostic:
    | { fromRef: string; evaluatedEdges: { toRef: string; passed: boolean }[] }
    | undefined;
  const noEdgeFired = edgeEvaluations.length > 0 && activated.length === 0 && skipped.length === 0;
  const submittedIsTerminal = !!submittedNode?.isTerminal;
  if (
    instanceStatus === "ACTIVE" &&
    finalActive.length === 0 &&
    noEdgeFired &&
    !submittedIsTerminal
  ) {
    instanceStatus = "BLOCKED_NO_TRANSITION";
    transitionLog.push({
      fromRef: nodeRef,
      toRef: "",
      kind: "no_match",
      trigger: "on_submit",
      firedAt: new Date().toISOString(),
      byUserId: userId,
      ...(comment ? { comment } : {}),
      noMatchEvaluation: edgeEvaluations.map(e => ({
        toRef: e.toRef,
        edgeKind: e.edgeKind,
        passed: e.passed,
        conditions: e.conditions,
      })),
    });
    blockedDiagnostic = {
      fromRef: nodeRef,
      evaluatedEdges: edgeEvaluations.map(e => ({ toRef: e.toRef, passed: e.passed })),
    };
  }

  if (instanceStatus === "ACTIVE" && isProcessFinished(nodes, edges, nodeStates)) instanceStatus = "COMPLETED";

  // Update instance
  await prisma.formProcessInstance.update({
    where: { id: instanceId },
    data: {
      activeNodeRefs: finalActive as unknown as Prisma.InputJsonValue,
      nodeStates: nodeStates as unknown as Prisma.InputJsonValue,
      completedNodes: completedNodes as unknown as Prisma.InputJsonValue,
      transitionLog: transitionLog as unknown as Prisma.InputJsonValue,
      status: instanceStatus,
      ...(instanceStatus === "COMPLETED" ? { completedAt: new Date() } : {}),
    },
  });

  await addStageHolders(prisma, template.workspaceId, nodeStates);

  await publishNodeTransitions(
    prisma,
    { workspaceId: template.workspaceId, templateId: instance.templateId, instanceId, actorId: userId },
    statusesBeforeSubmit,
    nodeStates,
  );

  await refreshIndexColumnsSafe(prisma, { instanceId });

  // Structured nameParts re-render: pick up the just-submitted stage's values
  // in the master record name. No-op for templates without nameParts. Errors
  // are swallowed inside the helper so a naming hiccup never blocks the
  // engine's primary state advance.
  await recomputeInstanceName(prisma, instanceId);

  // Notifications (preference-aware: in-app + email)
  for (const ref of activated) {
    const ns = nodeStates.find(s => s.ref === ref)!;
    const node = nodes.find(n => n.ref === ref)!;
    if (ns.assigneeId) {
      await notifyNodeActive(prisma, ns.assigneeId, node.label, node.labelAr, instanceId, template.name, wsSlug);
    }
  }
  if (instanceStatus === "COMPLETED") {
    await notifyInstanceComplete(prisma, instance.triggeredById, instanceId, template.name, wsSlug);

    // Publish `form_process.instance_completed` after the write above has committed (spec 080, T075).
    fireAndForget(publishWorkflowEvents(prisma, [instanceCompletedEvent({
      instanceId, templateId: template.id, templateName: template.name, masterRecordId: instance.masterRecordId,
      workspaceId: template.workspaceId, actorId: userId,
    })]), "form-process:publish-workflow-events");

    await fireOnCompleteActions(prisma, {
      instanceId, masterRecordId: instance.masterRecordId, workspaceId: template.workspaceId, userId,
      nodes, nodeStates, transitionLog,
    });
  }
  if (blocked) {
    const blockedNodes = nodeStates.filter(s => s.status === "blocked").map(s => ({ ref: s.ref, reason: s.blockedReason ?? "Unknown" }));
    await notifyInstanceBlocked(prisma, template.createdById, blockedNodes, instanceId, template.name, wsSlug);
  }
  if (instanceStatus === "BLOCKED_NO_TRANSITION") {
    // Reuse the unresolved-owner notification surface — semantically the instance is blocked
    // and the template owner should know why nothing advanced.
    await notifyInstanceBlocked(
      prisma, template.createdById,
      [{ ref: nodeRef, reason: `No outgoing edge from '${nodeRef}' matched the submission. Check edge conditions.` }],
      instanceId, template.name, wsSlug,
    );
  }

  // Review-document hook (feature 052). Update on every transition; freeze on terminal.
  await reviewDocHookSafe(prisma, instanceId, "update", { triggerKind: "submit" });
  if (instanceStatus === "COMPLETED") {
    await reviewDocHookSafe(prisma, instanceId, "freeze", { triggerKind: "terminal" });
  }

  return { data: { activatedNodes: activated, skippedNodes: skipped, staleNodes, instanceStatus, ...(blockedDiagnostic ? { blockedDiagnostic } : {}) } };
}

// ─── Accept Prefills (feature 053, FR-013b) ────────────────
//
// Owner of an active stage explicitly accepts the pre-fills carried over
// from the trigger user's draft. Flips nodeStates[i].prefills.accepted=true
// and appends a "prefill_accepted" event to transitionLog. Idempotent.
// Fires the existing review-doc update hook so the review document reflects
// the acceptance immediately.

export async function acceptPrefills(
  prisma: PrismaClient,
  instanceId: string,
  nodeRef: string,
  userId: string,
): Promise<ServiceResult<{ instanceId: string; nodeRef: string; accepted: true; acceptedAt: string; acceptedById: string }>> {
  const instance = await prisma.formProcessInstance.findUnique({ where: { id: instanceId } });
  if (!instance) return { error: "NOT_FOUND", message: "Instance not found" };

  // §2a: member with act_on_process_stages OR the step's assigned participant.
  const stageAuthz = await requireStageActor(prisma, instanceId, [nodeRef], userId);
  if (stageAuthz) return stageAuthz;

  const nodeStates = (Array.isArray(instance.nodeStates) ? instance.nodeStates : []) as unknown as NodeState[];
  const idx = nodeStates.findIndex((s) => s.ref === nodeRef);
  if (idx < 0) return { error: "NOT_FOUND", message: `Node ${nodeRef} not found on instance` };

  type NodeStateWithPrefills = NodeState & {
    prefills?: {
      values: Record<string, unknown>;
      byUserId: string;
      draftedAt: string;
      accepted: boolean;
      acceptedById: string | null;
      acceptedAt: string | null;
    };
  };
  const targetNode = nodeStates[idx]! as NodeStateWithPrefills;
  if (!targetNode.prefills) {
    return { error: "BAD_REQUEST", message: "Node has no pre-fills to accept" };
  }

  const nowIso = new Date().toISOString();

  // Idempotent: if already accepted, return current values without further mutation.
  if (targetNode.prefills.accepted) {
    return {
      data: {
        instanceId,
        nodeRef,
        accepted: true,
        acceptedAt: targetNode.prefills.acceptedAt ?? nowIso,
        acceptedById: targetNode.prefills.acceptedById ?? userId,
      },
    };
  }

  // Apply the acceptance and append the transition-log event.
  targetNode.prefills.accepted = true;
  targetNode.prefills.acceptedById = userId;
  targetNode.prefills.acceptedAt = nowIso;
  nodeStates[idx] = targetNode;

  const transitionLog = (Array.isArray(instance.transitionLog) ? instance.transitionLog : []) as unknown as TransitionLogEntry[];
  transitionLog.push({
    fromRef: nodeRef,
    toRef: nodeRef,
    kind: "prefill_accepted" as TransitionLogEntry["kind"],
    trigger: "manual" as unknown as TransitionLogEntry["trigger"],
    firedAt: nowIso,
    byUserId: userId,
  });

  await prisma.formProcessInstance.update({
    where: { id: instanceId },
    data: {
      nodeStates: nodeStates as unknown as Prisma.InputJsonValue,
      transitionLog: transitionLog as unknown as Prisma.InputJsonValue,
    },
  });

  // Refresh the review document (feature 052 hook) so the acceptance shows
  // immediately in the review surface. Wrapped per FR-016 — engine integrity
  // is independent of doc integrity.
  await reviewDocHookSafe(prisma, instanceId, "update", { triggerKind: "submit" });

  return {
    data: {
      instanceId,
      nodeRef,
      accepted: true,
      acceptedAt: nowIso,
      acceptedById: userId,
    },
  };
}

// ─── Back-Transition (Reject) ───────────────────────────────

export async function rejectStep(
  prisma: PrismaClient,
  instanceId: string,
  fromNodeRef: string,
  toNodeRef: string,
  userId: string,
  comment?: string,
): Promise<ServiceResult<{ activatedNodes: string[]; staleNodes: string[] }>> {
  const instance = await prisma.formProcessInstance.findUnique({ where: { id: instanceId } });
  if (!instance) return { error: "NOT_FOUND", message: "Instance not found" };
  if (await isStrangerToInstance(prisma, instance, userId)) {
    return { error: "NOT_FOUND", message: "Instance not found" };
  }

  // §2a: member with act_on_process_stages OR the step's assigned participant
  // ("that step" = the stage being rejected back, i.e. fromNodeRef).
  // Spec 078 T225 — the right is checked before the instance's status is
  // disclosed (see submitStep).
  const stageAuthz = await requireStageActor(prisma, instanceId, [fromNodeRef], userId);
  if (stageAuthz) return stageAuthz;

  if (instance.status !== "ACTIVE") return { error: "BAD_REQUEST", message: "Instance is not active" };

  const template = await prisma.formProcessTemplate.findUnique({
    where: { id: instance.templateId },
    include: { workspace: { select: { slug: true } } },
  });
  if (!template) return { error: "NOT_FOUND", message: "Template not found" };
  const wsSlug = (template as any).workspace?.slug ?? "app";

  // Prefer instance-level frozen snapshot — see triggerInstance.
  const rejectInstSnap = instance as unknown as { nodesSnapshot?: unknown; edgesSnapshot?: unknown };
  const edges = (
    Array.isArray(rejectInstSnap.edgesSnapshot)
      ? rejectInstSnap.edgesSnapshot
      : template.edges
  ) as FormProcessEdgeDef[];
  const nodeStates = instance.nodeStates as NodeState[];
  const activeNodeRefs = instance.activeNodeRefs as string[];
  const transitionLog = instance.transitionLog as TransitionLogEntry[];
  const statusesBeforeReject = snapshotNodeStatuses(nodeStates);

  // Find the back-edge
  const backEdge = edges.find(e => e.fromRef === fromNodeRef && e.toRef === toNodeRef && e.kind === "back");
  if (!backEdge) {
    return { error: "BAD_REQUEST", message: `No back-edge from '${fromNodeRef}' to '${toNodeRef}'` };
  }

  // Validate fromNode is active
  if (!activeNodeRefs.includes(fromNodeRef)) {
    return { error: "BAD_REQUEST", message: `Node '${fromNodeRef}' is not active` };
  }

  // Mark target node as active (re-open for revision)
  const targetState = nodeStates.find(s => s.ref === toNodeRef)!;
  targetState.status = "active";
  // Re-activated by reject — give it a fresh SLA window.
  targetState.activatedAt = new Date().toISOString();
  targetState.slaNotificationsSent = [];

  // Remove fromNode from active, add toNode
  const staleNodes: string[] = [];
  const newActive = activeNodeRefs.filter(r => r !== fromNodeRef);
  newActive.push(toNodeRef);

  // Mark fromNode as pending (waiting for re-submission downstream)
  const fromState = nodeStates.find(s => s.ref === fromNodeRef)!;
  fromState.status = "pending";

  // Invalidate downstream nodes — set node status to stale (staleness is node-level, not per-submission)
  if (backEdge.invalidatesDownstream) {
    for (const ref of backEdge.invalidatesDownstream) {
      const ds = nodeStates.find(s => s.ref === ref);
      if (ds) {
        ds.status = "stale";
        staleNodes.push(ref);
      }
    }
  }

  // Log transition
  transitionLog.push({
    fromRef: fromNodeRef,
    toRef: toNodeRef,
    kind: "back",
    trigger: "on_reject",
    firedAt: new Date().toISOString(),
    byUserId: userId,
    comment,
  });

  // Resolve owner for re-activated node
  const nodes = (
    Array.isArray(rejectInstSnap.nodesSnapshot) && rejectInstSnap.nodesSnapshot.length > 0
      ? rejectInstSnap.nodesSnapshot
      : template.nodes
  ) as FormProcessNodeDef[];
  const nodeSubmissions = buildSubmissionsMap(
    instance.completedNodes as CompletedNodeEntry[], nodes, {}, "",
  );
  const nodeSubmitters = buildSubmittersMap(
    instance.completedNodes as CompletedNodeEntry[],
  );
  const targetNode = nodes.find(n => n.ref === toNodeRef)!;
  const ownerResult = await resolveOwner(prisma, targetNode, nodeSubmissions, template.workspaceId, template.createdById, nodeSubmitters);
  if (ownerResult.resolved) {
    targetState.assigneeId = ownerResult.userId;
    targetState.assigneeFallback = ownerResult.fallback;
    if (ownerResult.fallback) targetState.assigneeRoleKey = ownerResult.roleKey;
  } else {
    targetState.status = "blocked";
    targetState.blockedReason = ownerResult.reason;
  }

  await prisma.formProcessInstance.update({
    where: { id: instanceId },
    data: {
      activeNodeRefs: newActive as unknown as Prisma.InputJsonValue,
      nodeStates: nodeStates as unknown as Prisma.InputJsonValue,
      transitionLog: transitionLog as unknown as Prisma.InputJsonValue,
    },
  });

  await addStageHolders(prisma, instance.workspaceId, nodeStates);

  await publishNodeTransitions(
    prisma,
    { workspaceId: instance.workspaceId, templateId: instance.templateId, instanceId, actorId: userId },
    statusesBeforeReject,
    nodeStates,
  );

  await refreshIndexColumnsSafe(prisma, { instanceId });

  // Notify target owner + notify stale node submitters
  if (ownerResult.resolved) {
    await notifyNodeActive(prisma, ownerResult.userId, targetNode.label, targetNode.labelAr, instanceId, template.name, wsSlug);
  }
  // Notify original submitters of stale nodes
  for (const ref of staleNodes) {
    const staleState = nodeStates.find(s => s.ref === ref);
    const lastSub = staleState?.submissions[staleState.submissions.length - 1];
    if (lastSub) {
      const staleNode = nodes.find(n => n.ref === ref);
      await notifyNodeStale(prisma, lastSub.submitterId, staleNode?.label ?? ref, staleNode?.labelAr, comment, instanceId, template.name, wsSlug);
    }
  }

  // Review-document hook (feature 052): rejection updates state + invalidations.
  await reviewDocHookSafe(prisma, instanceId, "update", { triggerKind: "reject" });

  return { data: { activatedNodes: [toNodeRef], staleNodes } };
}

// ─── Cancel Instance ────────────────────────────────────────

export async function cancelInstance(
  prisma: PrismaClient,
  instanceId: string,
): Promise<ServiceResult<{ cancelled: boolean }>> {
  const instance = await prisma.formProcessInstance.findUnique({ where: { id: instanceId } });
  if (!instance) return { error: "NOT_FOUND", message: "Instance not found" };
  if (instance.status !== "ACTIVE") return { error: "BAD_REQUEST", message: "Instance is not active" };

  // Walk nodeStates and flip every "active" node to "cancelled". Without
  // this, refreshIndexColumns (which derives activeAssigneeIds from
  // nodeStates[].status === "active") leaves the assignee list populated
  // and the cancelled instance keeps showing up in the assigned-to-me
  // feed and the at-risk dashboard widget. PR-L's spec was explicit that
  // cancellation must drain activeAssigneeIds to [].
  const nodeStates = (instance.nodeStates as unknown as NodeState[]).map((s) =>
    s.status === "active" ? { ...s, status: "cancelled" as NodeStatus } : s,
  );

  await prisma.formProcessInstance.update({
    where: { id: instanceId },
    data: {
      status: "CANCELLED",
      cancelledAt: new Date(),
      activeNodeRefs: [] as unknown as Prisma.InputJsonValue,
      nodeStates: nodeStates as unknown as Prisma.InputJsonValue,
    },
  });

  await refreshIndexColumnsSafe(prisma, { instanceId });

  // Review-document hook (feature 052): cancel is a terminal — freeze the doc.
  await reviewDocHookSafe(prisma, instanceId, "freeze", { triggerKind: "cancel" });

  return { data: { cancelled: true } };
}

/**
 * Cancelling a run as such, not as the action of a step: "Act on Process Stages" has to reach its starter or the maker
 * of its process. Its callers ask "Manage Process Status" (spec 088).
 */
export async function cancelInstanceBy(
  prisma: PrismaClient,
  instanceId: string,
  userId: string,
): Promise<ServiceResult<{ cancelled: boolean }>> {
  const instance = await prisma.formProcessInstance.findUnique({
    where: { id: instanceId },
    select: { workspaceId: true, triggeredById: true, template: { select: { createdById: true } } },
  });
  if (!instance) return { error: "NOT_FOUND", message: "Instance not found" };
  const owners = [instance.triggeredById, instance.template.createdById];
  if (!(await reachesAnyOf(prisma, userId, instance.workspaceId, "act_on_process_stages", owners))) {
    return { error: "FORBIDDEN", message: "Your role allows cancelling only runs that are yours or your team's" };
  }
  return cancelInstance(prisma, instanceId);
}

// ─── Get Instance ───────────────────────────────────────────

export async function getInstance(
  prisma: PrismaClient,
  instanceId: string,
  viewerId: string,
): Promise<ServiceResult<unknown>> {
  const instance = await prisma.formProcessInstance.findUnique({
    where: { id: instanceId },
    include: {
      template: {
        select: {
          ...RUN_NAME_TEMPLATE, nameAr: true, nodes: true, edges: true, actions: true, masterTableId: true,
          masterTable: { select: { primaryFieldId: true } },
        },
      },
      triggeredBy: { select: PERSON },
      // Master record values feed the document renderer's "Master record" summary
      // section. Selecting `values` keeps the payload bounded — no need for the
      // full BaseRecord row's relations.
      masterRecord: { select: { id: true, values: true, sourceEntityName: true } },
      comments: {
        where: { deletedAt: null },
        orderBy: { createdAt: "asc" },
        include: { author: { select: { id: true, name: true } } },
      },
    },
  });
  if (!instance) return { error: "NOT_FOUND", message: "Instance not found" };

  // The open projects this run made, so the status page can render the "Launched execution" header chip.
  const access = await getProjectAccess(prisma, viewerId, instance.workspaceId);
  const spawnedProjects = await prisma.project.findMany({
    where: projectWhere(access, { sourceFormProcessInstanceId: instanceId }),
    select: {
      id: true, name: true, slug: true, color: true, icon: true,
      workspace: { select: { slug: true } },
      processTemplate: { select: { id: true, project: { select: { id: true, name: true } } } },
      createdAt: true,
    },
    orderBy: { createdAt: "desc" },
  });
  const shown = hideClosedProjects(access, instance);
  // A rendered name is stored a second time, as the value of the primary field.
  const masterRecordValues = { ...((instance.masterRecord?.values as Record<string, unknown> | null) ?? {}) };
  const { primaryFieldId = null } = instance.template.masterTable ?? {};
  if (runNameIsClosed(access, instance) && primaryFieldId && primaryFieldId in masterRecordValues) {
    masterRecordValues[primaryFieldId] = instance.template.name;
  }

  // ─── Document renderer payload (PR-O Phase A) ─────────────
  // Load the full per-node submission payloads referenced by nodeStates so the
  // canonical document can render every recorded value, plus the form schemas
  // so each value can be rendered with its proper field label / type.
  // The "trigger" sentinel is filtered out — those values live on the master
  // record instead and are rendered from masterRecord.values.

  const nodeStates = instance.nodeStates as unknown as NodeState[];
  const submissionIds: string[] = Array.from(
    new Set(
      nodeStates
        .flatMap((s) => s.submissions ?? [])
        .map((sub) => sub.submissionId)
        .filter((id): id is string => Boolean(id) && id !== "trigger"),
    ),
  );

  const submissionRows = submissionIds.length
    ? await prisma.formSubmission.findMany({
        where: { id: { in: submissionIds } },
        select: {
          id: true, values: true, status: true, createdAt: true, submitterId: true,
          submitter: { select: PERSON },
        },
      })
    : [];

  const submissionsById: Record<string, {
    id: string;
    values: Record<string, unknown>;
    status: string;
    createdAt: string;
    submitterId: string | null;
    submitterName: string;
  }> = {};
  for (const row of submissionRows) {
    submissionsById[row.id] = {
      id: row.id,
      values: (row.values as Record<string, unknown> | null) ?? {},
      status: row.status,
      createdAt: row.createdAt.toISOString(),
      submitterId: row.submitterId,
      submitterName: row.submitter?.name ?? "Unknown",
    };
  }

  // Collect every distinct formId referenced by the template's nodes (so the
  // renderer can label submission values by their authored form field) and
  // load the form schemas in a single query.
  const templateNodes = (instance.template.nodes as FormProcessNodeDef[]) ?? [];
  const formIds: string[] = Array.from(
    new Set(templateNodes.map((n) => n.formId).filter((id): id is string => Boolean(id))),
  );
  const formRows = formIds.length
    ? await prisma.form.findMany({
        where: { id: { in: formIds } },
        select: { id: true, name: true, fields: true },
      })
    : [];
  const formsById: Record<string, { id: string; name: string; fields: unknown[] }> = {};
  for (const row of formRows) {
    formsById[row.id] = {
      id: row.id,
      name: row.name,
      fields: (row.fields as unknown[] | null) ?? [],
    };
  }

  // Load BaseFields for the master table so the document can render master
  // record values with their proper labels and field types. Ordered by
  // position to mirror the table editor's column order.
  const masterFieldsRaw = instance.template.masterTableId
    ? await prisma.baseField.findMany({
        where: { tableId: instance.template.masterTableId, deletedAt: null },
        select: { id: true, name: true, type: true, config: true, position: true },
        orderBy: { position: "asc" },
      })
    : [];
  const masterFields = masterFieldsRaw.map((f) => ({
    id: f.id,
    // BaseField has no "key" column — surface null so the renderer can fall
    // back to id-based lookup against the master record values blob.
    key: null as string | null,
    name: f.name,
    type: f.type,
    position: f.position,
    config: f.config,
  }));

  return {
    data: {
      id: instance.id,
      templateId: instance.templateId,
      templateName: instance.template.name,
      templateNameAr: instance.template.nameAr,
      workspaceId: instance.workspaceId,
      masterRecordId: instance.masterRecordId,
      triggeredBy: instance.triggeredBy,
      triggeredAt: instance.triggeredAt.toISOString(),
      slaDeadline: instance.slaDeadline?.toISOString() ?? null,
      status: instance.status,
      activeNodeRefs: instance.activeNodeRefs,
      nodeStates: shown.nodeStates,
      completedNodes: shown.completedNodes,
      transitionLog: shown.transitionLog,
      nodes: instance.template.nodes,
      edges: instance.template.edges,
      // Feature 054: prefer the instance's frozen actionsSnapshot, fall back
      // to live template.actions so older instances and freshly triggered
      // ones both work.
      actions: resolveActions(
        instance as unknown as { actionsSnapshot?: unknown },
        instance.template as unknown as { actions?: unknown },
      ),
      triggeredById: instance.triggeredById,
      comments: instance.comments.map((c: any) => ({
        id: c.id, nodeRef: c.nodeRef, authorName: c.author.name,
        content: c.content, createdAt: c.createdAt.toISOString(),
      })),
      // Cross-type chaining: projects spawned by on_complete actions. UI uses
      // the first one for the header "Launched execution:" link; any extras
      // render as follow-ups below.
      spawnedProjects: spawnedProjects.map((p) => ({
        id: p.id,
        name: p.name,
        slug: p.slug,
        color: p.color,
        icon: p.icon,
        workspaceSlug: p.workspace?.slug ?? "app",
        processTemplateName:
          p.processTemplate && canOpen(access, { projectId: p.processTemplate.project.id }) ? p.processTemplate.project.name : null,
        createdAt: p.createdAt.toISOString(),
      })),
      completedAt: instance.completedAt?.toISOString() ?? null,
      cancelledAt: instance.cancelledAt?.toISOString() ?? null,
      // ─── Document renderer payload (PR-O Phase A) ─────────
      masterRecordValues,
      masterRecordName: runName(access, instance, instance.masterRecord?.sourceEntityName ?? null),
      masterFields,
      submissionsById,
      formsById,
    },
  };
}

// ─── List Instances ─────────────────────────────────────────

export async function listInstances(
  prisma: PrismaClient,
  workspaceId: string,
  viewerId: string,
  filters?: {
    templateId?: string;
    status?: string;
    statuses?: string[];
    search?: string;
    assigneeId?: string;
    involvingUserId?: string;
    triggeredAfter?: Date | string;
    triggeredBefore?: Date | string;
    limit?: number;
    cursor?: string;
  },
): Promise<ServiceResult<{ items: unknown[]; nextCursor: string | null; total: number }>> {
  const parsedLimit = Number(filters?.limit);
  const limit = Math.min(Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : 50, 100);
  const access = await getProjectAccess(prisma, viewerId, workspaceId);
  const where: Prisma.FormProcessInstanceWhereInput = { workspaceId };
  if (filters?.templateId) where.templateId = filters.templateId;
  if (filters?.status) where.status = filters.status;
  if (filters?.statuses && filters.statuses.length > 0) {
    where.status = { in: filters.statuses };
  }
  if (filters?.search && filters.search.trim()) {
    where.AND = runSearch(access, filters.search.trim());
  }
  if (filters?.assigneeId) {
    where.activeAssigneeIds = { has: filters.assigneeId };
  }
  if (filters?.involvingUserId) {
    // "Activities I'm part of" — user triggered it OR is currently an active assignee.
    where.OR = [
      { triggeredById: filters.involvingUserId },
      { activeAssigneeIds: { has: filters.involvingUserId } },
    ];
  }
  if (filters?.triggeredAfter || filters?.triggeredBefore) {
    where.triggeredAt = {};
    if (filters.triggeredAfter) where.triggeredAt.gte = new Date(filters.triggeredAfter);
    if (filters.triggeredBefore) where.triggeredAt.lte = new Date(filters.triggeredBefore);
  }

  const [instances, total] = await Promise.all([
    prisma.formProcessInstance.findMany({
      where,
      orderBy: { triggeredAt: "desc" },
      take: limit + 1,
      ...(filters?.cursor && { cursor: { id: filters.cursor }, skip: 1 }),
      include: {
        template: { select: { ...RUN_NAME_TEMPLATE, nodes: true } },
        triggeredBy: { select: { name: true } },
        masterRecord: { select: { sourceEntityName: true } },
      },
    }),
    prisma.formProcessInstance.count({ where }),
  ]);

  const hasMore = instances.length > limit;
  const items = hasMore ? instances.slice(0, limit) : instances;

  // Fan out to resolve assignee display names in one query (not per-row).
  const allAssigneeIds = Array.from(new Set(items.flatMap((i) => i.activeAssigneeIds)));
  const assigneeUsers = allAssigneeIds.length > 0
    ? await prisma.user.findMany({
        where: { id: { in: allAssigneeIds } },
        select: { id: true, name: true },
      })
    : [];
  const assigneeNameById = new Map(assigneeUsers.map((u) => [u.id, u.name ?? ""]));

  return {
    data: {
      items: items.map((i) => {
        const nodes = (i.template.nodes as FormProcessNodeDef[]) ?? [];
        const activeRefs = i.activeNodeRefs as string[];
        const activeStageLabels = activeRefs
          .map((ref) => nodes.find((n) => n.ref === ref)?.label)
          .filter((label): label is string => Boolean(label));
        return {
          id: i.id,
          templateId: i.templateId,
          templateName: i.template.name,
          status: i.status,
          activeNodeRefs: activeRefs,
          triggeredById: i.triggeredById,
          triggeredBy: i.triggeredBy.name,
          triggeredAt: i.triggeredAt.toISOString(),
          slaDeadline: i.slaDeadline?.toISOString() ?? null,
          slaBreachedAt: i.slaBreachedAt?.toISOString() ?? null,
          completedAt: i.completedAt?.toISOString() ?? null,
          cancelledAt: i.cancelledAt?.toISOString() ?? null,
          masterName: runName(access, i, i.masterRecord?.sourceEntityName ?? "Untitled"),
          activeStageLabels,
          activeAssignees: i.activeAssigneeIds.map((userId) => ({
            userId,
            name: assigneeNameById.get(userId) ?? "Unknown",
          })),
        };
      }),
      nextCursor: hasMore ? items[items.length - 1]!.id : null,
      total,
    },
  };
}

// ─── Simulate Run ───────────────────────────────────────────

export async function simulateRun(
  prisma: PrismaClient,
  templateId: string,
  steps: SimulationStep[],
): Promise<ServiceResult<SimulationResult>> {
  const template = await prisma.formProcessTemplate.findUnique({ where: { id: templateId } });
  if (!template) return { error: "NOT_FOUND", message: "Template not found" };

  const nodes = template.nodes as FormProcessNodeDef[];
  const edges = template.edges as FormProcessEdgeDef[];

  // Initialize states
  const nodeStates: NodeState[] = nodes.map(n => ({
    ref: n.ref, status: "pending" as NodeStatus, assigneeId: null, currentRevision: 0, submissions: [],
  }));
  const nodeSubmissions = new Map<string, Record<string, unknown>>();
  const transitionLog: TransitionLogEntry[] = [];
  let activeRefs: string[] = [];
  let instanceStatus: InstanceStatus = "ACTIVE";
  const results: SimulationResult["steps"] = [];
  const errors: string[] = [];

  for (const step of steps) {
    const node = nodes.find(n => n.ref === step.nodeRef);
    if (!node) { errors.push(`Step ${step.stepNumber}: node '${step.nodeRef}' not found`); continue; }

    if (step.action === "submit") {
      // On first step, auto-complete trigger node
      if (step.stepNumber === 1 && step.nodeRef === template.triggerFormRef) {
        const s = nodeStates.find(ns => ns.ref === step.nodeRef)!;
        s.status = "completed";
        s.currentRevision = 1;
        nodeSubmissions.set(step.nodeRef, step.values ?? {});

        const activated: string[] = [];
        walkForward(step.nodeRef, nodes, edges, nodeStates, step.values ?? {}, nodeSubmissions, transitionLog, activated, "sim");
        activeRefs = activated;

        results.push({
          stepNumber: step.stepNumber, nodeRef: step.nodeRef, action: "submit",
          activatedNodes: activated, skippedNodes: collectByStatus(nodeStates, "skipped"),
          staleNodes: [], completedNodes: collectByStatus(nodeStates, "completed"), instanceStatus,
        });
        continue;
      }

      // Regular step submission
      if (!activeRefs.includes(step.nodeRef)) {
        errors.push(`Step ${step.stepNumber}: node '${step.nodeRef}' is not active (active: ${activeRefs.join(", ")})`);
        continue;
      }

      const s = nodeStates.find(ns => ns.ref === step.nodeRef)!;
      s.status = "completed";
      s.currentRevision += 1;
      nodeSubmissions.set(step.nodeRef, step.values ?? {});
      activeRefs = activeRefs.filter(r => r !== step.nodeRef);

      const activated: string[] = [];
      walkForward(step.nodeRef, nodes, edges, nodeStates, step.values ?? {}, nodeSubmissions, transitionLog, activated, "sim");
      activeRefs.push(...activated);

      if (isProcessFinished(nodes, edges, nodeStates)) instanceStatus = "COMPLETED";

      results.push({
        stepNumber: step.stepNumber, nodeRef: step.nodeRef, action: "submit",
        activatedNodes: activated, skippedNodes: collectByStatus(nodeStates, "skipped"),
        staleNodes: collectByStatus(nodeStates, "stale"),
        completedNodes: collectByStatus(nodeStates, "completed"), instanceStatus,
      });
    } else if (step.action === "reject") {
      // Find back-edge
      const backEdge = edges.find(e => e.fromRef === step.nodeRef && e.kind === "back");
      if (!backEdge) { errors.push(`Step ${step.stepNumber}: no back-edge from '${step.nodeRef}'`); continue; }

      const targetState = nodeStates.find(ns => ns.ref === backEdge.toRef)!;
      targetState.status = "active";
      const fromState = nodeStates.find(ns => ns.ref === step.nodeRef)!;
      fromState.status = "pending";
      activeRefs = activeRefs.filter(r => r !== step.nodeRef);
      activeRefs.push(backEdge.toRef);

      const staleNodes: string[] = [];
      if (backEdge.invalidatesDownstream) {
        for (const ref of backEdge.invalidatesDownstream) {
          const ds = nodeStates.find(ns => ns.ref === ref);
          if (ds) { ds.status = "stale"; staleNodes.push(ref); }
        }
      }

      transitionLog.push({
        fromRef: step.nodeRef, toRef: backEdge.toRef, kind: "back",
        trigger: "on_reject", firedAt: new Date().toISOString(), byUserId: "sim",
      });

      results.push({
        stepNumber: step.stepNumber, nodeRef: step.nodeRef, action: "reject",
        activatedNodes: [backEdge.toRef], skippedNodes: collectByStatus(nodeStates, "skipped"),
        staleNodes, completedNodes: collectByStatus(nodeStates, "completed"), instanceStatus,
      });
    }
  }

  return {
    data: {
      steps: results,
      finalStatus: instanceStatus,
      valid: errors.length === 0,
      errors,
    },
  };
}

// ─── Internal: Walk Forward ─────────────────────────────────

/**
 * Returned per-edge trace from walkForward so callers can detect the
 * "no edge matched" situation and emit a BLOCKED_NO_TRANSITION diagnostic.
 */
type EdgeEvaluation = {
  toRef: string;
  edgeKind: "forward" | "skip";
  passed: boolean;
  conditions: { field: string; operator: string; expected: unknown; actual: unknown; matched: boolean }[];
};

/**
 * After a batch of nodes activate, check whether any of them have a
 * pre-spawned project/checklist that's already in a terminal state (which can
 * happen when the trigger pre-spawned everything and the user worked on a
 * downstream stage before its upstream activated). If so, mark the node
 * completed and walkForward again so the engine doesn't sit stuck on a stage
 * whose work is already done. Returns the additional refs that ended up
 * activated as a result of the cascade.
 */
async function advanceCompletedPreSpawnedNodes(
  prisma: PrismaClient,
  workspaceId: string,
  responsibleUserId: string,
  nodes: FormProcessNodeDef[],
  edges: FormProcessEdgeDef[],
  nodeStates: NodeState[],
  completedNodes: CompletedNodeEntry[],
  transitionLog: TransitionLogEntry[],
  activated: string[],
  userId: string,
): Promise<string[]> {
  const allExtra: string[] = [];
  // Iterate to a fixed point — a cascade can keep activating downstream nodes
  // that were also pre-completed.
  let frontier = [...activated];
  while (frontier.length > 0) {
    const nextFrontier: string[] = [];
    for (const ref of frontier) {
      const node = nodes.find((n) => n.ref === ref);
      const state = nodeStates.find((s) => s.ref === ref);
      if (!node || !state || state.status !== "active") continue;

      let alreadyComplete = false;
      let submissionId = "";
      if (node.nodeType === "project_step" && state.spawnedProjectId) {
        const p = await prisma.project.findUnique({
          where: { id: state.spawnedProjectId },
          select: { processCompletedAt: true },
        });
        if (p?.processCompletedAt) {
          alreadyComplete = true;
          submissionId = `project:${state.spawnedProjectId}`;
        }
      } else if (node.nodeType === "checklist" && state.spawnedChecklistRunId) {
        const r = await prisma.processChecklistRun.findUnique({
          where: { id: state.spawnedChecklistRunId },
          select: { status: true },
        });
        if (r?.status === "COMPLETED") {
          alreadyComplete = true;
          submissionId = `checklist:${state.spawnedChecklistRunId}`;
        }
      }
      if (!alreadyComplete) continue;

      const revisionNumber = (state.currentRevision ?? 0) + 1;
      state.status = "completed";
      state.currentRevision = revisionNumber;
      state.submissions.push({
        submissionId,
        revisionNumber,
        submitterId: state.assigneeId ?? userId,
        completedAt: new Date().toISOString(),
      });
      completedNodes.push({
        nodeRef: ref,
        submissionId,
        submitterId: state.assigneeId ?? userId,
        completedAt: new Date().toISOString(),
        revisionNumber,
      });
      walkForward(ref, nodes, edges, nodeStates, {}, new Map(), transitionLog, nextFrontier, userId);
    }
    // Resolve owners for any cascaded form nodes (project/checklist nodes
    // were pre-resolved at trigger; double-checking is cheap).
    // Build submitters from the completedNodes we've accumulated so a
    // "submitter" resolver on a downstream node sees recent activity.
    const cascadeSubmitters = buildSubmittersMap(completedNodes);
    for (const ref of nextFrontier) {
      const node = nodes.find((n) => n.ref === ref);
      const state = nodeStates.find((s) => s.ref === ref);
      if (!node || !state) continue;
      if (state.assigneeId) continue;
      try {
        const r = await resolveOwner(prisma, node, new Map(), workspaceId, responsibleUserId, cascadeSubmitters);
        if (r.resolved) {
          state.assigneeId = r.userId;
          state.assigneeFallback = r.fallback;
          if (r.fallback) state.assigneeRoleKey = r.roleKey;
        } else {
          state.status = "blocked";
          state.blockedReason = r.reason;
        }
      } catch { /* ignore */ }
    }
    allExtra.push(...nextFrontier);
    frontier = nextFrontier;
  }
  return allExtra;
}

/**
 * For every newly activated checklist node, spawn a ProcessChecklistRun and
 * stamp the run id on the node state. Mirror of `spawnProjectStepsForActivatedNodes`.
 */
async function spawnChecklistsForActivatedNodes(
  prisma: PrismaClient,
  ctx: { instanceId: string; userId: string },
  nodes: FormProcessNodeDef[],
  nodeStates: NodeState[],
  activated: string[],
): Promise<{ spawned: { ref: string; runId: string }[]; errors: { ref: string; error: string }[] }> {
  const spawned: { ref: string; runId: string }[] = [];
  const errors: { ref: string; error: string }[] = [];
  for (const ref of activated) {
    const node = nodes.find((n) => n.ref === ref);
    if (!node || node.nodeType !== "checklist") continue;
    if (!node.processChecklistId) {
      errors.push({ ref, error: "Missing processChecklistId" });
      continue;
    }
    const state = nodeStates.find((s) => s.ref === ref);
    if (!state) continue;
    if (state.spawnedChecklistRunId) continue;
    try {
      const { startRun } = await import("../process-checklist.service.js");
      const result = await startRun(prisma, {
        templateId: node.processChecklistId,
        startedById: ctx.userId,
        sourceFormProcessInstanceId: ctx.instanceId,
        sourceNodeRef: ref,
      });
      if ("error" in result) {
        errors.push({ ref, error: result.message });
        state.status = "blocked";
        state.blockedReason = result.message;
        continue;
      }
      state.spawnedChecklistRunId = result.data.runId;
      spawned.push({ ref, runId: result.data.runId });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unknown error";
      errors.push({ ref, error: msg });
      state.status = "blocked";
      state.blockedReason = msg;
    }
  }
  return { spawned, errors };
}

/**
 * For every newly activated project_step node, clone the linked process
 * project, write the new project's id to the node state, and stamp the
 * spawned project with the source instance + node ref so the completion
 * hook can find it. Errors per-node are non-fatal — they BLOCK the node
 * (assigneeFallback="spawn_failed") instead of poisoning the whole instance.
 *
 * Returns the list of node refs that were successfully spawned, for telemetry.
 */
async function spawnProjectStepsForActivatedNodes(
  prisma: PrismaClient,
  ctx: {
    instanceId: string;
    workspaceId: string;
    userId: string;
    masterValues: Record<string, unknown>;
  },
  nodes: FormProcessNodeDef[],
  nodeStates: NodeState[],
  activated: string[],
): Promise<{ spawned: { ref: string; projectId: string }[]; errors: { ref: string; error: string }[] }> {
  const spawned: { ref: string; projectId: string }[] = [];
  const errors: { ref: string; error: string }[] = [];
  for (const ref of activated) {
    const node = nodes.find((n) => n.ref === ref);
    if (!node || node.nodeType !== "project_step") continue;
    if (!node.processTemplateId) {
      errors.push({ ref, error: "Missing processTemplateId" });
      continue;
    }
    const state = nodeStates.find((s) => s.ref === ref);
    if (!state) continue;
    if (state.spawnedProjectId) continue; // already spawned (idempotent re-walk)
    try {
      const results = await executeOnCompleteActions(prisma, {
        actions: [{ type: "clone_project_process", config: { process_template_id: node.processTemplateId } }],
        instanceId: ctx.instanceId,
        workspaceId: ctx.workspaceId,
        userId: ctx.userId,
        masterValues: ctx.masterValues,
      });
      const cloneResult = results[0];
      if (!cloneResult || cloneResult.status !== "ok" || !cloneResult.data) {
        errors.push({ ref, error: cloneResult?.error ?? "clone failed" });
        state.status = "blocked";
        state.blockedReason = cloneResult?.error ?? "Failed to spawn project";
        continue;
      }
      const projectId = cloneResult.data["spawnedProjectId"] as string | undefined;
      if (!projectId) {
        errors.push({ ref, error: "Clone returned no project id" });
        continue;
      }
      state.spawnedProjectId = projectId;
      spawned.push({ ref, projectId });
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Unknown error";
      errors.push({ ref, error: msg });
      state.status = "blocked";
      state.blockedReason = msg;
    }
  }
  return { spawned, errors };
}

function walkForward(
  fromRef: string,
  nodes: FormProcessNodeDef[],
  edges: FormProcessEdgeDef[],
  nodeStates: NodeState[],
  currentValues: Record<string, unknown>,
  nodeSubmissions: Map<string, Record<string, unknown>>,
  transitionLog: TransitionLogEntry[],
  activated: string[],
  userId: string,
  comment?: string,
): EdgeEvaluation[] {
  const outgoing = edges.filter(e => e.fromRef === fromRef && (e.kind === "forward" || e.kind === "skip"));
  const evaluations: EdgeEvaluation[] = [];

  for (const edge of outgoing) {
    const trace = evaluateEdgeConditionTrace(edge.condition as any, currentValues, nodeSubmissions);
    const conditionPasses = trace.passed;
    evaluations.push({
      toRef: edge.toRef,
      edgeKind: edge.kind as "forward" | "skip",
      passed: conditionPasses,
      conditions: trace.conditions,
    });

    const targetState = nodeStates.find(s => s.ref === edge.toRef)!;
    if (!targetState) continue;

    if (edge.kind === "skip" && conditionPasses) {
      // Skip this node
      targetState.status = "skipped";
      transitionLog.push({
        fromRef, toRef: edge.toRef, kind: "skip", trigger: edge.trigger,
        firedAt: new Date().toISOString(), byUserId: userId,
        ...(comment ? { comment } : {}),
      });
      // Recursively walk forward from skipped node (so downstream joins count it)
      walkForward(edge.toRef, nodes, edges, nodeStates, currentValues, nodeSubmissions, transitionLog, activated, userId, comment);
      continue;
    }

    if (edge.kind === "forward" && conditionPasses) {
      // Check join behaviour
      const targetNode = nodes.find(n => n.ref === edge.toRef)!;
      const joinBehaviour = targetNode.joinBehaviour ?? "wait_all";
      const incomingEdges = edges.filter(e2 => e2.toRef === edge.toRef && (e2.kind === "forward" || e2.kind === "skip"));

      let shouldActivate = false;
      if (joinBehaviour === "wait_all") {
        // All incoming sources must be completed or skipped
        shouldActivate = incomingEdges.every(ie => {
          const src = nodeStates.find(s => s.ref === ie.fromRef);
          return src && (src.status === "completed" || src.status === "skipped");
        });
      } else if (joinBehaviour === "wait_any") {
        shouldActivate = true; // First incoming fires
      } else if (joinBehaviour === "fire_on_first") {
        shouldActivate = true;
      }

      if (shouldActivate && (targetState.status === "pending" || targetState.status === "stale")) {
        targetState.status = "active";
        // Stamp the moment this node became active so the SLA worker can compute
        // per-node elapsed time independently of when the instance was triggered.
        // Reset notification dedupe so a re-activated node (after a back-edge)
        // gets a fresh SLA window.
        targetState.activatedAt = new Date().toISOString();
        targetState.slaNotificationsSent = [];
        activated.push(edge.toRef);
        transitionLog.push({
          fromRef, toRef: edge.toRef, kind: "forward", trigger: edge.trigger,
          firedAt: new Date().toISOString(), byUserId: userId,
          ...(comment ? { comment } : {}),
        });
      }
    }
  }

  return evaluations;
}

// ─── Internal: what happens when a process is finished ─────

/**
 * Runs the `on_complete` actions of the ends that were reached (§5b), once per instance: an entry in
 * the transition log says that they ran and what came of them (the "Launched execution" chip reads it).
 * An action that fails is written there too and does not undo the completion.
 */
async function fireOnCompleteActions(
  prisma: PrismaClient,
  args: {
    instanceId: string; masterRecordId: string; workspaceId: string; userId: string;
    nodes: FormProcessNodeDef[]; nodeStates: NodeState[]; transitionLog: TransitionLogEntry[];
  },
): Promise<void> {
  const { instanceId, transitionLog } = args;
  const fired = "on_complete_actions_fired" as unknown as TransitionLogEntry["trigger"];
  const ends = args.nodes.filter(
    (n) => n.isTerminal && n.onCompleteActions?.length && args.nodeStates.some((s) => s.ref === n.ref && s.status === "completed"),
  );
  if (ends.length === 0 || transitionLog.some((t) => t.trigger === fired)) return;

  const masterRecord = await prisma.baseRecord.findUnique({ where: { id: args.masterRecordId }, select: { values: true } });
  const results = await executeOnCompleteActions(prisma, {
    actions: ends.flatMap((n) => n.onCompleteActions ?? []),
    instanceId,
    workspaceId: args.workspaceId,
    userId: args.userId,
    masterValues: (masterRecord?.values as Record<string, unknown> | null) ?? {},
  });
  transitionLog.push({
    fromRef: ends[0]!.ref, toRef: "", kind: "no_match", trigger: fired,
    firedAt: new Date().toISOString(), byUserId: args.userId, comment: JSON.stringify(results),
  });
  await prisma.formProcessInstance.update({
    where: { id: instanceId },
    data: { transitionLog: transitionLog as unknown as Prisma.InputJsonValue },
  });
  await refreshIndexColumnsSafe(prisma, { instanceId });
}

// ─── Internal: Resolve Owner ────────────────────────────────

type OwnerResult =
  | { resolved: true; userId: string; fallback: false }
  | { resolved: true; userId: string; fallback: true; roleKey: string }
  | { resolved: false; reason: string };

export async function resolveOwner(
  prisma: PrismaClient,
  node: FormProcessNodeDef,
  nodeSubmissions: Map<string, Record<string, unknown>>,
  workspaceId: string,
  responsibleUserId?: string,
  nodeSubmitters?: Map<string, string>,
): Promise<OwnerResult> {
  const or = node.ownerResolver;

  if (or.type === "user") {
    const user = await prisma.user.findUnique({ where: { id: or.userId }, select: { id: true } });
    if (!user) return { resolved: false, reason: `User '${or.userId}' not found` };
    return { resolved: true, userId: or.userId, fallback: false };
  }

  if (or.type === "role") {
    const role = await prisma.workspaceRole.findFirst({
      where: { workspaceId, name: or.roleKey },
      select: { id: true },
    });
    if (!role) {
      return { resolved: false, reason: `Role '${or.roleKey}' does not exist in workspace` };
    }
    // Query many-to-many join table first (supports users in multiple roles)
    const roleMember = await prisma.workspaceRoleMember.findFirst({
      where: { roleId: role.id },
      select: { userId: true },
    });
    if (roleMember) return { resolved: true, userId: roleMember.userId, fallback: false };
    // Fallback: check legacy single-role assignment on WorkspaceMember
    const legacyMember = await prisma.workspaceMember.findFirst({
      where: { workspaceId, roleId: role.id, isActive: true },
      select: { userId: true },
    });
    if (legacyMember) return { resolved: true, userId: legacyMember.userId, fallback: false };

    // Role exists but no members — fall back to template's responsible user
    if (responsibleUserId) {
      return { resolved: true, userId: responsibleUserId, fallback: true, roleKey: or.roleKey };
    }
    return { resolved: false, reason: `Role '${or.roleKey}' has no active members and no fallback responsible user` };
  }

  if (or.type === "field") {
    const vals = nodeSubmissions.get(or.nodeRef);
    const userId = vals ? (vals[or.fieldKey] as string) : undefined;
    if (!userId) return { resolved: false, reason: `Field '${or.nodeRef}.${or.fieldKey}' resolved to null` };
    return { resolved: true, userId, fallback: false };
  }

  if (or.type === "submitter") {
    const submitterId = nodeSubmitters?.get(or.nodeRef);
    if (!submitterId) {
      return { resolved: false, reason: `No submission found for node '${or.nodeRef}' yet` };
    }
    // Defence-in-depth: confirm the user still exists. The submitter id was
    // captured at submission time, but the user could have been deleted since.
    const user = await prisma.user.findUnique({ where: { id: submitterId }, select: { id: true } });
    if (!user) return { resolved: false, reason: `Submitter user '${submitterId}' no longer exists` };
    return { resolved: true, userId: submitterId, fallback: false };
  }

  return { resolved: false, reason: `Unknown resolver type` };
}

/**
 * Build a nodeRef → submitter user id map from completed-node entries. Mirror of
 * `buildSubmissionsMap` but for the "who submitted this stage" lookup needed by
 * OwnerResolver type="submitter".
 *
 * Each completed-node entry already carries `submitterId` — for trigger nodes
 * it's the user who triggered the instance; for form-fill stages it's the user
 * who submitted the form. Later submissions on the same node override earlier
 * ones (revisionNumber-driven), so we keep the highest-revision entry per ref.
 *
 * When the caller has just-submitted values that haven't been pushed into
 * `completedNodes` yet (the typical submit-step case), pass them via
 * `currentRef` / `currentSubmitterId` to override the map for that ref.
 */
function buildSubmittersMap(
  completedNodes: CompletedNodeEntry[],
  currentRef?: string,
  currentSubmitterId?: string,
): Map<string, string> {
  const map = new Map<string, string>();
  // Sort ascending so later entries (higher revision) win on overwrite.
  const sorted = [...completedNodes].sort((a, b) => a.revisionNumber - b.revisionNumber);
  for (const c of sorted) {
    if (c.submitterId) map.set(c.nodeRef, c.submitterId);
  }
  if (currentRef && currentSubmitterId) map.set(currentRef, currentSubmitterId);
  return map;
}

// ─── Helpers ────────────────────────────────────────────────

function buildSubmissionsMap(
  completedNodes: CompletedNodeEntry[],
  nodes: FormProcessNodeDef[],
  currentValues: Record<string, unknown>,
  currentRef: string,
): Map<string, Record<string, unknown>> {
  // In a real implementation, we'd fetch submission values from FormSubmission table.
  // For the engine, we work with the values passed in context.
  const map = new Map<string, Record<string, unknown>>();
  map.set(currentRef, currentValues);
  return map;
}

function collectByStatus(nodeStates: NodeState[], status: NodeStatus): string[] {
  return nodeStates.filter(s => s.status === status).map(s => s.ref);
}

// ─── Feature 054: Stage Action Buttons ──────────────────────

import type { FormProcessActionType as ActionType, StageActionDef } from "@axon/shared-types";

/**
 * Returns the configured action buttons for an instance. Prefers the
 * instance-level `actionsSnapshot` (frozen at trigger time) and falls back to
 * the live template's `actions` for pre-feature instances. Empty array if
 * neither is set.
 */
export function resolveActions(
  instance: { actionsSnapshot?: unknown },
  template: { actions?: unknown },
): StageActionDef[] {
  const fromInstance = instance.actionsSnapshot;
  if (Array.isArray(fromInstance)) return fromInstance as StageActionDef[];
  const fromTemplate = template.actions;
  if (Array.isArray(fromTemplate)) return fromTemplate as StageActionDef[];
  return [];
}

/**
 * applyAction — dispatcher for the five stage-button actions plus resume.
 *
 * Routes to existing engine primitives (`submitStep`, `rejectStep`,
 * `cancelInstance`) for request/review/cancel; calls new helpers for
 * complete/reject. Returns the engine's result envelope.
 *
 * Implementation note: the per-action handlers for complete + reject + the
 * isNew-flag flip on activation are filled in across phases 3/4/5/7. This
 * skeleton is the routing scaffold.
 */
export async function applyAction(
  prisma: PrismaClient,
  instanceId: string,
  nodeRef: string | undefined,
  actionType: ActionType,
  callerUserId: string,
  payload: {
    submissionId?: string;
    values?: Record<string, unknown>;
    reason?: string;
    comment?: string;
  } = {},
): Promise<DetailedResult<{
  instanceId: string;
  status: string;
  activeNodeRefs: string[];
  fired: { actionType: ActionType; firedAt: string; byUserId: string };
}>> {
  const instance = await prisma.formProcessInstance.findUnique({ where: { id: instanceId } });
  if (!instance) return { error: "NOT_FOUND", message: "Instance not found" };
  if (await isStrangerToInstance(prisma, instance, callerUserId)) {
    return { error: "NOT_FOUND", message: "Instance not found" };
  }

  // Resolve target node: explicit nodeRef OR the single active node.
  const activeRefs = (Array.isArray(instance.activeNodeRefs) ? instance.activeNodeRefs : []) as string[];
  let resolvedNodeRef = nodeRef;
  if (!resolvedNodeRef) {
    if (activeRefs.length !== 1) {
      return {
        error: "BAD_REQUEST",
        message: activeRefs.length === 0
          ? "Instance has no active nodes."
          : `Instance has ${activeRefs.length} active nodes; specify nodeRef in the body.`,
      };
    }
    resolvedNodeRef = activeRefs[0]!;
  }

  // An action is fired from an ACTIVE step. Without this, cancel, complete and
  // reject — which end the whole instance — could be fired "through" a step
  // that is finished, unassigned or not in the process at all, and the scope
  // check below would judge that step's owner instead of the active one's.
  if (!activeRefs.includes(resolvedNodeRef)) {
    return { error: "BAD_REQUEST", message: "That step is not active." };
  }

  // §2a: member with act_on_process_stages OR the step's assigned participant.
  // Spec 078 T225 — the right is checked before the instance's status is
  // disclosed: `Instance is ${status}` used to answer an external participant
  // assigned to a DIFFERENT step before requireStageActor refused them.
  const stageAuthz = await requireStageActor(prisma, instanceId, [resolvedNodeRef], callerUserId);
  if (stageAuthz) return stageAuthz;

  if (instance.status !== "ACTIVE") {
    return { error: "BAD_REQUEST", message: `Instance is ${instance.status}; actions require ACTIVE.` };
  }

  const firedAt = new Date().toISOString();

  // Per-action validation that doesn't depend on the engine primitive
  if ((actionType === "cancel" || actionType === "reject") && !payload.reason?.trim()) {
    return { error: "BAD_REQUEST", message: `Action '${actionType}' requires a non-empty reason.` };
  }

  // Feature 054: if the caller didn't supply values, fall back to the node's
  // saved working values (the multi-stage Process editor's "Save" persists
  // working values on each node state).
  // Pre-filled values the owner accepted count too: the screen shows them as filled in.
  const states = (Array.isArray(instance.nodeStates) ? instance.nodeStates : []) as Array<NodeState & {
    workingValues?: Record<string, unknown>;
    prefills?: { accepted?: boolean; values?: Record<string, unknown> };
  }>;
  const targetNodeState = states.find((s) => s.ref === resolvedNodeRef);
  const effectiveValues =
    payload.values && Object.keys(payload.values).length > 0
      ? payload.values
      : {
          ...(targetNodeState?.prefills?.accepted ? targetNodeState.prefills.values : {}),
          ...targetNodeState?.workingValues,
        };

  switch (actionType) {
    case "request": {
      const r = await submitStep(
        prisma, instanceId, resolvedNodeRef, callerUserId,
        payload.submissionId ?? `action-${firedAt}`,
        effectiveValues,
        payload.comment,
        { checkFields: true },
      );
      if ("error" in r) return r;
      // Set isNew on activated nodes + log entry — implemented in T017.
      await markActivatedAsNewAndLogAction(prisma, instanceId, resolvedNodeRef, "request", callerUserId, firedAt, payload);
      const after = await prisma.formProcessInstance.findUnique({ where: { id: instanceId }, select: { status: true, activeNodeRefs: true } });
      return {
        data: {
          instanceId,
          status: after?.status ?? "ACTIVE",
          activeNodeRefs: (after?.activeNodeRefs as string[]) ?? [],
          fired: { actionType, firedAt, byUserId: callerUserId },
        },
      };
    }
    case "review": {
      // Find the back-edge target from the instance's frozen edges snapshot.
      const template = await prisma.formProcessTemplate.findUnique({ where: { id: instance.templateId } });
      if (!template) return { error: "NOT_FOUND", message: "Template not found" };
      const reviewInstSnap = instance as unknown as { edgesSnapshot?: unknown };
      const edges = (Array.isArray(reviewInstSnap.edgesSnapshot) ? reviewInstSnap.edgesSnapshot : template.edges) as Array<{ fromRef: string; toRef: string; kind: string }>;
      const backEdge = edges.find((e) => e.fromRef === resolvedNodeRef && e.kind === "back");
      if (!backEdge) {
        return { error: "BAD_REQUEST", message: `No back-edge defined from '${resolvedNodeRef}'.` };
      }
      const previousAssigneeId = await getCurrentAssigneeForNode(prisma, instanceId, resolvedNodeRef);
      const r = await rejectStep(prisma, instanceId, resolvedNodeRef, backEdge.toRef, callerUserId, payload.comment);
      if ("error" in r) return r;
      await markActivatedAsNewAndLogAction(
        prisma, instanceId, resolvedNodeRef, "review", callerUserId, firedAt,
        { ...payload, previousAssigneeId, toRef: backEdge.toRef },
      );
      const after = await prisma.formProcessInstance.findUnique({ where: { id: instanceId }, select: { status: true, activeNodeRefs: true } });
      return {
        data: {
          instanceId,
          status: after?.status ?? "ACTIVE",
          activeNodeRefs: (after?.activeNodeRefs as string[]) ?? [],
          fired: { actionType, firedAt, byUserId: callerUserId },
        },
      };
    }
    case "cancel": {
      const r = await cancelInstance(prisma, instanceId);
      if ("error" in r) return r;
      await appendActionLogEntry(prisma, instanceId, {
        kind: "action", actionType: "cancel", fromRef: resolvedNodeRef, byUserId: callerUserId, firedAt, reason: payload.reason!.trim(),
      });
      return {
        data: {
          instanceId, status: "CANCELLED", activeNodeRefs: [],
          fired: { actionType, firedAt, byUserId: callerUserId },
        },
      };
    }
    case "complete": {
      const frozen = instance.nodesSnapshot as FormProcessNodeDef[] | null;
      const nodes = frozen?.length
        ? frozen
        : ((await prisma.formProcessTemplate.findUnique({ where: { id: instance.templateId }, select: { nodes: true } }))
            ?.nodes as FormProcessNodeDef[] | undefined);
      const refused = await refuseIncompleteStage(prisma, nodes?.find((n) => n.ref === resolvedNodeRef), effectiveValues);
      return refused ?? completeInstance(prisma, instanceId, resolvedNodeRef, callerUserId, firedAt);
    }
    case "reject":
      return rejectAction(prisma, instanceId, resolvedNodeRef, callerUserId, payload.reason!.trim(), firedAt);
    default:
      return { error: "BAD_REQUEST", message: `Unknown action: ${actionType}` };
  }
}

// ─── Helpers used by applyAction ────────────────────────────

async function getCurrentAssigneeForNode(prisma: PrismaClient, instanceId: string, nodeRef: string): Promise<string | undefined> {
  const inst = await prisma.formProcessInstance.findUnique({ where: { id: instanceId }, select: { nodeStates: true } });
  if (!inst) return undefined;
  const ns = (inst.nodeStates as NodeState[] | null) ?? [];
  return ns.find((n) => n.ref === nodeRef)?.assigneeId ?? undefined;
}

async function appendActionLogEntry(
  prisma: PrismaClient,
  instanceId: string,
  entry: Record<string, unknown>,
): Promise<void> {
  const inst = await prisma.formProcessInstance.findUnique({ where: { id: instanceId }, select: { transitionLog: true } });
  if (!inst) return;
  const log = Array.isArray(inst.transitionLog) ? (inst.transitionLog as unknown[]) : [];
  log.push(entry);
  await prisma.formProcessInstance.update({
    where: { id: instanceId },
    data: { transitionLog: log as unknown as Prisma.InputJsonValue },
  });
}

/**
 * After a request/review/resume activated nodes, set `isNew=true` on each
 * activated node so the receiving owner sees a fresh-work badge. Also writes
 * the action's transition log entry.
 */
async function markActivatedAsNewAndLogAction(
  prisma: PrismaClient,
  instanceId: string,
  fromRef: string,
  actionType: ActionType,
  callerUserId: string,
  firedAt: string,
  payload: { reason?: string; comment?: string; previousAssigneeId?: string; toRef?: string },
): Promise<void> {
  const inst = await prisma.formProcessInstance.findUnique({
    where: { id: instanceId },
    select: { nodeStates: true, activeNodeRefs: true, transitionLog: true },
  });
  if (!inst) return;
  const states = ((inst.nodeStates as unknown as (NodeState & { isNew?: boolean })[]) ?? []);
  const activeRefs = (inst.activeNodeRefs as string[]) ?? [];
  for (const s of states) {
    if (activeRefs.includes(s.ref) && s.ref !== fromRef) {
      s.isNew = true;
    }
  }
  const log = Array.isArray(inst.transitionLog) ? (inst.transitionLog as unknown[]) : [];
  const entry: Record<string, unknown> = {
    kind: "action",
    actionType,
    fromRef,
    byUserId: callerUserId,
    firedAt,
  };
  if (payload.toRef) entry.toRef = payload.toRef;
  if (payload.reason) entry.reason = payload.reason;
  if (payload.comment) entry.comment = payload.comment;
  if (payload.previousAssigneeId) entry.previousAssigneeId = payload.previousAssigneeId;
  log.push(entry);
  await prisma.formProcessInstance.update({
    where: { id: instanceId },
    data: {
      nodeStates: states as unknown as Prisma.InputJsonValue,
      transitionLog: log as unknown as Prisma.InputJsonValue,
    },
  });
}

/**
 * completeInstance — Complete action handler (Phase 4).
 *
 * Sets status=COMPLETED, stamps completedAt, marks all active nodes as
 * completed, freezes the review document via the existing hook, and writes
 * an action/complete log entry.
 */
export async function completeInstance(
  prisma: PrismaClient,
  instanceId: string,
  nodeRef: string,
  callerUserId: string,
  firedAt: string,
): Promise<ServiceResult<{
  instanceId: string;
  status: string;
  activeNodeRefs: string[];
  fired: { actionType: ActionType; firedAt: string; byUserId: string };
}>> {
  const inst = await prisma.formProcessInstance.findUnique({ where: { id: instanceId } });
  if (!inst) return { error: "NOT_FOUND", message: "Instance not found" };
  if (inst.status !== "ACTIVE") return { error: "BAD_REQUEST", message: `Instance is ${inst.status}` };

  const nodeStates = ((inst.nodeStates as NodeState[]) ?? []);
  const activeRefs = (inst.activeNodeRefs as string[]) ?? [];
  for (const s of nodeStates) {
    if (activeRefs.includes(s.ref)) s.status = "completed";
  }
  const transitionLog = Array.isArray(inst.transitionLog) ? (inst.transitionLog as unknown[]) : [];
  transitionLog.push({
    kind: "action",
    actionType: "complete" as ActionType,
    fromRef: nodeRef,
    byUserId: callerUserId,
    firedAt,
  });

  // Guarded write: only the call that moves the row from ACTIVE to COMPLETED wins. A concurrent
  // complete that read ACTIVE too gets count 0, reports "not active", and publishes nothing.
  const { count } = await prisma.formProcessInstance.updateMany({
    where: { id: instanceId, status: "ACTIVE" },
    data: {
      status: "COMPLETED",
      completedAt: new Date(firedAt),
      activeNodeRefs: [] as unknown as Prisma.InputJsonValue,
      nodeStates: nodeStates as unknown as Prisma.InputJsonValue,
      transitionLog: transitionLog as unknown as Prisma.InputJsonValue,
    },
  });
  if (count === 0) return { error: "BAD_REQUEST", message: "Instance is not ACTIVE" };

  // The template's name rides on the event. It is read inside the fire-and-forget chain, so a failed
  // read is reported there and cannot fail the completion that has already committed above.
  fireAndForget((async () => {
    const completed = await prisma.formProcessTemplate.findUnique({ where: { id: inst.templateId }, select: { name: true } });
    return publishWorkflowEvents(prisma, [instanceCompletedEvent({
      instanceId, templateId: inst.templateId, templateName: completed?.name ?? "", masterRecordId: inst.masterRecordId,
      workspaceId: inst.workspaceId, actorId: callerUserId,
    })]);
  })(), "form-process:publish-workflow-events");

  // Freeze the review document so the post-completion snapshot is preserved.
  await reviewDocHookSafe(prisma, instanceId, "freeze", { triggerKind: "terminal" });

  return {
    data: {
      instanceId,
      status: "COMPLETED",
      activeNodeRefs: [],
      fired: { actionType: "complete", firedAt, byUserId: callerUserId },
    },
  };
}

/**
 * rejectAction — Reject action handler (Phase 7).
 *
 * Sets status=REJECTED, reassigns the active node's owner to triggeredById,
 * appends action/reject log entry. Does NOT freeze the review document
 * (rejected is recoverable).
 */
export async function rejectAction(
  prisma: PrismaClient,
  instanceId: string,
  nodeRef: string,
  callerUserId: string,
  reason: string,
  firedAt: string,
): Promise<ServiceResult<{
  instanceId: string;
  status: string;
  activeNodeRefs: string[];
  fired: { actionType: ActionType; firedAt: string; byUserId: string };
}>> {
  const inst = await prisma.formProcessInstance.findUnique({ where: { id: instanceId } });
  if (!inst) return { error: "NOT_FOUND", message: "Instance not found" };
  if (inst.status !== "ACTIVE") return { error: "BAD_REQUEST", message: `Instance is ${inst.status}` };

  const nodeStates = ((inst.nodeStates as NodeState[]) ?? []);
  const activeRefs = (inst.activeNodeRefs as string[]) ?? [];
  for (const s of nodeStates) {
    if (activeRefs.includes(s.ref)) {
      s.assigneeId = inst.triggeredById;
      s.assigneeFallback = false;
      s.assigneeRoleKey = undefined;
    }
  }
  const transitionLog = Array.isArray(inst.transitionLog) ? (inst.transitionLog as unknown[]) : [];
  transitionLog.push({
    kind: "action",
    actionType: "reject" as ActionType,
    fromRef: nodeRef,
    byUserId: callerUserId,
    firedAt,
    reason,
  });

  await prisma.formProcessInstance.update({
    where: { id: instanceId },
    data: {
      status: "REJECTED",
      nodeStates: nodeStates as unknown as Prisma.InputJsonValue,
      transitionLog: transitionLog as unknown as Prisma.InputJsonValue,
    },
  });

  return {
    data: {
      instanceId,
      status: "REJECTED",
      activeNodeRefs: activeRefs,
      fired: { actionType: "reject", firedAt, byUserId: callerUserId },
    },
  };
}

/**
 * resumeRejected — Resume a REJECTED instance back to ACTIVE.
 *
 * Authorization: caller MUST equal `instance.triggeredById`. Re-resolves the
 * active node owners via the standard owner-resolver, sets isNew=true so the
 * re-handed-off owner sees the work, appends `resume` log entry.
 */
export async function resumeRejected(
  prisma: PrismaClient,
  instanceId: string,
  callerUserId: string,
): Promise<ServiceResult<{
  instanceId: string;
  status: "ACTIVE";
  activeNodeRefs: string[];
  resumedAt: string;
}>> {
  const inst = await prisma.formProcessInstance.findUnique({ where: { id: instanceId } });
  if (!inst) return { error: "NOT_FOUND", message: "Instance not found" };
  if (inst.triggeredById !== callerUserId) {
    return { error: "FORBIDDEN", message: "Only the process owner (the user who triggered this instance) can resume it." };
  }
  if (inst.status !== "REJECTED") {
    return { error: "BAD_REQUEST", message: `Instance is ${inst.status}; resume only applies to REJECTED.` };
  }

  const template = await prisma.formProcessTemplate.findUnique({ where: { id: inst.templateId } });
  if (!template) return { error: "NOT_FOUND", message: "Template not found" };

  const resumeInstSnap = inst as unknown as { nodesSnapshot?: unknown };
  const nodes = (Array.isArray(resumeInstSnap.nodesSnapshot) && resumeInstSnap.nodesSnapshot.length > 0
    ? resumeInstSnap.nodesSnapshot
    : template.nodes) as FormProcessNodeDef[];

  const nodeStates = ((inst.nodeStates as unknown as (NodeState & { isNew?: boolean })[]) ?? []);
  const activeRefs = (inst.activeNodeRefs as string[]) ?? [];
  const completedNodes = (inst.completedNodes as CompletedNodeEntry[]) ?? [];
  const subs = buildSubmissionsMap(completedNodes, nodes, {}, "");
  const subSubmitters = buildSubmittersMap(completedNodes);

  for (const s of nodeStates) {
    if (!activeRefs.includes(s.ref)) continue;
    const node = nodes.find((n) => n.ref === s.ref);
    if (!node) continue;
    const o = await resolveOwner(prisma, node, subs, template.workspaceId, template.createdById, subSubmitters);
    if (o.resolved) {
      s.assigneeId = o.userId;
      s.assigneeFallback = o.fallback;
      if (o.fallback) s.assigneeRoleKey = o.roleKey;
      else s.assigneeRoleKey = undefined;
    }
    s.isNew = true;
  }
  const resumedAt = new Date().toISOString();
  const transitionLog = Array.isArray(inst.transitionLog) ? (inst.transitionLog as unknown[]) : [];
  transitionLog.push({
    kind: "resume",
    byUserId: callerUserId,
    firedAt: resumedAt,
    fromStatus: "REJECTED",
  });

  await prisma.formProcessInstance.update({
    where: { id: instanceId },
    data: {
      status: "ACTIVE",
      nodeStates: nodeStates as unknown as Prisma.InputJsonValue,
      transitionLog: transitionLog as unknown as Prisma.InputJsonValue,
    },
  });

  await addStageHolders(prisma, inst.workspaceId, nodeStates);

  return {
    data: { instanceId, status: "ACTIVE", activeNodeRefs: activeRefs, resumedAt },
  };
}

/**
 * Clear `isNew` on every node where the viewer is the current assignee: the first
 * look of the person who got the step takes the mark away. Cheap no-op when
 * nothing has the flag.
 */
export async function clearIsNewIfViewerAssignee(
  prisma: PrismaClient,
  instanceId: string,
  viewerUserId: string,
): Promise<void> {
  const inst = await prisma.formProcessInstance.findUnique({
    where: { id: instanceId },
    select: { nodeStates: true },
  });
  if (!inst) return;
  const states = ((inst.nodeStates as unknown as (NodeState & { isNew?: boolean })[]) ?? []);
  let dirty = false;
  for (const s of states) {
    if (s.isNew && s.assigneeId === viewerUserId) {
      s.isNew = false;
      dirty = true;
    }
  }
  if (dirty) {
    await prisma.formProcessInstance.update({
      where: { id: instanceId },
      data: { nodeStates: states as unknown as Prisma.InputJsonValue },
    });
  }
}

/**
 * Feature 054: setWorkingValues — persist editable per-node values from the
 * multi-stage Process view's "Save" button. Each node's `workingValues` JSON
 * sub-property is overwritten with the caller's payload. The values are NOT
 * submissions yet; they're consumed by `applyAction` (request/complete) when
 * the user clicks an action button.
 */
export async function setWorkingValues(
  prisma: PrismaClient,
  instanceId: string,
  userId: string,
  values: Record<string, Record<string, unknown>>,
): Promise<ServiceResult<{ instanceId: string; savedAt: string; nodeCount: number }>> {
  const inst = await prisma.formProcessInstance.findUnique({
    where: { id: instanceId },
    select: { id: true, status: true, nodeStates: true },
  });
  if (!inst) return { error: "NOT_FOUND", message: "Instance not found" };

  // §2a: member with act_on_process_stages OR the assigned participant of the
  // step(s) the payload touches.
  const stageAuthz = await requireStageActor(prisma, instanceId, Object.keys(values), userId);
  if (stageAuthz) return stageAuthz;

  if (inst.status !== "ACTIVE" && inst.status !== "REJECTED") {
    return { error: "BAD_REQUEST", message: `Instance is ${inst.status}; working values can only be saved on ACTIVE/REJECTED instances.` };
  }

  const states = ((inst.nodeStates as unknown as (NodeState & { workingValues?: Record<string, unknown> })[]) ?? []);
  let touched = 0;
  for (const s of states) {
    const next = values[s.ref];
    if (next !== undefined) {
      // Editability is gated on the instance status, not the node status.
      // Completed nodes can still be amended here — the engine treats the
      // change as a draft revision until the process is finalised.
      s.workingValues = next;
      touched += 1;
    }
  }
  await prisma.formProcessInstance.update({
    where: { id: instanceId },
    data: { nodeStates: states as unknown as Prisma.InputJsonValue },
  });
  return {
    data: {
      instanceId,
      savedAt: new Date().toISOString(),
      nodeCount: touched,
    },
  };
}

// ─── Project-step completion hook ───────────────────────────────────────
//
// Called from task.service.refreshProjectCompletion when a project that was
// spawned by a project_step node transitions to processCompletedAt. This is
// the engine's symmetric entry-point to submitStep — drives the same
// activation/owner-resolve/spawn/notify flow but triggered by project
// completion instead of a form submission.
/**
 * `actorId` is the person whose action completed the project, or null when none is known (the
 * completion event carries it as the actor). The caller passes it; until it does, it is null.
 */
export async function onProjectStepCompleted(
  prisma: PrismaClient,
  completedProjectId: string,
  instanceId: string,
  actorId: string | null = null,
): Promise<ServiceResult<{ activatedNodes: string[]; instanceStatus: string }>> {
  const instance = await prisma.formProcessInstance.findUnique({
    where: { id: instanceId },
    include: { template: { include: { workspace: { select: { slug: true } } } } },
  });
  if (!instance) return { error: "NOT_FOUND", message: "Instance not found" };
  if (instance.status !== "ACTIVE" && instance.status !== "BLOCKED_NO_TRANSITION") {
    return { error: "BAD_REQUEST", message: `Instance status ${instance.status} can't accept project completion` };
  }
  const template = instance.template;
  const wsSlug = (template as unknown as { workspace?: { slug?: string } }).workspace?.slug ?? "app";

  const instSnap = instance as unknown as { nodesSnapshot?: unknown; edgesSnapshot?: unknown };
  const nodes = (
    Array.isArray(instSnap.nodesSnapshot) && instSnap.nodesSnapshot.length > 0
      ? instSnap.nodesSnapshot
      : template.nodes
  ) as FormProcessNodeDef[];
  const edges = (
    Array.isArray(instSnap.edgesSnapshot)
      ? instSnap.edgesSnapshot
      : template.edges
  ) as FormProcessEdgeDef[];
  const activeNodeRefs = (instance.activeNodeRefs as unknown as string[]) ?? [];
  const nodeStates = instance.nodeStates as NodeState[];
  const completedNodes = instance.completedNodes as CompletedNodeEntry[];
  const transitionLog = instance.transitionLog as TransitionLogEntry[];
  const statusesBeforeProjectStep = snapshotNodeStatuses(nodeStates);

  // Find the project_step node whose spawnedProjectId matches.
  const state = nodeStates.find((s) => s.spawnedProjectId === completedProjectId && s.status === "active");
  if (!state) {
    return { error: "NOT_FOUND", message: "No active project_step node owns this project" };
  }
  const node = nodes.find((n) => n.ref === state.ref);
  if (!node) return { error: "NOT_FOUND", message: "Node missing from template" };

  // Mark node completed (synthetic submission for traceability).
  const submissionId = `project:${completedProjectId}`;
  const revisionNumber = state.currentRevision + 1;
  state.status = "completed";
  state.currentRevision = revisionNumber;
  state.submissions.push({
    submissionId,
    revisionNumber,
    submitterId: state.assigneeId ?? template.createdById,
    completedAt: new Date().toISOString(),
  });
  completedNodes.push({
    nodeRef: state.ref,
    submissionId,
    submitterId: state.assigneeId ?? template.createdById,
    completedAt: new Date().toISOString(),
    revisionNumber,
  });

  const newActive = activeNodeRefs.filter((r) => r !== state.ref);
  const nodeSubmissions = buildSubmissionsMap(completedNodes, nodes, {}, state.ref);
  const nodeSubmitters = buildSubmittersMap(completedNodes);
  const activated: string[] = [];

  walkForward(
    state.ref, nodes, edges, nodeStates,
    {}, nodeSubmissions, transitionLog, activated,
    state.assigneeId ?? template.createdById,
  );

  // Resolve owners for newly activated nodes.
  let blocked = false;
  const responsibleUserId = template.createdById;
  for (const ref of activated) {
    const n = nodes.find((nn) => nn.ref === ref)!;
    const ns = nodeStates.find((s) => s.ref === ref)!;
    const result = await resolveOwner(prisma, n, nodeSubmissions, template.workspaceId, responsibleUserId, nodeSubmitters);
    if (result.resolved) {
      ns.assigneeId = result.userId;
      ns.assigneeFallback = result.fallback;
      if (result.fallback) ns.assigneeRoleKey = result.roleKey;
    } else {
      ns.status = "blocked";
      ns.blockedReason = result.reason;
      blocked = true;
    }
  }

  // Spawn project-step nodes' projects for newly activated refs.
  const masterRecord = await prisma.baseRecord.findUnique({
    where: { id: instance.masterRecordId },
    select: { values: true },
  });
  const masterValues = (masterRecord?.values as Record<string, unknown> | null) ?? {};
  await spawnProjectStepsForActivatedNodes(
    prisma,
    { instanceId, workspaceId: template.workspaceId, userId: responsibleUserId, masterValues },
    nodes, nodeStates, activated,
  );

  // Auto-advance any cascade where pre-spawned downstream nodes are already
  // complete (user pre-worked them while pending).
  const cascade = await advanceCompletedPreSpawnedNodes(
    prisma,
    template.workspaceId,
    template.createdById,
    nodes, edges, nodeStates, completedNodes, transitionLog, activated, responsibleUserId,
  );
  if (cascade.length > 0) {
    activated.push(...cascade);
    await spawnProjectStepsForActivatedNodes(
      prisma,
      { instanceId, workspaceId: template.workspaceId, userId: responsibleUserId, masterValues },
      nodes, nodeStates, cascade,
    );
  }

  const finalActive = [...newActive, ...activated.filter((r) => {
    const s = nodeStates.find((ss) => ss.ref === r);
    return s?.status === "active";
  })];

  const instanceStatus: InstanceStatus = blocked
    ? "BLOCKED_UNRESOLVED_OWNER"
    : isProcessFinished(nodes, edges, nodeStates) ? "COMPLETED" : "ACTIVE";

  await prisma.formProcessInstance.update({
    where: { id: instanceId },
    data: {
      activeNodeRefs: finalActive as unknown as Prisma.InputJsonValue,
      nodeStates: nodeStates as unknown as Prisma.InputJsonValue,
      completedNodes: completedNodes as unknown as Prisma.InputJsonValue,
      transitionLog: transitionLog as unknown as Prisma.InputJsonValue,
      status: instanceStatus,
      ...(instanceStatus === "COMPLETED" ? { completedAt: new Date() } : {}),
    },
  });

  await addStageHolders(prisma, instance.workspaceId, nodeStates);

  await publishNodeTransitions(
    prisma,
    { workspaceId: instance.workspaceId, templateId: instance.templateId, instanceId, actorId },
    statusesBeforeProjectStep,
    nodeStates,
  );

  await refreshIndexColumnsSafe(prisma, { instanceId });

  // Structured nameParts re-render: a project_step just resolved, so refs
  // like project.name / project.slug can now be filled in. No-op when the
  // template doesn't use nameParts (or refs nothing project-related).
  await recomputeInstanceName(prisma, instanceId);

  // Notifications: new node owners + completion + on_complete actions on terminal.
  for (const ref of activated) {
    const ns = nodeStates.find((s) => s.ref === ref)!;
    const n = nodes.find((nn) => nn.ref === ref)!;
    if (ns.assigneeId) {
      await notifyNodeActive(prisma, ns.assigneeId, n.label, n.labelAr, instanceId, template.name, wsSlug);
    }
  }
  if (instanceStatus === "COMPLETED") {
    await notifyInstanceComplete(prisma, instance.triggeredById, instanceId, template.name, wsSlug);
    fireAndForget(publishWorkflowEvents(prisma, [instanceCompletedEvent({
      instanceId, templateId: template.id, templateName: template.name, masterRecordId: instance.masterRecordId,
      workspaceId: template.workspaceId, actorId,
    })]), "form-process:publish-workflow-events");
    await fireOnCompleteActions(prisma, {
      instanceId, masterRecordId: instance.masterRecordId, workspaceId: template.workspaceId, userId: responsibleUserId,
      nodes, nodeStates, transitionLog,
    });
  }
  if (blocked) {
    const blockedNodes = nodeStates.filter((s) => s.status === "blocked").map((s) => ({ ref: s.ref, reason: s.blockedReason ?? "Unknown" }));
    await notifyInstanceBlocked(prisma, template.createdById, blockedNodes, instanceId, template.name, wsSlug);
  }

  return { data: { activatedNodes: activated, instanceStatus } };
}

// ─── Checklist-run completion hook ──────────────────────────────────────
//
// Symmetric to onProjectStepCompleted — called from process-checklist.service
// when the run that was spawned by a checklist node completes. Marks the
// owning node done, walks forward, advances the engine.
/**
 * `args.actorId` is the person whose action completed the run, or null when none is known.
 * Until the caller passes it, the completion event carries null.
 */
export async function onChecklistRunCompleted(
  prisma: PrismaClient,
  args: { runId: string; instanceId: string; nodeRef: string; actorId?: string | null },
): Promise<ServiceResult<{ activatedNodes: string[]; instanceStatus: string }>> {
  const instance = await prisma.formProcessInstance.findUnique({
    where: { id: args.instanceId },
    include: { template: { include: { workspace: { select: { slug: true } } } } },
  });
  if (!instance) return { error: "NOT_FOUND", message: "Instance not found" };
  if (instance.status !== "ACTIVE" && instance.status !== "BLOCKED_NO_TRANSITION") {
    return { error: "BAD_REQUEST", message: `Instance status ${instance.status} can't accept checklist completion` };
  }
  const template = instance.template;
  const wsSlug = (template as unknown as { workspace?: { slug?: string } }).workspace?.slug ?? "app";

  const instSnap = instance as unknown as { nodesSnapshot?: unknown; edgesSnapshot?: unknown };
  const nodes = (
    Array.isArray(instSnap.nodesSnapshot) && instSnap.nodesSnapshot.length > 0
      ? instSnap.nodesSnapshot
      : template.nodes
  ) as FormProcessNodeDef[];
  const edges = (
    Array.isArray(instSnap.edgesSnapshot)
      ? instSnap.edgesSnapshot
      : template.edges
  ) as FormProcessEdgeDef[];
  const activeNodeRefs = (instance.activeNodeRefs as unknown as string[]) ?? [];
  const nodeStates = instance.nodeStates as NodeState[];
  const completedNodes = instance.completedNodes as CompletedNodeEntry[];
  const transitionLog = instance.transitionLog as TransitionLogEntry[];
  const statusesBeforeChecklist = snapshotNodeStatuses(nodeStates);

  const state = nodeStates.find(
    (s) => s.spawnedChecklistRunId === args.runId && s.ref === args.nodeRef && s.status === "active",
  );
  if (!state) return { error: "NOT_FOUND", message: "No active checklist node owns this run" };
  const node = nodes.find((n) => n.ref === state.ref);
  if (!node) return { error: "NOT_FOUND", message: "Node missing from template" };

  const submissionId = `checklist:${args.runId}`;
  const revisionNumber = state.currentRevision + 1;
  state.status = "completed";
  state.currentRevision = revisionNumber;
  state.submissions.push({
    submissionId,
    revisionNumber,
    submitterId: state.assigneeId ?? template.createdById,
    completedAt: new Date().toISOString(),
  });
  completedNodes.push({
    nodeRef: state.ref,
    submissionId,
    submitterId: state.assigneeId ?? template.createdById,
    completedAt: new Date().toISOString(),
    revisionNumber,
  });

  const newActive = activeNodeRefs.filter((r) => r !== state.ref);
  const nodeSubmissions = buildSubmissionsMap(completedNodes, nodes, {}, state.ref);
  const nodeSubmitters = buildSubmittersMap(completedNodes);
  const activated: string[] = [];

  walkForward(
    state.ref, nodes, edges, nodeStates,
    {}, nodeSubmissions, transitionLog, activated,
    state.assigneeId ?? template.createdById,
  );

  let blocked = false;
  const responsibleUserId = template.createdById;
  for (const ref of activated) {
    const n = nodes.find((nn) => nn.ref === ref)!;
    const ns = nodeStates.find((s) => s.ref === ref)!;
    const result = await resolveOwner(prisma, n, nodeSubmissions, template.workspaceId, responsibleUserId, nodeSubmitters);
    if (result.resolved) {
      ns.assigneeId = result.userId;
      ns.assigneeFallback = result.fallback;
      if (result.fallback) ns.assigneeRoleKey = result.roleKey;
    } else {
      ns.status = "blocked";
      ns.blockedReason = result.reason;
      blocked = true;
    }
  }

  const masterRecord = await prisma.baseRecord.findUnique({
    where: { id: instance.masterRecordId },
    select: { values: true },
  });
  const masterValues = (masterRecord?.values as Record<string, unknown> | null) ?? {};
  await spawnProjectStepsForActivatedNodes(
    prisma,
    { instanceId: args.instanceId, workspaceId: template.workspaceId, userId: responsibleUserId, masterValues },
    nodes, nodeStates, activated,
  );
  await spawnChecklistsForActivatedNodes(
    prisma,
    { instanceId: args.instanceId, userId: responsibleUserId },
    nodes, nodeStates, activated,
  );

  const cascade = await advanceCompletedPreSpawnedNodes(
    prisma,
    template.workspaceId,
    template.createdById,
    nodes, edges, nodeStates, completedNodes, transitionLog, activated, responsibleUserId,
  );
  if (cascade.length > 0) {
    activated.push(...cascade);
    await spawnProjectStepsForActivatedNodes(
      prisma,
      { instanceId: args.instanceId, workspaceId: template.workspaceId, userId: responsibleUserId, masterValues },
      nodes, nodeStates, cascade,
    );
    await spawnChecklistsForActivatedNodes(
      prisma,
      { instanceId: args.instanceId, userId: responsibleUserId },
      nodes, nodeStates, cascade,
    );
  }

  const finalActive = [...newActive, ...activated.filter((r) => {
    const s = nodeStates.find((ss) => ss.ref === r);
    return s?.status === "active";
  })];

  const instanceStatus: InstanceStatus = blocked
    ? "BLOCKED_UNRESOLVED_OWNER"
    : isProcessFinished(nodes, edges, nodeStates) ? "COMPLETED" : "ACTIVE";

  await prisma.formProcessInstance.update({
    where: { id: args.instanceId },
    data: {
      activeNodeRefs: finalActive as unknown as Prisma.InputJsonValue,
      nodeStates: nodeStates as unknown as Prisma.InputJsonValue,
      completedNodes: completedNodes as unknown as Prisma.InputJsonValue,
      transitionLog: transitionLog as unknown as Prisma.InputJsonValue,
      status: instanceStatus,
      ...(instanceStatus === "COMPLETED" ? { completedAt: new Date() } : {}),
    },
  });

  await addStageHolders(prisma, instance.workspaceId, nodeStates);

  await publishNodeTransitions(
    prisma,
    { workspaceId: instance.workspaceId, templateId: instance.templateId, instanceId: args.instanceId, actorId: args.actorId ?? null },
    statusesBeforeChecklist,
    nodeStates,
  );

  await refreshIndexColumnsSafe(prisma, { instanceId: args.instanceId });

  // Structured nameParts re-render: a checklist run just completed, so refs
  // like checklist.<itemKey> can now be filled in. No-op when the template
  // doesn't use nameParts.
  await recomputeInstanceName(prisma, args.instanceId);

  for (const ref of activated) {
    const ns = nodeStates.find((s) => s.ref === ref)!;
    const n = nodes.find((nn) => nn.ref === ref)!;
    if (ns.assigneeId) {
      await notifyNodeActive(prisma, ns.assigneeId, n.label, n.labelAr, args.instanceId, template.name, wsSlug);
    }
  }
  if (instanceStatus === "COMPLETED") {
    await notifyInstanceComplete(prisma, instance.triggeredById, args.instanceId, template.name, wsSlug);
    fireAndForget(publishWorkflowEvents(prisma, [instanceCompletedEvent({
      instanceId: args.instanceId, templateId: template.id, templateName: template.name, masterRecordId: instance.masterRecordId,
      workspaceId: template.workspaceId, actorId: args.actorId ?? null,
    })]), "form-process:publish-workflow-events");
    await fireOnCompleteActions(prisma, {
      instanceId: args.instanceId, masterRecordId: instance.masterRecordId, workspaceId: template.workspaceId,
      userId: responsibleUserId, nodes, nodeStates, transitionLog,
    });
  }
  if (blocked) {
    const blockedNodes = nodeStates.filter((s) => s.status === "blocked").map((s) => ({ ref: s.ref, reason: s.blockedReason ?? "Unknown" }));
    await notifyInstanceBlocked(prisma, template.createdById, blockedNodes, args.instanceId, template.name, wsSlug);
  }

  return { data: { activatedNodes: activated, instanceStatus } };
}
