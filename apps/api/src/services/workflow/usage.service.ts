// Plan allowances for workflows (spec 080, R11, FR-046 Plan restrictions).
//
// Two allowances, both read from the company's plan limits:
//   - turned-on rules (`maxActiveWorkflowRules`): checked when a rule or workflow is turned on, and
//     when a downgrade lowers it below the count (applyTurnedOnRulesAllowance pauses the newest).
//   - runs a month (`maxWorkflowRunsPerMonth`): counted in `WorkflowUsage` (one row per company and
//     UTC month) when a run starts acting. Enforce mode refuses the run once the allowance is used up.
//
// Report mode (BILLING_ENFORCEMENT unset or "report") never refuses or pauses anything; it writes a
// `limit.would_block` audit entry instead, the same as the other plan limits.

import { Prisma, type PrismaClient } from "@prisma/client";
import { workflowV2 } from "@axon/shared-types";
import type { DetailedError } from "../../lib/service-result.js";
import { appUrl } from "../../lib/public-urls.js";
import {
  assertCanCreate,
  countActiveWorkflowRules,
  countWorkflowRunsInPeriod,
  enforcementMode,
  getCompanyWorkspaceIds,
  getEntitlements,
  turnedOnRuleWhere,
} from "../../edition/entitlements.js";
import { recordBillingAudit } from "../../edition/entitlements.js";
import { dispatchNotification } from "../notification-dispatcher.service.js";
import { workflowUsagePeriod } from "./usage-period.js";
import { publishWorkflowUpdated } from "./socket-emit.js";

/** The share of the monthly allowance at which the first notice goes out (R11). */
const WARN_SHARE = 0.8;

export type RunStartDecision =
  | { allowed: true }
  | { allowed: false; message: string; upgradeUrl: string };

export type WorkflowUsageView = workflowV2.WorkflowUsageView;

export type WorkflowUsageFailure = { error: "FORBIDDEN"; message: string };

/** "/companies/<slug>/settings/billing" (the path the refusal details carry, as the other limits do). */
async function billingPath(prisma: PrismaClient, companyId: string): Promise<string> {
  const company = await prisma.company.findUnique({ where: { id: companyId }, select: { slug: true } });
  return company?.slug ? `/companies/${company.slug}/settings/billing` : `/companies/${companyId}/settings/billing`;
}

/** The same path as an absolute link, for the notices (plan-pause.service uses the same base). */
function absoluteAppUrl(path: string): string {
  const base = appUrl();
  return `${base}${path.startsWith("/") ? path : `/${path}`}`;
}

// ─── Monthly runs ────────────────────────────────────────────────────

/**
 * Enforce mode with an allowance: adds one run only while the month is below the allowance, in one
 * statement, so two workers cannot both take the last run. Null when the allowance is used up.
 */
async function incrementWithinAllowance(
  prisma: Prisma.TransactionClient,
  companyId: string,
  period: string,
  allowance: number,
): Promise<number | null> {
  if (allowance < 1) return null;
  const rows = await prisma.$queryRaw<Array<{ runs: number }>>`
    INSERT INTO "WorkflowUsage" ("companyId", "period", "runs")
    VALUES (${companyId}, ${period}, 1)
    ON CONFLICT ("companyId", "period")
    DO UPDATE SET "runs" = "WorkflowUsage"."runs" + 1
    WHERE "WorkflowUsage"."runs" < ${allowance}
    RETURNING "runs"`;
  return rows[0]?.runs ?? null;
}

/** Report mode, or no allowance: adds one run and returns the month's count. */
async function incrementUnconditionally(
  prisma: Prisma.TransactionClient,
  companyId: string,
  period: string,
): Promise<number> {
  const rows = await prisma.$queryRaw<Array<{ runs: number }>>`
    INSERT INTO "WorkflowUsage" ("companyId", "period", "runs")
    VALUES (${companyId}, ${period}, 1)
    ON CONFLICT ("companyId", "period")
    DO UPDATE SET "runs" = "WorkflowUsage"."runs" + 1
    RETURNING "runs"`;
  return rows[0]?.runs ?? 0;
}

/**
 * The step-effect id that marks a run as counted (fix round 30a, I3). A real step never has this id.
 * The marker is a `WorkflowStepEffect` row, unique on (runId, stepId), written in the same transaction as the
 * increment: a run is counted once, whichever attempt gets there first.
 */
const USAGE_MARKER_STEP = "__usage";

type CountOutcome =
  | { kind: "counted"; runs: number }
  | { kind: "already"; runs: number }
  | { kind: "refused" };

