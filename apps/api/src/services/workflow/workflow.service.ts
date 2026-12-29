import type { MemberRole, PrismaClient, Prisma, Workflow, WorkflowRule } from "@prisma/client";
import { workflowV2 } from "@axon/shared-types";
import { fireAndForget } from "../../lib/fire-and-forget.js";
import { reportError } from "../../lib/instrument.js";
import { recordSnapshot } from "../entity-snapshot/entity-snapshot.service.js";
import { administers } from "../administrators.js";
import { hasCapability } from "../permission-resolver.service.js";
import { refuseStrongerPerson } from "../role-limits.js";
import {
  closedReference,
  describeProblem,
  keptRules,
  nextScheduledRunFor,
  refreshScheduledRuns,
  writeWorkflowDefinition,
  type DefinitionProblem,
  type DefinitionWriteInput,
  type DefinitionWriteResult,
  type SaveAuthorityCheck,
} from "./definition.service.js";
import { analyseDefinition } from "./authority.service.js";
import {
  analyseSavedRules,
  approvalViewFor,
  currentDefinitionOf,
  parseRuleRows,
  pendingWorkflowIds,
  readDefinitionReview,
  requestOrClear,
  runnableDefinition,
  sendNotices,
  storedRules,
  type ApprovalNotice,
  type NamedWorkflowRef,
  type StoredVersion,
} from "./approval.service.js";
import { canOpen, getProjectAccess, openProject } from "../project-access/index.js";
import { isPendingInvite } from "../invite.service.js";
import { maskHeaderSecrets } from "../../lib/workflow/header-secrets.js";
import { assertCanTurnOnRules, definitionTurnOnRefusal, markWorkflowTurnedOn } from "./usage.service.js";
import { recipeNamed, recipeViews, type RecipeDefinition } from "./recipes.js";
import { cancelWaitingRuns } from "./waiting-runs.js";
import { RULE_OFF, WORKFLOW_OFF } from "./run-reasons.js";
import { waitingAddresses, type WaitingAddress } from "./address-change.service.js";
import { publishWorkflowUpdated } from "./socket-emit.js";

// Workflow records (spec 080, contracts/api.md "Workflows", R3, R6).
//
// Reads and writes of the workflow header and of its rules' state. The definition
// itself is saved through `saveWorkflowDefinition`, which is the only writer of
// rule steps. A caller who is not an active member gets NOT_FOUND, the same as a
// missing workflow. A guest gets FORBIDDEN.
//
// The approval state of a definition is computed by approval.service (T100): `approval` in the
// detail and `approvalState` in the list.

export type ServiceFailure = {
  error:
    | "NOT_FOUND"
    | "FORBIDDEN"
    | "VALIDATION"
    | "WORKFLOW_NEEDS_CONVERSION"
    | "APPROVAL_REQUIRED"
    | "PLAN_LIMIT_EXCEEDED";
  message: string;
  details?: unknown;
};

export type WorkflowPermissions = {
  canEdit: boolean;
  canDelete: boolean;
  canApprove: boolean;
  canChangeOwner: boolean;
};

/**
 * A rule as the detail shows it. A converted rule is editable (`needsConversion`
 * false). A rule saved before the rebuild, or one that no longer parses, is listed
 * read-only with `needsConversion` true: it is not dropped, and a save of the
 * workflow answers 409 WORKFLOW_NEEDS_CONVERSION until it is converted.
 */
/** The latest run of a rule, as the summary shows it (T064): its status and when it started. */
export type RuleLastRun = { status: workflowV2.RunListStatus; startedAt: Date };

/** A stored run status as the API shows it: a run still in progress is RUNNING. */
export function listStatusOf(status: string): workflowV2.RunListStatus {
  if (status === "PENDING" || status === "RUNNING") return "RUNNING";
  return isRunStatus(status) ? status : "RUNNING";
}

function isRunStatus(value: string): value is workflowV2.RunStatus {
  return (workflowV2.RUN_STATUSES as readonly string[]).includes(value);
}

export type RuleDetail =
  | (workflowV2.RuleInput & {
      id: string;
      needsConversion: false;
      pausedReason: string | null;
      consecutiveFailures: number;
      nextRunAt: Date | null;
      lastRun: RuleLastRun | null;
      summary: string;
    })
  | {
      id: string;
      needsConversion: true;
      isActive: boolean;
      pausedReason: string | null;
      consecutiveFailures: number;
      nextRunAt: Date | null;
      lastRun: RuleLastRun | null;
      summary: string;
    };

export type WorkflowDetail = {
  id: string;
  name: string;
  description: string | null;
  projectId: string | null;
  isActive: boolean;
  version: number;
  owner: { id: string; name: string | null } | null;
  lastEditedBy: { id: string; name: string | null } | null;
  lastEditedAt: Date | null;
  rules: RuleDetail[];
  approval: workflowV2.WorkflowApprovalView;
  /** New addresses to which it sends nothing until the owner or an admin confirms them (spec 088). */
  waitingAddresses: WaitingAddress[];
  permissions: WorkflowPermissions;
};

