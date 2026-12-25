import { createHash } from "node:crypto";
import type { Prisma, PrismaClient, WorkflowApproval } from "@prisma/client";
import { workflowV2 } from "@axon/shared-types";
import { z } from "zod";
import { reportError } from "../../lib/instrument.js";
import { dispatchNotification } from "../notification-dispatcher.service.js";
import { publishWorkflowUpdated } from "./socket-emit.js";
import {
  analyseDefinition,
  ElevatedStepsSchema,
  type DefinitionAnalysis,
} from "./authority.service.js";

// Approvals of workflow definitions (spec 080, T100-T103, R6, contracts/api.md "Approvals").
//
// A definition is identified by its content hash (canonicalDefinitionForHash: rules in order, the project and the
// owner; not names, layout or rule ids). Each save that leaves elevated steps (steps the owner, or the person who
// saved, cannot do) and needs an admin's decision writes a PENDING approval for that hash. One PENDING per workflow
// (a partial unique index); a newer save supersedes it.
//
// Which definition runs (runnableDefinition):
//   1. the current definition, when an APPROVED approval covers its hash;
//   2. the current definition, when no approval row has its hash: it needed no decision at save;
//   3. otherwise the latest APPROVED approval of the workflow (a change is waiting);
//   4. otherwise null: the workflow never got an approval for elevated steps, and it does not run.
// The runner's checkStep lifts a refusal only for a step the approval in force lists (approvedStepFor).

/** Who is an admin: an active OWNER or ADMIN of the workspace (the rule of spec 080, R6). */
export function isAdminRole(role: string): boolean {
  return role === "OWNER" || role === "ADMIN";
}

/** Anything that takes the database: the client, or the transaction a save runs in. */
export type Db = Prisma.TransactionClient;

/** The workflow fields an approval reads. */
export type WorkflowRef = { id: string; workspaceId: string; projectId: string | null; ownerId: string };

/** The same, with the name the notices and the summaries show. */
export type NamedWorkflowRef = WorkflowRef & { name: string };

/** The definition as an approval stores it: enough to run it again, rule ids included. */
export type DefinitionSnapshot = { projectId: string | null; ownerId: string; rules: workflowV2.RuleInput[] };

/** A definition and the run that may use it. `approvalId` is null when no approval covers it (it needed none). */
export type RunnableDefinition = { definition: DefinitionSnapshot; approvalId: string | null; contentHash: string };

/** A notice to send after the write that made it has committed. */
export type ApprovalNotice =
  | { kind: "requested"; workflow: NamedWorkflowRef; approvalId: string }
  | {
      kind: "decided";
      workflow: NamedWorkflowRef;
      approvalId: string;
      status: "APPROVED" | "REJECTED";
      reason: string | null;
    };

/** A decision or queue read that the caller can answer with a status. */
export type ApprovalFailure = {
  error: "NOT_FOUND" | "FORBIDDEN" | "APPROVAL_NOT_PENDING" | "VALIDATION";
  message: string;
};

const SnapshotSchema = z.object({
  projectId: z.string().nullable(),
  ownerId: z.string(),
  rules: z.array(workflowV2.RuleInputSchema),
});

/** The rule columns the hash and the analysis read. */
export type RuleRow = {
  id: string;
  trigger: unknown;
  conditions: unknown;
  steps: unknown;
  layout: unknown;
  isActive: boolean;
  runOnWorkflowChanges: boolean;
};

const RULE_SELECT = {
  id: true,
  trigger: true,
  conditions: true,
  steps: true,
  layout: true,
  isActive: true,
  runOnWorkflowChanges: true,
} as const satisfies Prisma.WorkflowRuleSelect;

const APPROVAL_INCLUDE = {
  workflow: { select: { name: true, owner: { select: { name: true } } } },
} as const satisfies Prisma.WorkflowApprovalInclude;

type ApprovalRow = WorkflowApproval & { workflow: { name: string; owner: { name: string | null } } };

function jsonOf(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}