/**
 * Counts one run, once. A run whose marker exists is already counted (the first attempt got that far): nothing is
 * added. Otherwise the increment (within the allowance in enforce mode) and the marker are written together, so a
 * failure between them is impossible and a run whose first attempt died before this point is counted on the retry.
 */
async function countRunOnce(
  tx: Prisma.TransactionClient,
  input: { companyId: string; period: string; runId: string; allowance: number | null; enforced: boolean },
): Promise<CountOutcome> {
  const { companyId, period, runId, allowance, enforced } = input;
  const marked = await tx.workflowStepEffect.findUnique({
    where: { runId_stepId: { runId, stepId: USAGE_MARKER_STEP } },
    select: { id: true },
  });
  if (marked !== null) {
    const row = await tx.workflowUsage.findUnique({
      where: { companyId_period: { companyId, period } },
      select: { runs: true },
    });
    return { kind: "already", runs: row?.runs ?? 0 };
  }
  const runs =
    enforced && allowance !== null
      ? await incrementWithinAllowance(tx, companyId, period, allowance)
      : await incrementUnconditionally(tx, companyId, period);
  if (runs === null) return { kind: "refused" };
  await tx.workflowStepEffect.create({
    data: { runId, stepId: USAGE_MARKER_STEP, itemKind: "usage", itemId: runId },
  });
  return { kind: "counted", runs };
}

/** The unique key of the marker refused this attempt: another attempt of the same run counted it first. */
function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

/**
 * A run is about to start acting (spec 080, R11). The runner asks at the run's first action step (fix round 30c, I3),
 * so a run that ends before any action is never counted: a not-matched evaluation, a test run, or a wait cancelled
 * before it resumed. Enforce mode at the allowance answers `{ allowed: false }`: the caller records PAUSED_PLAN and
 * does not act. Report mode always allows, and writes one `limit.would_block` when the month first goes past the allowance.
 *
 * Safe to call on every attempt and on every resume: a run counts once, the first time this is called for it
 * (see countRunOnce).
 */
export async function recordRunStart(
  prisma: PrismaClient,
  input: { workspaceId: string; runId: string },
): Promise<RunStartDecision> {
  const workspace = await prisma.workspace.findUnique({
    where: { id: input.workspaceId },
    select: { companyId: true },
  });
  if (!workspace) throw new Error(`Workspace ${input.workspaceId} not found`);
  const companyId = workspace.companyId;

  const entitlements = await getEntitlements(prisma, { companyId });
  const allowance = entitlements.limits.maxWorkflowRunsPerMonth ?? null;
  const period = workflowUsagePeriod();
  const enforced = enforcementMode() === "enforce" && allowance !== null;

  let outcome: CountOutcome;
  try {
    outcome = await prisma.$transaction((tx) =>
      countRunOnce(tx, { companyId, period, runId: input.runId, allowance, enforced }),
    );
  } catch (err) {
    // A concurrent attempt of the same run committed its marker first: that attempt counted it.
    if (isUniqueViolation(err)) return { allowed: true };
    throw err;
  }

  if (outcome.kind === "refused") {
    // The plan's display name ("Free"), as the other plan-limit messages show it (080 walk W12).
    const plan = await prisma.billingPlan.findUnique({ where: { key: entitlements.planKey }, select: { name: true } });
    const planName = plan?.name ?? entitlements.planKey;
    return {
      allowed: false,
      message: `Your ${planName} plan allows ${allowance} workflow runs a month, and this month's are used up. The run is recorded as paused by plan.`,
      upgradeUrl: await billingPath(prisma, companyId),
    };
  }
  if (allowance !== null) {
    if (outcome.kind === "counted" && !enforced && outcome.runs === allowance + 1) {
      await recordBillingAudit(prisma, {
        companyId,
        actorType: "SYSTEM",
        action: "limit.would_block",
        after: { resource: "workflowRunsPerMonth", period, current: outcome.runs, limit: allowance, runId: input.runId },
      });
    }
    await sendUsageNotices(prisma, { companyId, period, runs: outcome.runs, allowance, runId: input.runId });
  }
  return { allowed: true };
}

// ─── Notices (once per period) ───────────────────────────────────────

/**
 * Claims the 80% notice for the month: true for the one caller that flips the timestamp, so the
 * notice goes out once per period even with concurrent runs.
 */
async function claimNotice80(prisma: PrismaClient, companyId: string, period: string): Promise<boolean> {
  const res = await prisma.workflowUsage.updateMany({
    where: { companyId, period, notified80At: null },
    data: { notified80At: new Date() },
  });
  return res.count === 1;
}