export type WorkflowSummary = {
  id: string;
  name: string;
  projectId: string | null;
  isActive: boolean;
  owner: { id: string; name: string | null } | null;
  approvalState: workflowV2.WorkflowApprovalState;
  ruleCount: number;
  rulesOn: number;
  lastRunAt: Date | null;
  lastEditedBy: { id: string; name: string | null } | null;
  lastEditedAt: Date | null;
};

type WorkflowRow = Workflow & {
  rules: WorkflowRule[];
  owner: { id: string; name: string | null } | null;
  lastEditedBy: { id: string; name: string | null } | null;
};

// ─── Access ──────────────────────────────────────────────────────────

type Membership = { role: MemberRole; roleId: string | null; administrator: boolean; pending: boolean };

async function membershipOf(prisma: PrismaClient, workspaceId: string, userId: string): Promise<Membership | null> {
  const row = await prisma.workspaceMember.findFirst({
    where: { workspaceId, userId, isActive: true, workspace: { deletedAt: null } },
    select: {
      role: true,
      roleId: true,
      workspaceRole: { select: { name: true, isBuiltIn: true } },
      inviteTokenHash: true,
      user: { select: { clerkId: true } },
    },
  });
  return row === null
    ? null
    : { role: row.role, roleId: row.roleId, administrator: administers(row), pending: isPendingInvite({ inviteTokenHash: row.inviteTokenHash, user: row.user }) };
}

type WorkflowAccess = { workflow: Workflow; role: MemberRole; administrator: boolean };

/** The workflow, when the caller is an active member of its workspace; otherwise null. */
async function workflowAccess(prisma: PrismaClient, workflowId: string, userId: string): Promise<WorkflowAccess | null> {
  const workflow = await prisma.workflow.findUnique({ where: { id: workflowId } });
  if (!workflow) return null;
  const member = await membershipOf(prisma, workflow.workspaceId, userId);
  return member === null ? null : { workflow, role: member.role, administrator: member.administrator };
}

/** The owner is `ownerId`; a workflow saved before the backfill has none, so its creator stands in. */
function ownerOf(workflow: Workflow): string {
  return workflow.ownerId ?? workflow.createdById;
}

async function permissionsFor(prisma: PrismaClient, access: WorkflowAccess, userId: string): Promise<WorkflowPermissions> {
  const isAdmin = access.administrator;
  const isOwner = ownerOf(access.workflow) === userId;
  const canEdit =
    access.role !== "GUEST" &&
    (await hasCapability(prisma, userId, access.workflow.workspaceId, "manage_workflows"));
  return {
    canEdit,
    canDelete: canEdit && (isAdmin || isOwner),
    // Approvals are an administrator's decision (R6), not one of the right "Manage Workflows".
    canApprove: isAdmin,
    canChangeOwner: isAdmin || isOwner,
  };
}

/** The workspace a workflow belongs to, for the capability check on its routes. */
export async function workspaceOfWorkflow(prisma: PrismaClient, workflowId: string): Promise<string | null> {
  const row = await prisma.workflow.findUnique({ where: { id: workflowId }, select: { workspaceId: true } });
  return row?.workspaceId ?? null;
}

// ─── Detail and summary ──────────────────────────────────────────────

function ruleDetail(row: WorkflowRule, lastRun: RuleLastRun | null): RuleDetail {
  const readOnly: RuleDetail = {
    id: row.id,
    needsConversion: true,
    isActive: row.isActive,
    pausedReason: row.pausedReason,
    consecutiveFailures: row.consecutiveFailures,
    nextRunAt: row.nextRunAt,
    lastRun,
    summary: "Saved before the workflow rebuild. Read-only until it is converted.",
  };
  if (row.schemaVersion !== 2) return readOnly;
  // The header values of an http.request step are secrets: a read shows a placeholder in their place (item 10).
  const parsed = workflowV2.RuleInputSchema.safeParse({
    trigger: row.trigger,
    conditions: row.conditions,
    steps: maskHeaderSecrets(row.steps),
    layout: row.layout,
    isActive: row.isActive,
    runOnWorkflowChanges: row.runOnWorkflowChanges,
  });
  if (!parsed.success) return readOnly;
  const input = parsed.data;
  return {
    ...input,
    id: row.id,
    needsConversion: false,
    pausedReason: row.pausedReason,
    consecutiveFailures: row.consecutiveFailures,
    nextRunAt: row.nextRunAt,
    lastRun,
    summary: workflowV2.TRIGGERS[input.trigger.type].describe(input.trigger.config),
  };
}

function detailFrom(
  row: WorkflowRow,
  permissions: WorkflowPermissions,
  lastRuns: ReadonlyMap<string, RuleLastRun>,
): WorkflowDetail {
  const rules: RuleDetail[] = row.rules.map((rule) => ruleDetail(rule, lastRuns.get(rule.id) ?? null));
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    projectId: row.projectId,
    isActive: row.isActive,
    version: row.version,
    owner: row.owner,
    lastEditedBy: row.lastEditedBy,
    lastEditedAt: row.lastEditedAt,
    rules,
    approval: { state: "not_needed", elevatedSteps: [] },
    waitingAddresses: [],
    permissions,
  };
}

