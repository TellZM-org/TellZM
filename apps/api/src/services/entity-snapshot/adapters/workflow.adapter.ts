/**
 * Workflow snapshot adapter (spec 080, R3, T018, T026).
 *
 * Serializes a Workflow (header) and its ordered WorkflowRule rows into a
 * WorkflowSnapshotPayload, and restores one through `writeWorkflowDefinition`, so a
 * restored definition is validated exactly as a saved one is.
 *
 * Rule shapes in a payload:
 *   - a rule saved since spec 080 carries its step tree: triggerType, steps, layout
 *     and runOnWorkflowChanges, alongside trigger and conditions. This is the only
 *     shape serialize writes, because the v1 columns are gone after migration B;
 *   - a rule saved before spec 080 carries the v1 fields (conditionLogic, actions).
 *     Restore converts it with convertV1Rule; a rule that cannot be converted makes
 *     the restore refuse, with the reason.
 *
 * A restore that is refused (a v1 rule that cannot be converted, an id that no
 * longer exists in the workspace, a status the project no longer has, an unknown
 * placeholder) writes nothing and answers with the reason, as an error envelope
 * with the code SNAPSHOT_NOT_RESTORABLE.
 *
 * Intentionally OMITTED from the snapshot:
 *   - WorkflowRule.recurringRuleId, the schedule of a separate system;
 *   - Workflow.runCount / lastRunAt, operational counters;
 *   - Workflow.workspaceId / createdById / ownerId, the identity of the entity.
 *
 * On restore the rules are re-created from the payload's order; `sortOrder` is the
 * array index (writeWorkflowDefinition assigns it).
 */
import type { Prisma, PrismaClient, WorkflowRule } from "@prisma/client";
import type { WorkflowRuleSnapshot, WorkflowSnapshotPayload } from "@axon/shared-types";
import { workflowV2 } from "@axon/shared-types";
import type { SnapshotAdapter, SnapshotAfterCommit } from "./index.js";
import type { ApprovalNotice } from "../../workflow/approval.service.js";
import { convertV1Rule } from "../../workflow/convert-v1.js";
import { error } from "../../../lib/response.js";

/** A refusal to restore: a plain error carrying the envelope the error handler sends. */
function refusal(reason: string): Error & { statusCode: number; response: unknown } {
  return Object.assign(new Error(reason), {
    statusCode: 400,
    response: error("SNAPSHOT_NOT_RESTORABLE", reason),
  });
}

/** A restore that would turn on more rules than the plan allows (fix round 30a, I4): the save's PLAN_LIMIT_EXCEEDED shape. */
function planRefusal(message: string, details: unknown): Error & { statusCode: number; response: unknown } {
  return Object.assign(new Error(message), {
    statusCode: 403,
    response: error("PLAN_LIMIT_EXCEEDED", message, details),
  });
}

/** A payload rule saved before spec 080: it has the v1 fields and no step tree. */
function isLegacyRule(rule: WorkflowRuleSnapshot): boolean {
  return rule.steps === undefined && (rule.conditionLogic !== undefined || rule.actions !== undefined);
}

function ruleSnapshot(row: WorkflowRule): WorkflowRuleSnapshot {
  return {
    id: row.id,
    sortOrder: row.sortOrder,
    // Prisma's JsonValue is intentionally weak; the snapshot type is `unknown`.
    trigger: row.trigger,
    conditions: row.conditions,
    isActive: row.isActive,
    triggerType: row.triggerType,
    steps: row.steps,
    layout: row.layout,
    runOnWorkflowChanges: row.runOnWorkflowChanges,
  };
}

/**
 * The rule a payload entry restores to. A legacy rule is converted (and keeps its own
 * isActive); a converted rule is checked against the rule schema. Either refusal throws.
 */