async function claimNotice100(prisma: PrismaClient, companyId: string, period: string): Promise<boolean> {
  const res = await prisma.workflowUsage.updateMany({
    where: { companyId, period, notified100At: null },
    data: { notified100At: new Date() },
  });
  return res.count === 1;
}

async function sendUsageNotices(
  prisma: PrismaClient,
  input: { companyId: string; period: string; runs: number; allowance: number; runId: string },
): Promise<void> {
  const { companyId, period, runs, allowance, runId } = input;
  if (runs >= Math.ceil(allowance * WARN_SHARE) && (await claimNotice80(prisma, companyId, period))) {
    await notifyUsage(prisma, { companyId, period, runs, allowance, runId, level: 80 });
  }
  if (runs >= allowance && (await claimNotice100(prisma, companyId, period))) {
    await notifyUsage(prisma, { companyId, period, runs, allowance, runId, level: 100 });
  }
}

/**
 * The 80% / 100% notice (`workflow.usage_80` / `workflow.usage_100`) to the company's active owners
 * and admins, and to the owner of the workflow whose run reached the line. Never throws: a notice
 * must not fail the run that triggered it.
 */
async function notifyUsage(
  prisma: PrismaClient,
  input: { companyId: string; period: string; runs: number; allowance: number; runId: string; level: 80 | 100 },
): Promise<void> {
  try {
    const company = await prisma.company.findUnique({
      where: { id: input.companyId },
      select: { name: true, slug: true },
    });
    const admins = await prisma.companyMember.findMany({
      where: {
        companyId: input.companyId,
        role: { in: ["OWNER", "ADMIN"] },
        isActive: true,
        archivedAt: null,
        user: { deletedAt: null, isDemoUser: false },
      },
      select: { userId: true },
    });
    const run = await prisma.workflowRun.findUnique({
      where: { id: input.runId },
      select: { workflow: { select: { ownerId: true } } },
    });
    const recipients = new Set(admins.map((a) => a.userId));
    if (run?.workflow.ownerId) recipients.add(run.workflow.ownerId);

    const link = absoluteAppUrl(await billingPath(prisma, input.companyId));
    const companyName = company?.name ?? "Your company";
    const title =
      input.level === 80 ? "Workflow runs at 80% of this month's allowance" : "Workflow runs used up for this month";
    const body =
      input.level === 80
        ? `${companyName} has used ${input.runs} of ${input.allowance} workflow runs this month. Runs stop when the allowance is used up. Plan and billing: ${link}`
        : `${companyName} has used all ${input.allowance} workflow runs for this month. Further runs are recorded as paused by plan until the month resets or the plan allows more. Plan and billing: ${link}`;

    for (const userId of recipients) {
      try {
        await dispatchNotification(prisma, {
          typeKey: input.level === 80 ? "workflow.usage_80" : "workflow.usage_100",
          userId,
          workspaceId: null,
          about: null,
          title,
          body,
          data: {
            companyId: input.companyId,
            period: input.period,
            runs: input.runs,
            allowance: input.allowance,
            url: link,
          },
        });
      } catch (err) {
        console.error(
          `[workflow-usage] workflow.usage_${input.level} not delivered to user ${userId}:`,
          err instanceof Error ? err.message : String(err),
        );
      }
    }
  } catch (err) {
    console.error(
      `[workflow-usage] workflow.usage_${input.level} not sent for company ${input.companyId}:`,
      err instanceof Error ? err.message : String(err),
    );
  }
}

// ─── Turned-on rules ─────────────────────────────────────────────────

/**
 * The turned-on-rules check (spec 080, R11): a rule or workflow is being turned on (by a save, a rule
 * or workflow switch, a restore, or a recipe created on). `adding` is how many rules that turns on.
 * Enforce mode refuses with PLAN_LIMIT_EXCEEDED and the billing link; report mode allows and audits.
 */
export async function assertCanTurnOnRules(
  prisma: PrismaClient,
  input: { workspaceId: string; adding: number },
): Promise<{ ok: true } | { ok: false; error: DetailedError }> {
  return assertCanCreate(prisma, { workspaceId: input.workspaceId }, "workflowRule", { adding: input.adding });
}

/**
 * The usage the builder header shows (contracts/api.md "Pickers and usage"). Any active member who
 * is not a guest may read it; it exposes only the two counts and their allowances.
 */