const DETAIL_INCLUDE = {
  rules: { orderBy: { sortOrder: "asc" as const } },
  owner: { select: { id: true, name: true } },
  lastEditedBy: { select: { id: true, name: true } },
} satisfies Prisma.WorkflowInclude;

/** The detail a caller may see: NOT_FOUND for a non-member, FORBIDDEN for a guest. */
export async function getWorkflowDetail(
  prisma: PrismaClient,
  workflowId: string,
  userId: string,
): Promise<WorkflowDetail | ServiceFailure> {
  const access = await workflowAccess(prisma, workflowId, userId);
  if (access === null) return { error: "NOT_FOUND", message: "Workflow not found" };
  if (access.role === "GUEST") return { error: "FORBIDDEN", message: "Insufficient permissions" };
  const row = await prisma.workflow.findUnique({ where: { id: workflowId }, include: DETAIL_INCLUDE });
  if (row === null) return { error: "NOT_FOUND", message: "Workflow not found" };
  const lastRuns = await latestRunsByRule(prisma, row.rules.map((rule) => rule.id));
  const detail = detailFrom(row, await permissionsFor(prisma, access, userId), lastRuns);
  const approval = await approvalViewFor(prisma, namedRef(row));
  return { ...detail, approval, waitingAddresses: await waitingAddresses(prisma, { ...row, ownerId: ownerOf(row) }, userId) };
}

/** The workflow fields the approval service reads, from a row that carries the owner's name. */
function namedRef(row: Workflow): NamedWorkflowRef {
  return { id: row.id, workspaceId: row.workspaceId, projectId: row.projectId, ownerId: ownerOf(row), name: row.name };
}

/**
 * The newest run of each rule (T064: the summary's last run). One lookup per rule: a workflow has
 * few rules, and each lookup uses the (ruleId, startedAt) index.
 */
async function latestRunsByRule(prisma: PrismaClient, ruleIds: readonly string[]): Promise<Map<string, RuleLastRun>> {
  const found = await Promise.all(
    ruleIds.map(async (ruleId) => {
      const run = await prisma.workflowRun.findFirst({
        where: { ruleId },
        orderBy: { startedAt: "desc" },
        select: { status: true, startedAt: true },
      });
      return { ruleId, run };
    }),
  );
  const lastRuns = new Map<string, RuleLastRun>();
  for (const { ruleId, run } of found) {
    if (run !== null) lastRuns.set(ruleId, { status: listStatusOf(run.status), startedAt: run.startedAt });
  }
  return lastRuns;
}

/**
 * The workflow for a caller who may view its runs: NOT_FOUND for a non-member, FORBIDDEN for a
 * guest. Runs and the detail share this rule (contracts/api.md "Who": viewer).
 */
export async function workflowForViewer(
  prisma: PrismaClient,
  workflowId: string,
  userId: string,
): Promise<{ workflow: Workflow } | ServiceFailure> {
  const access = await workflowAccess(prisma, workflowId, userId);
  if (access === null) return { error: "NOT_FOUND", message: "Workflow not found" };
  if (access.role === "GUEST") return { error: "FORBIDDEN", message: "Insufficient permissions" };
  return { workflow: access.workflow };
}

// ─── List ────────────────────────────────────────────────────────────

export async function listWorkflows(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  filter: { projectId?: string; q?: string },
): Promise<{ data: WorkflowSummary[] } | ServiceFailure> {
  const member = await membershipOf(prisma, workspaceId, userId);
  if (member === null) return { error: "FORBIDDEN", message: "Not a workspace member" };
  if (member.role === "GUEST") return { error: "FORBIDDEN", message: "Insufficient permissions" };

  // A closed project has no workflows to show, like a missing one. In the whole list a workflow of a closed project
  // stays: its row holds the project's id and no name.
  if (filter.projectId !== undefined) {
    const access = await getProjectAccess(prisma, userId, workspaceId);
    if (!canOpen(access, { projectId: filter.projectId })) return { data: [] };
  }

  const where: Prisma.WorkflowWhereInput = { workspaceId };
  if (filter.projectId !== undefined) where.projectId = filter.projectId;
  if (filter.q !== undefined && filter.q !== "") {
    where.name = { contains: filter.q, mode: "insensitive" };
  }
  const rows = await prisma.workflow.findMany({
    where,
    orderBy: { createdAt: "desc" },
    include: {
      rules: { select: { isActive: true } },
      owner: { select: { id: true, name: true } },
      lastEditedBy: { select: { id: true, name: true } },
    },
  });

  const waiting = await pendingWorkflowIds(prisma, rows.map((row) => row.id));
  return {
    data: rows.map((row) => ({
      id: row.id,
      name: row.name,
      projectId: row.projectId,
      isActive: row.isActive,
      owner: row.owner,
      approvalState: waiting.has(row.id) ? "pending" : "not_needed",
      ruleCount: row.rules.length,
      rulesOn: row.rules.filter((rule) => rule.isActive).length,
      lastRunAt: row.lastRunAt,
      lastEditedBy: row.lastEditedBy,
      lastEditedAt: row.lastEditedAt,
    })),
  };
}