function isApprovalStatus(value: string): value is workflowV2.ApprovalStatus {
  return (workflowV2.APPROVAL_STATUSES as readonly string[]).includes(value);
}

/** The stored rule rows, parsed with the save schema, or null when one does not parse. */
export function parseRuleRows(rows: readonly RuleRow[]): workflowV2.RuleInput[] | null {
  const rules: workflowV2.RuleInput[] = [];
  for (const row of rows) {
    const parsed = workflowV2.RuleInputSchema.safeParse({
      id: row.id,
      trigger: row.trigger,
      conditions: row.conditions,
      steps: row.steps,
      layout: row.layout,
      isActive: row.isActive,
      runOnWorkflowChanges: row.runOnWorkflowChanges,
    });
    if (!parsed.success) return null;
    rules.push(parsed.data);
  }
  return rules;
}

/** SHA-256 of the canonical definition: the identity an approval is made for (R6). */
export function contentHashOf(definition: DefinitionSnapshot): string {
  const canonical = workflowV2.canonicalDefinitionForHash({
    projectId: definition.projectId,
    ownerId: definition.ownerId,
    rules: definition.rules,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

/** Whether a user is an active admin of the workspace. */
export async function isAdminOf(db: Db, workspaceId: string, userId: string): Promise<boolean> {
  const member = await db.workspaceMember.findFirst({
    where: { workspaceId, userId, isActive: true },
    select: { role: true },
  });
  return member !== null && isAdminRole(member.role);
}

/** A stored definition with its hash, as the approval rows key it. */
export type StoredVersion = { definition: DefinitionSnapshot; contentHash: string };

/** The reason written on an APPROVED row that records a version which needed no decision (fix round 32a, b and c). */
const UNAPPROVED_REASON = "No approval was needed for this version";

/** The stored definition of the workflow as it stands, or null when a rule row does not parse. */
export async function currentDefinitionOf(db: Db, workflow: WorkflowRef): Promise<StoredVersion | null> {
  const rows = await db.workflowRule.findMany({
    where: { workflowId: workflow.id },
    orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
    select: RULE_SELECT,
  });
  const rules = parseRuleRows(rows);
  if (rules === null) return null;
  const definition: DefinitionSnapshot = { projectId: workflow.projectId, ownerId: workflow.ownerId, rules };
  return { definition, contentHash: contentHashOf(definition) };
}

/**
 * The latest approved definition of the workflow that belongs to its current owner, or null. A version approved for
 * another owner never runs under this one: the owner is part of the hash, so a hand-over starts a new review (32d, item 4).
 */
async function latestApprovedSnapshot(db: Db, workflow: WorkflowRef): Promise<RunnableDefinition | null> {
  const rows = await db.workflowApproval.findMany({
    where: { workflowId: workflow.id, status: "APPROVED" },
    orderBy: [{ decidedAt: "desc" }, { requestedAt: "desc" }],
    take: APPROVED_SCAN_LIMIT,
    select: { id: true, contentHash: true, definition: true },
  });
  for (const row of rows) {
    const parsed = SnapshotSchema.safeParse(row.definition);
    if (parsed.success && parsed.data.ownerId === workflow.ownerId) {
      return { definition: parsed.data, approvalId: row.id, contentHash: row.contentHash };
    }
  }
  return null;
}

/** How many approved rows are read, newest first, to find one for the current owner. */
const APPROVED_SCAN_LIMIT = 50;

/**
 * The definition a run uses (R6, clarification Q1; T102). Fail closed (fix round 32d): a definition no approval row
 * has yet is analysed on first sight, with the owner and the last editor as the saver. Elevated steps need a
 * decision, so a PENDING request is raised (admins notified) and the definition does not run; without them it runs
 * and is recorded as approved. Null when the definition waits for a decision or a stored rule does not parse.
 */
export async function runnableDefinition(prisma: PrismaClient, workflow: WorkflowRef): Promise<RunnableDefinition | null> {
  const current = await currentDefinitionOf(prisma, workflow);
  if (current === null) return null;

  const approvedNow = await prisma.workflowApproval.findFirst({
    where: { workflowId: workflow.id, status: "APPROVED", contentHash: current.contentHash },
    orderBy: [{ decidedAt: "desc" }, { requestedAt: "desc" }],
    select: { id: true },
  });
  if (approvedNow !== null) {
    return { definition: current.definition, approvalId: approvedNow.id, contentHash: current.contentHash };
  }

  const seen = await prisma.workflowApproval.count({
    where: { workflowId: workflow.id, contentHash: current.contentHash },
  });
  if (seen === 0) return firstSight(prisma, workflow, current);

  return latestApprovedSnapshot(prisma, workflow);
}

/**
 * A definition no approval row has yet (fix round 32d, item 1). The analysis runs with the owner's rights and the
 * last editor's, as a save would. Elevated steps raise one PENDING request and nothing runs; otherwise the definition
 * is recorded as approved and runs.
 */
async function firstSight(
  prisma: PrismaClient,
  workflow: WorkflowRef,
  current: StoredVersion,
): Promise<RunnableDefinition | null> {
  const named = await prisma.workflow.findUnique({
    where: { id: workflow.id },
    select: { id: true, workspaceId: true, projectId: true, ownerId: true, name: true, lastEditedById: true },
  });
  if (named === null) return null;
  const rules = current.definition.rules;
  const saverId = named.lastEditedById ?? named.ownerId;
  const analysis = await analyseSavedRules(prisma, named, rules, saverId);

  const outcome = await prisma.$transaction(async (tx) => {
    const notices = await requestOrClear(tx, { workflow: named, rules, saverId, analysis, replaced: null });
    if (notices.length > 0) return { requested: notices };
    // No request: no step needs a decision. Record the version with NO elevated steps, even when an admin pair has some:
    // nothing approved them, so they stay refused at run time and a request is raised for them, as on a save (approved
    // steps are only ever lifted by an approval row that lists them). Later reads find the version.
    const approvalId = await recordApprovedVersion(tx, named.id, current, [], UNAPPROVED_REASON);
    return { approvalId };
  });
  if (outcome.requested !== undefined) {
    await sendNotices(prisma, outcome.requested);
    return null;
  }
  if (outcome.approvalId === null) return null;
  return { definition: current.definition, approvalId: outcome.approvalId, contentHash: current.contentHash };
}

/** The stored rules of a workflow in order, parsed with the save schema; null when one does not parse. */
export async function storedRules(db: Db, workflowId: string): Promise<workflowV2.RuleInput[] | null> {
  const rows = await db.workflowRule.findMany({
    where: { workflowId },
    orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
    select: RULE_SELECT,
  });
  return parseRuleRows(rows);
}

/**
 * Records a version with no approval row as APPROVED, with `elevated` as its steps (fix round 32a, rulings b and c; 32d).
 * The default is a version that needed no decision: no elevated steps, and `decidedById` stays null (no person decided
 * it). Only a version with no approval rows at all gets one, so an approved or asked-about version is never touched.
 * Returns the new row's id, or null when nothing was written.
 */
async function recordApprovedVersion(
  db: Db,
  workflowId: string,
  version: StoredVersion,
  elevated: readonly workflowV2.ElevatedStep[] = [],
  reason: string = UNAPPROVED_REASON,
): Promise<string | null> {
  if (version.definition.rules.length === 0) return null;
  const seen = await db.workflowApproval.count({ where: { workflowId, contentHash: version.contentHash } });
  if (seen > 0) return null;
  const now = new Date();
  const created = await db.workflowApproval.create({
    data: {
      workflowId,
      contentHash: version.contentHash,
      definition: jsonOf(version.definition),
      elevatedSteps: jsonOf(elevated),
      status: "APPROVED",
      requestedById: version.definition.ownerId,
      decidedById: null,
      requestedAt: now,
      decidedAt: now,
      reason,
    },
    select: { id: true },
  });
  return created.id;
}

/** Steps of two lists, each once, in order: the earlier list first (fix round 32d, item 5). */
function unionSteps(
  earlier: readonly workflowV2.ElevatedStep[],
  later: readonly workflowV2.ElevatedStep[],
): workflowV2.ElevatedStep[] {
  const seen = new Set<string>();
  const merged: workflowV2.ElevatedStep[] = [];
  for (const step of [...earlier, ...later]) {
    const key = JSON.stringify(step);
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(step);
  }
  return merged;
}

/**
 * Runs the owner-and-saver analysis on the rules of a saved definition. The rules carry their stored ids, so the
 * elevated steps name the rule the runner later looks up.
 */
export async function analyseSavedRules(
  prisma: PrismaClient,
  workflow: WorkflowRef,
  rules: readonly workflowV2.RuleInput[],
  saverId: string,
): Promise<DefinitionAnalysis> {
  return analyseDefinition(
    prisma,
    { id: workflow.id, workspaceId: workflow.workspaceId, ownerId: workflow.ownerId, projectId: workflow.projectId },
    { rules: rules.map((rule) => ({ id: rule.id ?? "", steps: rule.steps, trigger: rule.trigger })) },
    saverId,
  );
}

/**
 * Called inside a save's transaction, after the rules are written (T100, R6). Elevated steps need a decision when
 * the owner is not an admin, or when the person who saved is not one (a borrowed authority: an editor may not add
 * steps to an admin's workflow that run with the admin's rights). Then the PENDING approval for this hash is created,
 * or kept when one is already there. Any PENDING approval for an older hash is superseded. A save that needs no
 * decision supersedes every PENDING approval. Returns the notices to send once the transaction has committed.
 */
export async function requestOrClear(
  db: Db,
  input: {
    workflow: NamedWorkflowRef;
    rules: readonly workflowV2.RuleInput[];
    saverId: string;
    analysis: DefinitionAnalysis;
    /** The version the save replaces, read before the save wrote (null when it did not parse). */
    replaced: StoredVersion | null;
  },
): Promise<ApprovalNotice[]> {
  const { workflow, saverId, analysis } = input;
  const definition: DefinitionSnapshot = {
    projectId: workflow.projectId,
    ownerId: workflow.ownerId,
    rules: [...input.rules],
  };
  const contentHash = contentHashOf(definition);

  const ownerIsAdmin = await isAdminOf(db, workflow.workspaceId, workflow.ownerId);
  const saverIsAdmin =
    saverId === workflow.ownerId ? ownerIsAdmin : await isAdminOf(db, workflow.workspaceId, saverId);
  const needsDecision = analysis.elevated.length > 0 && !(ownerIsAdmin && saverIsAdmin);

  if (!needsDecision) {
    await db.workflowApproval.updateMany({
      where: { workflowId: workflow.id, status: "PENDING" },
      data: { status: "SUPERSEDED" },
    });
    return [];
  }

  // The version the save replaces keeps running while this change waits (ruling b): it gets its own row first.
  if (input.replaced !== null && input.replaced.contentHash !== contentHash) {
    await recordApprovedVersion(db, workflow.id, input.replaced);
  }

  await db.workflowApproval.updateMany({
    where: { workflowId: workflow.id, status: "PENDING", contentHash: { not: contentHash } },
    data: { status: "SUPERSEDED" },
  });

  const approved = await db.workflowApproval.findFirst({
    where: { workflowId: workflow.id, contentHash, status: "APPROVED" },
    select: { id: true },
  });
  if (approved !== null) return [];

  const same = await db.workflowApproval.findFirst({
    where: { workflowId: workflow.id, contentHash, status: "PENDING" },
    select: { id: true },
  });
  if (same !== null) {
    await db.workflowApproval.update({
      where: { id: same.id },
      data: { elevatedSteps: jsonOf(analysis.elevated) },
    });
    return [];
  }

  const created = await db.workflowApproval.create({
    data: {
      workflowId: workflow.id,
      contentHash,
      definition: jsonOf(definition),
      elevatedSteps: jsonOf(analysis.elevated),
      status: "PENDING",
      requestedById: saverId,
    },
    select: { id: true },
  });
  return [{ kind: "requested", workflow, approvalId: created.id }];
}

/**
 * Called after a run found steps its owner can no longer do (T102). Only the definition that ran is asked about:
 * when the workflow's current definition is not the one that ran, nothing is raised. One PENDING request per
 * definition, never one per run: when the same definition already has a PENDING request, nothing new is made.
 */
export async function requestAfterRightsChange(
  prisma: PrismaClient,
  input: { workflow: WorkflowRef; definitionHash: string; refused: readonly workflowV2.ElevatedStep[] },
): Promise<void> {
  if (input.refused.length === 0) return;
  const current = await currentDefinitionOf(prisma, input.workflow);
  if (current === null || current.contentHash !== input.definitionHash) return;

  const pending = await prisma.workflowApproval.findFirst({
    where: { workflowId: input.workflow.id, status: "PENDING" },
    select: { contentHash: true },
  });
  if (pending !== null && pending.contentHash === current.contentHash) return;

  const named = await prisma.workflow.findUnique({
    where: { id: input.workflow.id },
    select: { id: true, workspaceId: true, projectId: true, ownerId: true, name: true },
  });
  if (named === null) return;

  const notices = await prisma.$transaction(async (tx): Promise<ApprovalNotice[]> => {
    // Ruling c: the version that ran had no row when it needed no decision. Record it as approved (no elevated steps,
    // so the refused step stays refused) before the request is made; otherwise the request would take the version
    // out of the runnable set and the whole workflow would stop, not only the refused step.
    await recordApprovedVersion(tx, named.id, current);
    // Item 5 (32d): the request keeps the steps an earlier approval of this definition covered, so approving the new
    // request does not refuse them again.
    const earlier = await tx.workflowApproval.findFirst({
      where: { workflowId: named.id, contentHash: current.contentHash, status: "APPROVED" },
      orderBy: [{ decidedAt: "desc" }, { requestedAt: "desc" }],
      select: { elevatedSteps: true },
    });
    const earlierParsed = earlier === null ? null : ElevatedStepsSchema.safeParse(earlier.elevatedSteps);
    const earlierSteps = earlierParsed?.success === true ? earlierParsed.data : [];
    const steps = unionSteps(earlierSteps, input.refused);
    await tx.workflowApproval.updateMany({
      where: { workflowId: named.id, status: "PENDING" },
      data: { status: "SUPERSEDED" },
    });
    const created = await tx.workflowApproval.create({
      data: {
        workflowId: named.id,
        contentHash: current.contentHash,
        definition: jsonOf(current.definition),
        elevatedSteps: jsonOf(steps),
        status: "PENDING",
        requestedById: named.ownerId,
      },
      select: { id: true },
    });
    return [{ kind: "requested", workflow: named, approvalId: created.id }];
  });
  await sendNotices(prisma, notices);
}

/** What a definition review needs to decide the approval state: the workflow, its rules and the analysis. */
export type DefinitionReview = {
  workflow: NamedWorkflowRef;
  rules: workflowV2.RuleInput[];
  analysis: DefinitionAnalysis;
  saverId: string;
};

/**
 * Reads what a review of a workflow's definition needs (T103, R6, fix round 32d item 3). `ownerId` overrides the
 * owner when the review is for a change that is about to be written, so the analysis runs for the new owner. Only reads:
 * the caller writes the change and calls requestOrClear with this review inside one transaction. Null when the
 * workflow is gone or a stored rule does not parse.
 */
export async function readDefinitionReview(
  prisma: PrismaClient,
  input: { workflowId: string; saverId: string; ownerId?: string },
): Promise<DefinitionReview | null> {
  const row = await prisma.workflow.findUnique({
    where: { id: input.workflowId },
    select: { id: true, workspaceId: true, projectId: true, ownerId: true, name: true },
  });
  if (row === null) return null;
  const rows = await prisma.workflowRule.findMany({
    where: { workflowId: input.workflowId },
    orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
    select: RULE_SELECT,
  });
  const rules = parseRuleRows(rows);
  if (rules === null) return null;
  const workflow: NamedWorkflowRef = { ...row, ownerId: input.ownerId ?? row.ownerId };
  const analysis = await analyseSavedRules(prisma, workflow, rules, input.saverId);
  return { workflow, rules, analysis, saverId: input.saverId };
}

/**
 * The owner was changed outside a transaction that could reach the analysis (the hand-over of a leaving owner, fix
 * round 32d item 2): the review runs after the commit, with the leaving owner as the saver. The hand-over paused the
 * workflow's rules in the same commit, so nothing runs in between; a version that is not reviewed does not run
 * either (runnableDefinition's first sight). Sends the notices after its own write.
 */
export async function requestAfterOwnerChange(prisma: PrismaClient, input: { workflowId: string; saverId: string }): Promise<void> {
  const review = await readDefinitionReview(prisma, input);
  if (review === null) return;
  const notices = await prisma.$transaction((tx) =>
    requestOrClear(tx, { ...review, replaced: null }),
  );
  await sendNotices(prisma, notices);
}

// ─── Reads ──────────────────────────────────────────────────────────────

/** The summaries of approval rows, with the names the queue and the banner show. */
async function summariesOf(db: Db, rows: readonly ApprovalRow[]): Promise<workflowV2.ApprovalSummary[]> {
  if (rows.length === 0) return [];
  const userIds = new Set<string>();
  for (const row of rows) {
    userIds.add(row.requestedById);
    if (row.decidedById !== null) userIds.add(row.decidedById);
  }
  const users = await db.user.findMany({ where: { id: { in: [...userIds] } }, select: { id: true, name: true } });
  const nameOf = new Map(users.map((user) => [user.id, user.name]));

  return rows.map((row): workflowV2.ApprovalSummary => {
    const elevated = ElevatedStepsSchema.safeParse(row.elevatedSteps);
    return {
      id: row.id,
      workflowId: row.workflowId,
      workflowName: row.workflow.name,
      ownerName: row.workflow.owner.name,
      status: isApprovalStatus(row.status) ? row.status : "SUPERSEDED",
      contentHash: row.contentHash,
      requestedBy: { id: row.requestedById, name: nameOf.get(row.requestedById) ?? null },
      requestedAt: row.requestedAt,
      decidedBy:
        row.decidedById === null ? null : { id: row.decidedById, name: nameOf.get(row.decidedById) ?? null },
      decidedAt: row.decidedAt,
      reason: row.reason,
      elevatedSteps: elevated.success ? elevated.data : [],
    };
  });
}

/**
 * The approval block of a workflow detail (contracts/api.md, WorkflowDetail.approval). `pending` is the request
 * waiting now; `approved` and `rejected` are the latest decisions on the current definition.
 */
export async function approvalViewFor(db: Db, workflow: NamedWorkflowRef): Promise<workflowV2.WorkflowApprovalView> {
  const pendingRow = await db.workflowApproval.findFirst({
    where: { workflowId: workflow.id, status: "PENDING" },
    orderBy: { requestedAt: "desc" },
    include: APPROVAL_INCLUDE,
  });
  const current = await currentDefinitionOf(db, workflow);
  const decided: ApprovalRow[] =
    current === null
      ? []
      : await db.workflowApproval.findMany({
          where: { workflowId: workflow.id, contentHash: current.contentHash, status: { in: ["APPROVED", "REJECTED"] } },
          orderBy: [{ decidedAt: "desc" }, { requestedAt: "desc" }],
          include: APPROVAL_INCLUDE,
        });
  const approvedRow = decided.find((row) => row.status === "APPROVED");
  const rejectedRow = decided.find((row) => row.status === "REJECTED");

  const present = [pendingRow, approvedRow, rejectedRow].filter(
    (row): row is ApprovalRow => row !== undefined && row !== null,
  );
  const summaries = await summariesOf(db, present);
  const byId = new Map(summaries.map((summary) => [summary.id, summary]));
  const pending = pendingRow === null ? undefined : byId.get(pendingRow.id);
  const approved = approvedRow === undefined ? undefined : byId.get(approvedRow.id);
  const rejected = rejectedRow === undefined ? undefined : byId.get(rejectedRow.id);

  const state: workflowV2.WorkflowApprovalState =
    pending !== undefined
      ? "pending"
      : approved !== undefined
        ? "approved"
        : rejected !== undefined
          ? "rejected"
          : "not_needed";
  const elevatedSteps = (pending ?? approved ?? rejected)?.elevatedSteps ?? [];

  return {
    state,
    ...(pending === undefined ? {} : { pending }),
    ...(approved === undefined ? {} : { approved }),
    ...(rejected === undefined ? {} : { rejected }),
    elevatedSteps,
  };
}

/** The workflow approval state for each id, for the list: "pending" when a request waits, else "not_needed". */
export async function pendingWorkflowIds(db: Db, workflowIds: readonly string[]): Promise<Set<string>> {
  if (workflowIds.length === 0) return new Set();
  const rows = await db.workflowApproval.findMany({
    where: { workflowId: { in: [...workflowIds] }, status: "PENDING" },
    select: { workflowId: true },
  });
  return new Set(rows.map((row) => row.workflowId));
}

/** The queue for a workspace's admins (`GET /workspaces/:workspaceId/workflow-approvals`). */
export async function listApprovals(
  db: Db,
  workspaceId: string,
  userId: string,
  status: workflowV2.ApprovalStatus,
): Promise<{ data: workflowV2.ApprovalSummary[] } | ApprovalFailure> {
  if (!(await isAdminOf(db, workspaceId, userId))) {
    return { error: "FORBIDDEN", message: "Only an admin can see workflow approvals" };
  }
  const rows = await db.workflowApproval.findMany({
    where: { status, workflow: { workspaceId } },
    orderBy: { requestedAt: "desc" },
    include: APPROVAL_INCLUDE,
  });
  return { data: await summariesOf(db, rows) };
}

// ─── Decisions ──────────────────────────────────────────────────────────

/** Records a decision on a PENDING approval of the workflow. The owner is told after the write. */
async function decide(
  prisma: PrismaClient,
  input: { workflowId: string; approvalId: string; adminId: string; senderSocketId?: string },
  decision: { status: "APPROVED" } | { status: "REJECTED"; reason: string },
): Promise<{ ok: true } | ApprovalFailure> {
  const workflow = await prisma.workflow.findUnique({
    where: { id: input.workflowId },
    select: { id: true, workspaceId: true, projectId: true, ownerId: true, name: true },
  });
  if (workflow === null) return { error: "NOT_FOUND", message: "Workflow not found" };
  if (!(await isAdminOf(prisma, workflow.workspaceId, input.adminId))) {
    return { error: "FORBIDDEN", message: "Only an admin can decide a workflow approval" };
  }
  const approval = await prisma.workflowApproval.findFirst({
    where: { id: input.approvalId, workflowId: workflow.id },
    select: { id: true, status: true },
  });
  if (approval === null) return { error: "NOT_FOUND", message: "Approval not found" };
  if (approval.status !== "PENDING") {
    return { error: "APPROVAL_NOT_PENDING", message: "This approval is no longer waiting for a decision" };
  }

  const now = new Date();
  // The conditional update makes two admins deciding at once leave one decision.
  const claimed = await prisma.workflowApproval.updateMany({
    where: { id: approval.id, status: "PENDING" },
    data:
      decision.status === "APPROVED"
        ? { status: "APPROVED", decidedById: input.adminId, decidedAt: now }
        : { status: "REJECTED", decidedById: input.adminId, decidedAt: now, reason: decision.reason },
  });
  if (claimed.count !== 1) {
    return { error: "APPROVAL_NOT_PENDING", message: "This approval is no longer waiting for a decision" };
  }

  await sendNotices(prisma, [
    {
      kind: "decided",
      workflow,
      approvalId: approval.id,
      status: decision.status,
      reason: decision.status === "REJECTED" ? decision.reason : null,
    },
  ]);
  publishWorkflowUpdated(workflow.workspaceId, workflow.id, input.senderSocketId);
  return { ok: true };
}

/** Approves a PENDING definition: it becomes the runnable one (contracts/api.md). Admins only. */
export function approve(
  prisma: PrismaClient,
  input: { approvalId: string; workflowId: string; adminId: string; senderSocketId?: string },
): Promise<{ ok: true } | ApprovalFailure> {
  return decide(prisma, input, { status: "APPROVED" });
}

/** Rejects a PENDING definition with a reason of 1 to 500 characters. Admins only. */
export async function reject(
  prisma: PrismaClient,
  input: { approvalId: string; workflowId: string; adminId: string; reason: string; senderSocketId?: string },
): Promise<{ ok: true } | ApprovalFailure> {
  const reason = input.reason.trim();
  if (reason.length < 1 || reason.length > 500) {
    return { error: "VALIDATION", message: "A rejection needs a reason of 1 to 500 characters" };
  }
  return decide(prisma, input, { status: "REJECTED", reason });
}

// ─── Notices ────────────────────────────────────────────────────────────

/**
 * Sends the notices a committed write made. Each notice is sent on its own: a failure is reported and does not
 * stop the others, and never fails the request that made the change.
 */
export async function sendNotices(prisma: PrismaClient, notices: readonly ApprovalNotice[]): Promise<void> {
  for (const notice of notices) {
    try {
      if (notice.kind === "requested") await notifyAdmins(prisma, notice.workflow, notice.approvalId);
      else await notifyOwner(prisma, notice);
    } catch (err) {
      reportError(err, {
        tags: { area: "workflow.approval-notice" },
        extra: { workflowId: notice.workflow.id, approvalId: notice.approvalId },
      });
    }
  }
}

async function notifyAdmins(prisma: PrismaClient, workflow: NamedWorkflowRef, approvalId: string): Promise<void> {
  const [admins, workspace] = await Promise.all([
    prisma.workspaceMember.findMany({
      where: {
        workspaceId: workflow.workspaceId,
        role: { in: ["OWNER", "ADMIN"] },
        isActive: true,
        user: { deletedAt: null, isDemoUser: false },
      },
      select: { userId: true },
    }),
    prisma.workspace.findUnique({ where: { id: workflow.workspaceId }, select: { slug: true } }),
  ]);
  const url = `/${workspace?.slug ?? workflow.workspaceId}/workflows/approvals`;
  for (const admin of admins) {
    await dispatchNotification(prisma, {
      typeKey: "workflow.approval_requested",
      userId: admin.userId,
      workspaceId: workflow.workspaceId,
      about: { workspaceId: workflow.workspaceId },
      title: "A workflow needs approval",
      body: `${workflow.name} has steps its owner cannot run. Review them in the approvals queue.`,
      data: { workflowId: workflow.id, approvalId: approvalId, url },
    });
  }
}

async function notifyOwner(
  prisma: PrismaClient,
  notice: Extract<ApprovalNotice, { kind: "decided" }>,
): Promise<void> {
  const approved = notice.status === "APPROVED";
  const workspace = await prisma.workspace.findUnique({
    where: { id: notice.workflow.workspaceId },
    select: { slug: true },
  });
  const url = `/${workspace?.slug ?? notice.workflow.workspaceId}/workflows/${notice.workflow.id}`;
  await dispatchNotification(prisma, {
    typeKey: "workflow.approval_decided",
    userId: notice.workflow.ownerId,
    workspaceId: notice.workflow.workspaceId,
    about: { workspaceId: notice.workflow.workspaceId },
    title: approved ? "Your workflow was approved" : "Your workflow approval was rejected",
    body: approved
      ? `${notice.workflow.name} can run with the steps an admin approved.`
      : `${notice.workflow.name} was not approved: ${notice.reason ?? ""}`,
    data: { workflowId: notice.workflow.id, approvalId: notice.approvalId, status: notice.status, url },
  });
}