export async function getWorkflowUsage(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
): Promise<{ data: WorkflowUsageView } | WorkflowUsageFailure> {
  const member = await prisma.workspaceMember.findFirst({
    where: { workspaceId, userId, isActive: true, workspace: { deletedAt: null } },
    select: { role: true },
  });
  if (member === null) return { error: "FORBIDDEN", message: "Not a workspace member" };
  if (member.role === "GUEST") return { error: "FORBIDDEN", message: "Insufficient permissions" };

  const workspace = await prisma.workspace.findUniqueOrThrow({
    where: { id: workspaceId },
    select: { companyId: true },
  });
  const companyId = workspace.companyId;
  const entitlements = await getEntitlements(prisma, { companyId });
  const period = workflowUsagePeriod();
  const { allWorkspaceIds } = await getCompanyWorkspaceIds(prisma, companyId);

  const [rulesOn, runsThisMonth] = await Promise.all([
    countActiveWorkflowRules(prisma, allWorkspaceIds),
    countWorkflowRunsInPeriod(prisma, companyId, period),
  ]);

  return {
    data: {
      rulesOn,
      rulesAllowance: entitlements.limits.maxActiveWorkflowRules ?? null,
      runsThisMonth,
      runsAllowance: entitlements.limits.maxWorkflowRunsPerMonth ?? null,
      period,
      enforcement: enforcementMode(),
    },
  };
}

// ─── Plan changes (T108) ─────────────────────────────────────────────

type TurnedOnRule = {
  id: string;
  workflow: { id: string; name: string; ownerId: string; workspaceId: string };
};

/**
 * Called where the effective plan changes (effective-plan.service recomputeEffectivePlan, after the
 * `effective_plan.changed` audit write). When the company's turned-on-rules allowance is below the
 * number turned on, the most recently turned-on rules beyond it are paused with `pausedReason =
 * "plan"` (enforce mode only), and each rule owner is told once with the billing link.
 *
 * Only ever pauses: raising the allowance turns nothing back on; a rule the owner turns on again
 * from the builder is then the new rule beyond the allowance, and the check on turn-on refuses it.
 * "Most recently turned on" is `turnedOnAt` (set on every switch-on path, fix round 30a, I6), with `createdAt` for
 * rows turned on before the column existed. The oldest `allowance` rules are kept, the rest are paused.
 *
 * Returns how many rules this call paused.
 */
export async function applyTurnedOnRulesAllowance(prisma: PrismaClient, companyId: string): Promise<{ paused: number }> {
  const entitlements = await getEntitlements(prisma, { companyId });
  const allowance = entitlements.limits.maxActiveWorkflowRules ?? null;
  if (allowance === null) return { paused: 0 };

  const { allWorkspaceIds } = await getCompanyWorkspaceIds(prisma, companyId);
  if (allWorkspaceIds.length === 0) return { paused: 0 };

  const rows = await prisma.workflowRule.findMany({
    where: turnedOnRuleWhere(allWorkspaceIds),
    select: {
      id: true,
      turnedOnAt: true,
      createdAt: true,
      workflow: { select: { id: true, name: true, ownerId: true, workspaceId: true } },
    },
  });
  const turnedOn: TurnedOnRule[] = rows
    .map((row) => ({
      id: row.id,
      workflow: row.workflow,
      since: (row.turnedOnAt ?? row.createdAt).getTime(),
    }))
    .sort((a, b) => a.since - b.since || a.id.localeCompare(b.id))
    .map(({ id, workflow }) => ({ id, workflow }));
  if (turnedOn.length <= allowance) return { paused: 0 };

  const beyond = turnedOn.slice(allowance);

  if (enforcementMode() !== "enforce") {
    await recordBillingAudit(prisma, {
      companyId,
      actorType: "SYSTEM",
      action: "limit.would_block",
      after: {
        resource: "workflowRule",
        current: turnedOn.length,
        limit: allowance,
        wouldPause: beyond.map((rule) => rule.id),
      },
    });
    return { paused: 0 };
  }

  const ruleIds = beyond.map((rule) => rule.id);
  const result = await prisma.workflowRule.updateMany({
    where: { id: { in: ruleIds }, pausedReason: null },
    data: { pausedReason: "plan" },
  });
  await recordBillingAudit(prisma, {
    companyId,
    actorType: "SYSTEM",
    action: "workflow.rules_paused_plan",
    after: { limit: allowance, ruleIds },
  });
  // Each workflow the pause reached is told (T125). A downgrade has no person at the screen, so no sender is left out.
  if (result.count > 0) {
    const reached = new Map(beyond.map((rule) => [rule.workflow.id, rule.workflow]));
    for (const workflow of reached.values()) publishWorkflowUpdated(workflow.workspaceId, workflow.id);
  }
  await notifyPlanPausedOwners(prisma, companyId, allowance, beyond);
  return { paused: result.count };
}