// ─── Create, patch, delete ───────────────────────────────────────────

export async function createWorkflow(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  body: { name: string; description?: string; projectId?: string | null; recipe?: { key: string; inputs: Record<string, unknown> } },
  senderSocketId?: string,
): Promise<WorkflowDetail | ServiceFailure> {
  const member = await membershipOf(prisma, workspaceId, userId);
  if (member === null) return { error: "FORBIDDEN", message: "Not a workspace member" };
  if (member.role === "GUEST") return { error: "FORBIDDEN", message: "Insufficient permissions" };
  // A recipe's settings are checked before anything is written (T110).
  let recipe: RecipeDefinition | null = null;
  if (body.recipe !== undefined) {
    const found = recipeNamed(body.recipe.key);
    if (found === undefined) return { error: "VALIDATION", message: "There is no recipe with that key" };
    const built = found.build(body.recipe.inputs);
    if (!built.ok) return { error: "VALIDATION", message: built.problem };
    recipe = built.definition;
  }
  const projectId = recipe?.projectId ?? body.projectId ?? null;
  if (projectId !== null) {
    const opened = await openProject(prisma, projectId, userId, "take_part");
    if ("error" in opened) return opened;
    if (opened.project.workspaceId !== workspaceId) return { error: "NOT_FOUND", message: "Project not found" };
  }

  // No workflow-count limit (contracts/api.md). Always created off.
  const created = await prisma.workflow.create({
    data: {
      workspaceId,
      name: body.name,
      description: body.description,
      projectId,
      isActive: false,
      createdById: userId,
      ownerId: userId,
      lastEditedById: userId,
      lastEditedAt: new Date(),
    },
  });
  if (recipe !== null) {
    // The recipe's rule goes through the normal save path: references, placeholders, authority and approval are
    // checked there. A refused save takes the empty workflow back out, so a failed recipe leaves nothing behind.
    // The core save, not the emitting one: the create below is the change, and it emits once (T125).
    const saved = await saveDefinitionCore(prisma, {
      workflowId: created.id,
      save: {
        version: created.version,
        name: body.name,
        description: body.description,
        projectId,
        rules: recipe.rules,
      },
      actorId: userId,
    });
    if (!saved.ok) {
      await prisma.workflow.delete({ where: { id: created.id } });
      return saved.code === "PLAN_LIMIT_EXCEEDED"
        ? { error: "PLAN_LIMIT_EXCEEDED", message: saved.message, details: saved.details }
        : { error: "VALIDATION", message: saved.message, details: saved.details };
    }
  }
  publishWorkflowUpdated(workspaceId, created.id, senderSocketId);
  return getWorkflowDetail(prisma, created.id, userId);
}

/** The recipes the dialog offers. A non-member is refused, and so is a guest (as the list of workflows). */
export async function listRecipes(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
): Promise<{ data: workflowV2.WorkflowRecipeView[] } | ServiceFailure> {
  const member = await membershipOf(prisma, workspaceId, userId);
  if (member === null) return { error: "FORBIDDEN", message: "Not a workspace member" };
  if (member.role === "GUEST") return { error: "FORBIDDEN", message: "Insufficient permissions" };
  return { data: recipeViews() };
}

/** The copy's name when none is given: "Copy of ‹name›", cut to the name's length limit. */
function copyNameOf(name: string): string {
  return `Copy of ${name}`.slice(0, workflowV2.MAX_WORKFLOW_NAME);
}

/** A value as a Json column takes it. The rule parts are JSON that the save schema has already parsed. */
function toJson(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}

/**
 * Copies a workflow (FR-044, T111). The copy starts turned off and belongs to the caller, in the same project. Its
 * rules are new rows (new ids); runs and history are not copied. Its approval state is worked out as for a save
 * (requestOrClear), so a copy that needs an admin's decision asks for one before it can be turned on.
 */