function ruleFromPayload(rule: WorkflowRuleSnapshot, index: number): workflowV2.RuleInput {
  if (isLegacyRule(rule)) {
    const converted = convertV1Rule({
      trigger: rule.trigger,
      conditions: rule.conditions,
      conditionLogic: rule.conditionLogic ?? null,
      actions: rule.actions,
    });
    if (!converted.ok) throw refusal(`Rule ${index + 1} was saved before the workflow rebuild and cannot be restored: ${converted.reason}`);
    return { ...converted.rule, isActive: rule.isActive };
  }
  const parsed = workflowV2.RuleInputSchema.safeParse({
    id: rule.id,
    trigger: rule.trigger,
    conditions: rule.conditions,
    steps: rule.steps,
    layout: rule.layout,
    isActive: rule.isActive,
    runOnWorkflowChanges: rule.runOnWorkflowChanges,
  });
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw refusal(`Rule ${index + 1} does not match the rule shape: ${issue?.message ?? "invalid"}`);
  }
  return parsed.data;
}

/**
 * Writes a payload's definition over the workflow in the caller's transaction, then runs the same approval step a
 * save runs (fix round 32a, ruling d): a restored version that needs an admin's decision is requested, and the version
 * it replaces keeps running. Returns the approval notices, which the caller sends after the commit.
 * Throws the refusal when the payload cannot be restored, so the transaction rolls back.
 *
 * The analysis only reads, so it runs on `outer` (the service's client) before the write, as the ruling of fix round
 * 32c asks. Its rule labels are the payload's ids, or `new-<index>` for a rule without one. A rule the write creates
 * gets a new id, so the elevated steps are mapped to the saved ids by position before they are recorded.
 */
async function applyDefinition(
  db: Prisma.TransactionClient,
  outer: PrismaClient,
  workflowId: string,
  payload: WorkflowSnapshotPayload,
  actorId: string,
): Promise<ApprovalNotice[]> {
  const current = await db.workflow.findUnique({
    where: { id: workflowId },
    select: { id: true, version: true, workspaceId: true, projectId: true, ownerId: true, name: true, isActive: true },
  });
  if (current === null) throw refusal("The workflow no longer exists");

  const rules = payload.rules.map((rule, index) => ruleFromPayload(rule, index));

  // Loaded on use, not at module load: the snapshot service registers this adapter,
  // and a static import pulls the definition service (and through it project,
  // billing and more) into everything that imports the snapshot service, which
  // created an import cycle that broke module mocks in the page projection tests.
  const { writeWorkflowDefinition } = await import("../../workflow/definition.service.js");
  const approvals = await import("../../workflow/approval.service.js");
  const usage = await import("../../workflow/usage.service.js");

  // The allowance (fix round 30a, I4): a restore turns rules on as a save does, so it is refused before any write when
  // it would exceed the plan (read on the outer client; the refusal rolls the transaction back). Report mode audits.
  const overAllowance = await usage.definitionTurnOnRefusal(outer, {
    workflowId,
    rules,
    wasActive: current.isActive,
    willBeActive: payload.workflow.isActive,
  });
  if (overAllowance !== null) throw planRefusal(overAllowance.message, overAllowance.details);

  // Read before the write replaces the rows: the version it replaces keeps running while the restored one waits.
  const replaced = await approvals.currentDefinitionOf(db, current);

  const labels = rules.map((rule, index) => rule.id ?? `new-${index}`);
  const labelled = rules.map((rule, index) => ({ ...rule, id: labels[index] }));
  const analysis = await approvals.analyseSavedRules(
    outer,
    { id: current.id, workspaceId: current.workspaceId, projectId: payload.workflow.projectId, ownerId: current.ownerId },
    labelled,
    actorId,
  );

  const result = await writeWorkflowDefinition(db, {
    workflowId,
    save: {
      version: current.version,
      name: payload.workflow.name,
      description: payload.workflow.description ?? undefined,
      projectId: payload.workflow.projectId,
      rules,
    },
    actorId,
    // A restore keeps the sealed header values the snapshot holds, for this workflow only (T126 round 36d).
    trustSealedFrom: { workflowId },
  });
  if (!result.ok) throw refusal(result.message);

  // The saved rules in payload order (sortOrder is the index): the elevated steps take their ids.
  const saved = result.workflow;
  const savedRules = [...saved.rules].sort((a, b) => a.sortOrder - b.sortOrder);
  const elevated = analysis.elevated.map((step) => {
    const position = labels.indexOf(step.ruleId);
    const savedId = position === -1 ? undefined : savedRules[position]?.id;
    return savedId === undefined ? step : { ...step, ruleId: savedId };
  });

  const stored = approvals.parseRuleRows(saved.rules);
  const notices: ApprovalNotice[] = [];
  if (stored !== null) {
    const workflow = {
      id: current.id,
      workspaceId: current.workspaceId,
      projectId: saved.projectId,
      ownerId: saved.ownerId,
      name: saved.name,
    };
    notices.push(
      ...(await approvals.requestOrClear(db, {
        workflow,
        rules: stored,
        saverId: actorId,
        analysis: { ...analysis, elevated },
        replaced,
      })),
    );
  }

  await db.workflow.update({ where: { id: workflowId }, data: { isActive: payload.workflow.isActive } });
  // Switched on by the restore: its rules count as turned on from now (fix round 30a, I6).
  if (!current.isActive && payload.workflow.isActive) await usage.markWorkflowTurnedOn(db, workflowId, new Date());
  return notices;
}