/** One notice per owner: the rules of theirs that the plan change paused, with the billing link. */
async function notifyPlanPausedOwners(
  prisma: PrismaClient,
  companyId: string,
  allowance: number,
  paused: TurnedOnRule[],
): Promise<void> {
  const byOwner = new Map<string, TurnedOnRule[]>();
  for (const rule of paused) {
    const list = byOwner.get(rule.workflow.ownerId) ?? [];
    list.push(rule);
    byOwner.set(rule.workflow.ownerId, list);
  }
  const link = absoluteAppUrl(await billingPath(prisma, companyId));

  for (const [userId, rules] of byOwner) {
    const names = [...new Set(rules.map((rule) => rule.workflow.name))].join(", ");
    try {
      await dispatchNotification(prisma, {
        typeKey: "workflow.rule_paused",
        userId,
        workspaceId: null,
        about: null,
        title: "Workflow rules paused by your plan",
        body: `Your plan allows ${allowance} turned-on workflow rules, so these were paused and kept as they are: ${names}. Turn them on again from the workflow builder when the plan has room, or change the plan here: ${link}`,
        data: {
          companyId,
          reason: "plan",
          allowance,
          ruleIds: rules.map((rule) => rule.id),
          workflowIds: [...new Set(rules.map((rule) => rule.workflow.id))],
          url: link,
        },
      });
    } catch (err) {
      console.error(
        `[workflow-usage] workflow.rule_paused not delivered to user ${userId}:`,
        err instanceof Error ? err.message : String(err),
      );
    }
  }
}

// ─── A definition written over the rules (save, restore) ──────────────

/** One rule of an incoming definition: its id when it has one, and whether it is on. */
export type IncomingRuleState = { id?: string; isActive: boolean };

/**
 * How many rules a written definition turns on, against the workflow's rules today (fix round 30a, I5). A rule is
 * counted only when it is on and not paused after the write: a stored rule that a plan pause or a failure has
 * paused stays paused through a save or a restore, so it is not "newly turned on" and does not count.
 * Negative when the write turns rules off. Pure: the caller reads `stored` and passes the states.
 */
export function turnedOnAdding(
  stored: ReadonlyArray<{ id: string; isActive: boolean; pausedReason: string | null }>,
  incoming: readonly IncomingRuleState[],
  states: { wasActive: boolean; willBeActive: boolean },
): number {
  const before = states.wasActive
    ? stored.filter((rule) => rule.isActive && rule.pausedReason === null).length
    : 0;
  // A workflow that stays off turns nothing on, so `after` is 0 and the result is `0 - before`. Returning `-before`
  // would give -0 when nothing was on before, which is not the same value as 0 to `toBe`.
  const storedById = new Map(stored.map((rule) => [rule.id, rule]));
  const after = states.willBeActive
    ? incoming.filter((rule) => {
        if (!rule.isActive) return false;
        const row = rule.id === undefined ? undefined : storedById.get(rule.id);
        return row === undefined || row.pausedReason === null;
      }).length
    : 0;
  return after - before;
}

/**
 * The turned-on-rules refusal of a definition written over a workflow (a save, or a restore; R11). Null when the
 * write is within the allowance; otherwise the PLAN_LIMIT_EXCEEDED details. In report mode the check audits and
 * allows, as every limit does.
 */
export async function definitionTurnOnRefusal(
  prisma: PrismaClient,
  input: { workflowId: string; rules: readonly IncomingRuleState[]; wasActive: boolean; willBeActive: boolean },
): Promise<DetailedError | null> {
  const workflow = await prisma.workflow.findUnique({ where: { id: input.workflowId }, select: { workspaceId: true } });
  if (workflow === null) return null;
  const stored = await prisma.workflowRule.findMany({
    where: { workflowId: input.workflowId },
    select: { id: true, isActive: true, pausedReason: true },
  });
  const adding = turnedOnAdding(stored, input.rules, input);
  if (adding <= 0) return null;
  const gate = await assertCanTurnOnRules(prisma, { workspaceId: workflow.workspaceId, adding });
  return gate.ok ? null : gate.error;
}

/**
 * The workflow was switched on: its rules that are on and not paused count as turned on from now (fix round 30a, I6),
 * so a downgrade pauses the ones turned on most recently. Runs inside the caller's transaction.
 */
export async function markWorkflowTurnedOn(tx: Prisma.TransactionClient, workflowId: string, now: Date): Promise<void> {
  await tx.workflowRule.updateMany({
    where: { workflowId, isActive: true, pausedReason: null },
    data: { turnedOnAt: now },
  });
}