export async function duplicateWorkflow(
  prisma: PrismaClient,
  workflowId: string,
  userId: string,
  input: { name?: string },
  senderSocketId?: string,
): Promise<WorkflowDetail | ServiceFailure> {
  const editable = await editableWorkflow(prisma, workflowId, userId);
  if (!("workflow" in editable)) return editable;
  const source = editable.workflow;

  const rows = await prisma.workflowRule.findMany({
    where: { workflowId },
    orderBy: [{ sortOrder: "asc" }, { id: "asc" }],
    select: { id: true, trigger: true, conditions: true, steps: true, layout: true, isActive: true, runOnWorkflowChanges: true, schemaVersion: true },
  });
  // A rule saved before the rebuild is not copied: it needs converting first, as a save of it does.
  const rules = rows.some((row) => row.schemaVersion !== 2) ? null : parseRuleRows(rows);
  if (rules === null) {
    return { error: "WORKFLOW_NEEDS_CONVERSION", message: "A rule of this workflow needs converting before it can be copied" };
  }
  const closed = await closedReference(prisma, {
    workspaceId: source.workspaceId,
    projectId: source.projectId,
    ownerId: userId,
    saverId: userId,
    rules,
  });
  if (closed !== null) return { error: "VALIDATION", message: describeProblem(closed.problem), details: closed.problem };

  const now = new Date();
  const copy = await prisma.$transaction(async (tx) => {
    const created = await tx.workflow.create({
      data: {
        workspaceId: source.workspaceId,
        name: input.name ?? copyNameOf(source.name),
        description: source.description,
        projectId: source.projectId,
        isActive: false,
        createdById: userId,
        ownerId: userId,
        lastEditedById: userId,
        lastEditedAt: now,
        // An address that waits for the owner waits in the copy, too.
        heldEndpointIds: source.heldEndpointIds,
      },
    });
    const copiedRules: workflowV2.RuleInput[] = [];
    for (const [index, rule] of rules.entries()) {
      const row = await tx.workflowRule.create({
        data: {
          workflowId: created.id,
          sortOrder: index,
          triggerType: rule.trigger.type,
          trigger: toJson(rule.trigger),
          conditions: toJson(rule.conditions),
          steps: toJson(rule.steps),
          layout: toJson(rule.layout),
          isActive: rule.isActive,
          runOnWorkflowChanges: rule.runOnWorkflowChanges,
          schemaVersion: 2,
          pausedReason: null,
          consecutiveFailures: 0,
          nextRunAt: null,
          turnedOnAt: rule.isActive ? new Date() : null,
        },
        select: { id: true },
      });
      copiedRules.push({ ...rule, id: row.id });
    }
    const named: NamedWorkflowRef = {
      id: created.id,
      workspaceId: created.workspaceId,
      projectId: created.projectId,
      ownerId: userId,
      name: created.name,
    };
    const analysis = await analyseSavedRules(prisma, named, copiedRules, userId);
    const notices = await requestOrClear(tx, {
      workflow: named,
      rules: copiedRules,
      saverId: userId,
      analysis,
      replaced: null,
    });
    return { id: created.id, notices };
  });
  await sendNotices(prisma, copy.notices);
  publishWorkflowUpdated(source.workspaceId, copy.id, senderSocketId);
  return getWorkflowDetail(prisma, copy.id, userId);
}

export type WorkflowPatch = {
  name?: string;
  description?: string | null;
  isActive?: boolean;
  ownerId?: string;
};

export async function updateWorkflow(
  prisma: PrismaClient,
  workflowId: string,
  userId: string,
  patch: WorkflowPatch,
  senderSocketId?: string,
): Promise<WorkflowDetail | ServiceFailure> {
  const access = await workflowAccess(prisma, workflowId, userId);
  if (access === null) return { error: "NOT_FOUND", message: "Workflow not found" };
  if (access.role === "GUEST") return { error: "FORBIDDEN", message: "Insufficient permissions" };
  const permissions = await permissionsFor(prisma, access, userId);
  if (!permissions.canEdit) return { error: "FORBIDDEN", message: "Insufficient permissions" };

  const data: Prisma.WorkflowUncheckedUpdateInput = {};
  if (patch.name !== undefined) data.name = patch.name;
  if (patch.description !== undefined) data.description = patch.description;
  if (patch.isActive !== undefined) data.isActive = patch.isActive;
  if (patch.ownerId !== undefined && patch.ownerId !== ownerOf(access.workflow)) {
    if (!permissions.canChangeOwner) {
      return { error: "FORBIDDEN", message: "Only an admin or the owner can change the owner" };
    }
    const newOwner = await membershipOf(prisma, access.workflow.workspaceId, patch.ownerId);
    if (newOwner === null || newOwner.role === "GUEST") {
      return { error: "VALIDATION", message: "The new owner must be an active member who is not a guest" };
    }
    // An invitee nobody has accepted is not a person a workflow can belong to (fix round 32d, item 6).
    if (newOwner.pending) {
      return { error: "VALIDATION", message: "The new owner must have accepted the workspace invitation" };
    }
    // A workflow acts with the rights of its owner, so nobody gives it more than their own (spec 088).
    const stronger = await refuseStrongerPerson(
      prisma,
      { workspaceId: access.workflow.workspaceId, actorId: userId },
      { role: newOwner.role, roleId: newOwner.roleId, userId: patch.ownerId },
    );
    if (stronger) return { error: "FORBIDDEN", message: stronger.message };
    const { workspaceId, projectId } = access.workflow;
    const rules = (await storedRules(prisma, workflowId)) ?? [];
    const closed = await closedReference(prisma, { workspaceId, projectId, ownerId: patch.ownerId, saverId: userId, rules });
    if (closed !== null) {
      const message = closed.to === "owner" ? "The new owner cannot open a project or page this workflow names" : describeProblem(closed.problem);
      return { error: "VALIDATION", message, details: closed.problem };
    }
    data.ownerId = patch.ownerId;
  }

  // Switched on from off: a definition with elevated steps that was never approved stays off (APPROVAL_REQUIRED,
  // contracts/api.md), and the rules it turns on count against the plan's allowance (T106).
  if (patch.isActive === true && !access.workflow.isActive) {
    // A workflow with no rules has nothing to approve and nothing to run: it switches on (080 walk D2).
    const ruleCount = await prisma.workflowRule.count({ where: { workflowId } });
    if (ruleCount > 0 && (await runnableDefinition(prisma, access.workflow)) === null) {
      return {
        error: "APPROVAL_REQUIRED",
        message: "This workflow has steps that need an admin's approval before it can be turned on",
      };
    }
    const adding = await prisma.workflowRule.count({
      where: { workflowId, isActive: true, pausedReason: null },
    });
    if (adding > 0) {
      const gate = await assertCanTurnOnRules(prisma, { workspaceId: access.workflow.workspaceId, adding });
      if (!gate.ok) return { error: "PLAN_LIMIT_EXCEEDED", message: gate.error.message, details: gate.error.details };
    }
  }

  if (Object.keys(data).length > 0) {
    // A change of the header moves the version too, so a definition save made before it
    // answers 409 instead of silently undoing it.
    data.version = { increment: 1 };
    // A new owner has other rights, and the hash covers the owner: the approval state is worked out again (T103). The
    // review is read first (the analysis needs the outer client) and written in the same transaction as the owner, so
    // the owner and the approval state commit together (fix round 32d, item 3). No version is kept for a new owner: a
    // version approved for the previous owner does not run under this one (ruling 4).
    const review =
      data.ownerId === undefined ? null : await readDefinitionReview(prisma, { workflowId, saverId: userId, ownerId: patch.ownerId });
    // Switched on here: its rules count as turned on from now, so a later downgrade pauses the most recent (fix round 30a, I6).
    const switchedOn = patch.isActive === true && !access.workflow.isActive;
    const notices = await prisma.$transaction(async (tx) => {
      await tx.workflow.update({ where: { id: workflowId }, data });
      if (switchedOn) await markWorkflowTurnedOn(tx, workflowId, new Date());
      if (review === null) return [];
      return requestOrClear(tx, { ...review, replaced: null });
    });
    await sendNotices(prisma, notices);
    // Switched off: its waiting runs are cancelled now, with the reason (T121). A resume would stop them too, but later.
    if (patch.isActive === false && access.workflow.isActive) {
      await cancelWaitingRuns(prisma, { workflowId }, WORKFLOW_OFF);
    }
    // Switched on: its schedules run from their next occurrence, not from one left over from before (T058).
    if (patch.isActive === true) await refreshScheduledRuns(prisma, workflowId, new Date());
    publishWorkflowUpdated(access.workflow.workspaceId, workflowId, senderSocketId);
    fireAndForget(
      recordSnapshot(prisma, { entityType: "WORKFLOW", entityId: workflowId, source: "USER", authorId: userId }),
      "workflow:snapshot",
    );
  }
  return getWorkflowDetail(prisma, workflowId, userId);
}