export const workflowAdapter: SnapshotAdapter<WorkflowSnapshotPayload> = {
  entityType: "WORKFLOW",

  async serialize(prisma: PrismaClient, workflowId: string): Promise<WorkflowSnapshotPayload | null> {
    const wf = await prisma.workflow.findUnique({
      where: { id: workflowId },
      select: { name: true, description: true, isActive: true, projectId: true },
    });
    if (!wf) return null;

    const rules = await prisma.workflowRule.findMany({
      where: { workflowId },
      orderBy: { sortOrder: "asc" },
    });

    return {
      entityType: "WORKFLOW",
      workflow: {
        name: wf.name,
        description: wf.description,
        isActive: wf.isActive,
        projectId: wf.projectId,
      },
      rules: rules.map((row) => ruleSnapshot(row)),
    };
  },

  /** The version-history path: the actor is the workflow's last editor, or its creator. */
  /**
   * The version-history path, inside the caller's transaction. The approval step runs there; its notices are returned
   * as a post-commit hook, which the snapshot service runs once the transaction has committed.
   */
  async apply(
    tx: Prisma.TransactionClient,
    workflowId: string,
    payload: WorkflowSnapshotPayload,
    outer?: PrismaClient,
  ): Promise<SnapshotAfterCommit> {
    // The authority analysis reads outside the transaction; the entity-snapshot service always passes its client.
    if (outer === undefined) throw refusal("A workflow restore needs the service's client for its authority check");
    const wf = await tx.workflow.findUnique({
      where: { id: workflowId },
      select: { lastEditedById: true, createdById: true },
    });
    if (wf === null) throw refusal("The workflow no longer exists");
    const notices = await applyDefinition(tx, outer, workflowId, payload, wf.lastEditedById ?? wf.createdById);
    return {
      afterCommit: async (prisma) => {
        const { sendNotices } = await import("../../workflow/approval.service.js");
        await sendNotices(prisma, notices);
      },
    };
  },

  /**
   * The restore path: the restoring person is the actor, and the whole restore is one transaction. The approval
   * notices go out after the commit, as a save's do.
   */
  async restore(prisma: PrismaClient, workflowId: string, payload: WorkflowSnapshotPayload, actorId: string): Promise<void> {
    const notices = await prisma.$transaction((tx) => applyDefinition(tx, prisma, workflowId, payload, actorId));
    const { sendNotices } = await import("../../workflow/approval.service.js");
    await sendNotices(prisma, notices);
  },

  async resolveWorkspaceId(prisma: PrismaClient, workflowId: string): Promise<string | null> {
    const row = await prisma.workflow.findUnique({
      where: { id: workflowId },
      select: { workspaceId: true },
    });
    return row?.workspaceId ?? null;
  },
};