export async function deleteWorkflow(
  prisma: PrismaClient,
  workflowId: string,
  userId: string,
  senderSocketId?: string,
): Promise<{ data: { deleted: true } } | ServiceFailure> {
  const access = await workflowAccess(prisma, workflowId, userId);
  if (access === null) return { error: "NOT_FOUND", message: "Workflow not found" };
  const permissions = await permissionsFor(prisma, access, userId);
  if (!permissions.canDelete) {
    return { error: "FORBIDDEN", message: "Only an admin or the owner can delete this workflow" };
  }
  await prisma.workflow.delete({ where: { id: workflowId } });
  publishWorkflowUpdated(access.workflow.workspaceId, workflowId, senderSocketId);
  return { data: { deleted: true } };
}

// ─── Definition save ─────────────────────────────────────────────────

/**
 * Saves a whole definition in one transaction, then records a forced snapshot of
 * the saved state. The caller has checked the caller's rights (see the route).
 */
/** The problem a save's authority check names: the rule and step, with the reason. */
function authorityProblem(
  rules: readonly { id: string }[],
  step: workflowV2.ElevatedStep,
  problem: string,
): DefinitionProblem {
  const ruleIndex = rules.findIndex((rule) => rule.id === step.ruleId);
  return { ruleIndex: ruleIndex === -1 ? null : ruleIndex, ruleId: step.ruleId, stepId: step.stepId, field: "action", problem };
}

/**
 * The boundary problem of a save (spec 080, R6, I1), or null. The owner's and the saver's rights are read here, on
 * the outer client, before the save's transaction opens (fix round 24d): a large save must not reach the
 * interactive transaction's timeout while it reads them. Only a boundary refusal stops the save: the target is
 * outside the workspace, or the owner cannot see the project. A capability refusal does not stop it: the step
 * becomes elevated and the save waits for an admin's approval (requestOrClear, T100). In a rule the save leaves as it
 * is only the owner is asked, as for its references (keptRules).
 */
async function saveBoundaryProblem(
  prisma: PrismaClient,
  input: DefinitionWriteInput,
  save: { projectId?: string | null; rules: Parameters<SaveAuthorityCheck>[0] },
): Promise<DefinitionProblem | null> {
  const workflow = await prisma.workflow.findUnique({
    where: { id: input.workflowId },
    select: { id: true, workspaceId: true, projectId: true, ownerId: true },
  });
  // A workflow that is not there is refused by the write itself.
  if (workflow === null) return null;

  // A rule new in this save has no id yet: name it by its place, so the problem points at it.
  const named = save.rules.map((rule, index) => ({ ...rule, id: rule.id ?? `new-${index}` }));
  const kept = await keptRules(prisma, workflow, save);
  const changed = await analyseDefinition(prisma, workflow, { rules: named.filter((_, index) => !kept.has(index)) }, input.actorId);
  const asBefore = await analyseDefinition(prisma, workflow, { rules: named.filter((_, index) => kept.has(index)) });
  const boundary = changed.boundary[0] ?? asBefore.boundary[0];
  return boundary === undefined ? null : authorityProblem(named, boundary, boundary.reason);
}

/**
 * The turned-on-rules refusal of a save (R11, T106): a save of an active workflow that turns on more rules than the
 * plan's allowance answers PLAN_LIMIT_EXCEEDED, and nothing is saved. Null when the save is within the allowance.
 * A rule a plan pause or a failure has paused stays paused through the save, so it is not newly turned on (fix round
 * 30a, I5); the arithmetic is turnedOnAdding in usage.service.ts.
 */
async function turnedOnRefusal(
  prisma: PrismaClient,
  workflowId: string,
  rules: Parameters<SaveAuthorityCheck>[0],
): Promise<DefinitionWriteResult | null> {
  const workflow = await prisma.workflow.findUnique({ where: { id: workflowId }, select: { isActive: true } });
  if (workflow === null) return null;
  // A save never switches the workflow on or off: it stays as it is.
  const refusal = await definitionTurnOnRefusal(prisma, {
    workflowId,
    rules,
    wasActive: workflow.isActive,
    willBeActive: workflow.isActive,
  });
  if (refusal === null) return null;
  return { ok: false, code: "PLAN_LIMIT_EXCEEDED", message: refusal.message, details: refusal.details };
}

/**
 * Saves a definition and, once it has committed, tells the workspace (`workflow:updated`, T125). A caller that is
 * itself a change (workflow create with a recipe) uses saveDefinitionCore and emits its own event.
 */
export async function saveWorkflowDefinition(
  prisma: PrismaClient,
  input: DefinitionWriteInput & { senderSocketId?: string },
): Promise<DefinitionWriteResult> {
  const { senderSocketId, ...write } = input;
  const result = await saveDefinitionCore(prisma, write);
  if (result.ok) {
    const workspaceId = await workspaceOfWorkflow(prisma, input.workflowId);
    if (workspaceId !== null) publishWorkflowUpdated(workspaceId, input.workflowId, senderSocketId);
  }
  return result;
}

async function saveDefinitionCore(prisma: PrismaClient, input: DefinitionWriteInput): Promise<DefinitionWriteResult> {
  // The rights are read before the transaction opens. A save that does not parse has no rules to check: the
  // write refuses it with its shape problem. The version guard still runs first inside the transaction, so a
  // stale save reports its conflict whatever the rights say.
  const parsed = workflowV2.WorkflowDefinitionSaveSchema.safeParse(input.save);
  const boundary = parsed.success ? await saveBoundaryProblem(prisma, input, parsed.data) : null;
  const plan = parsed.success ? await turnedOnRefusal(prisma, input.workflowId, parsed.data.rules) : null;
  if (plan !== null) return plan;

  // The version the save replaces is read before the write: the write has already replaced its rows by the time the
  // approval is made (ruling b).
  const replaced = await replacedVersionOf(prisma, input.workflowId);

  // The approval of the saved definition is made inside the transaction, with the rows as written; its notices go
  // out only once the save has committed.
  const notices: ApprovalNotice[] = [];
  const result = await prisma.$transaction((tx) =>
    writeWorkflowDefinition(tx, {
      ...input,
      authorityCheck: async () => boundary,
      afterPersist: async (db, saved) => {
        const rules = parseRuleRows(saved.rules);
        if (rules === null) return;
        const workflow = namedRef(saved);
        const analysis = await analyseSavedRules(prisma, workflow, rules, input.actorId);
        notices.push(
          ...(await requestOrClear(db, { workflow, rules, saverId: input.actorId, analysis, replaced })),
        );
      },
    }),
  );
  if (result.ok) {
    await sendNotices(prisma, notices);
    try {
      await recordSnapshot(prisma, {
        entityType: "WORKFLOW",
        entityId: input.workflowId,
        source: "USER",
        authorId: input.actorId,
        force: true,
      });
    } catch (err) {
      // The save is committed. A failed snapshot is a gap in the history, not a failed request.
      reportError(err, { tags: { area: "workflow.snapshot" }, extra: { workflowId: input.workflowId } });
    }
  }
  return result;
}

/** The stored version a save or an owner change is about to replace, read on the outer client; null if none. */
async function replacedVersionOf(prisma: PrismaClient, workflowId: string): Promise<StoredVersion | null> {
  const workflow = await prisma.workflow.findUnique({
    where: { id: workflowId },
    select: { id: true, workspaceId: true, projectId: true, ownerId: true },
  });
  if (workflow === null) return null;
  return currentDefinitionOf(prisma, workflow);
}

/** The caller's workflow may be edited only by an editor (the route checks it; so does this). */
export async function editableWorkflow(
  prisma: PrismaClient,
  workflowId: string,
  userId: string,
): Promise<{ workflow: Workflow } | ServiceFailure> {
  const access = await workflowAccess(prisma, workflowId, userId);
  if (access === null) return { error: "NOT_FOUND", message: "Workflow not found" };
  if (access.role === "GUEST") return { error: "FORBIDDEN", message: "Insufficient permissions" };
  if (!(await permissionsFor(prisma, access, userId)).canEdit) {
    return { error: "FORBIDDEN", message: "Insufficient permissions" };
  }
  return { workflow: access.workflow };
}

// ─── Rule state ──────────────────────────────────────────────────────

export async function setRuleState(
  prisma: PrismaClient,
  workflowId: string,
  ruleId: string,
  userId: string,
  isActive: boolean,
  senderSocketId?: string,
): Promise<{ data: { ruleId: string; isActive: boolean; pausedReason: string | null; version: number } } | ServiceFailure> {
  const editable = await editableWorkflow(prisma, workflowId, userId);
  if (!("workflow" in editable)) return editable;

  const now = new Date();
  // A schedule switched on runs from its next occurrence, not from one left over from before (T058).
  const current = await prisma.workflowRule.findFirst({
    where: { id: ruleId, workflowId },
    select: { trigger: true, isActive: true, pausedReason: true },
  });
  if (current === null) return { error: "NOT_FOUND", message: "Rule not found" };
  // Turning on a rule that is off or paused takes one place from the plan's turned-on allowance (T106). Under an off
  // workflow the rule is on but does not run, and the allowance counts only rules of an on workflow (fix round 30a, I5).
  const alreadyOn = current.isActive && current.pausedReason === null;
  if (isActive && !alreadyOn && editable.workflow.isActive) {
    const gate = await assertCanTurnOnRules(prisma, { workspaceId: editable.workflow.workspaceId, adding: 1 });
    if (!gate.ok) return { error: "PLAN_LIMIT_EXCEEDED", message: gate.error.message, details: gate.error.details };
  }

  // The switch changes the hash (isActive is part of it), so the definition it makes is reviewed with the switcher as
  // the saver, in the same transaction as the switch (fix round 32d, item 2). The review's analysis reads only and needs
  // the outer client, so it is read before the transaction opens; the rules are read again inside it, after the switch.
  const named = namedRef(editable.workflow);
  const review = await readDefinitionReview(prisma, { workflowId, saverId: userId });
  const replaced = await replacedVersionOf(prisma, workflowId);

  const outcome = await prisma.$transaction(async (tx) => {
    // updateMany, not update: a rule deleted since the check above answers 404, not 500.
    // Switched on, the failure count starts again: one failure after the switch must not pause it at once (R13).
    const changed = await tx.workflowRule.updateMany({
      where: { id: ruleId, workflowId },
      // A rule turned on from off or from paused is turned on now (fix round 30a, I6); a rule already on keeps its time.
      data: isActive
        ? {
            isActive,
            pausedReason: null,
            consecutiveFailures: 0,
            nextRunAt: nextScheduledRunFor(current.trigger, now),
            ...(alreadyOn ? {} : { turnedOnAt: now }),
          }
        : { isActive },
    });
    if (changed.count !== 1) return null;
    const updated = await tx.workflowRule.findUnique({
      where: { id: ruleId },
      select: { id: true, isActive: true, pausedReason: true },
    });
    if (updated === null) return null;
    // A state change is part of the definition, so it moves the version: a save
    // made from the old state then answers 409 instead of overwriting it.
    // The version comes back with the answer, so the editor can tell its own switch from a change by someone else.
    const bumped = await tx.workflow.update({
      where: { id: workflowId },
      data: { version: { increment: 1 }, lastEditedById: userId, lastEditedAt: new Date() },
      select: { version: true },
    });
    let notices: ApprovalNotice[] = [];
    if (review !== null) {
      const rules = await storedRules(tx, workflowId);
      // A stored rule that does not parse cannot be reviewed: the switch is refused rather than run unreviewed.
      if (rules === null) throw new Error(`Workflow ${workflowId} has a stored rule that does not parse`);
      notices = await requestOrClear(tx, { workflow: named, rules, saverId: userId, analysis: review.analysis, replaced });
    }
    return { updated, bumped, notices };
  });
  if (outcome === null) return { error: "NOT_FOUND", message: "Rule not found" };
  // Switched off: the rule's waiting runs are cancelled now, with the reason (T121).
  if (!isActive) await cancelWaitingRuns(prisma, { ruleId }, RULE_OFF);
  await sendNotices(prisma, outcome.notices);
  publishWorkflowUpdated(editable.workflow.workspaceId, workflowId, senderSocketId);
  fireAndForget(
    recordSnapshot(prisma, { entityType: "WORKFLOW", entityId: workflowId, source: "USER", authorId: userId }),
    "workflow:snapshot",
  );
  return {
    data: {
      ruleId: outcome.updated.id,
      isActive: outcome.updated.isActive,
      pausedReason: outcome.updated.pausedReason,
      version: outcome.bumped.version,
    },
  };
}

