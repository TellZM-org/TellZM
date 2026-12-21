/**
 * Wait steps (spec 080, T121, R10; US9 scenarios 3 and 4). Runs against the test database.
 *
 * - A wait sets the run WAITING with `resumeAt` and its step pointer, releases the lease, and enqueues one
 *   delayed resume job with the step it resumes.
 * - A resume continues after the wait with the item's CURRENT values, on the definition version the run started with.
 * - Cancelling the run during the wait, deleting the item, or switching the rule or workflow off, cancels the
 *   waiting run with a plain reason.
 * - A lost resume job is enqueued again by the schedule tick, once its resume time is more than 5 minutes past.
 * - An edit of the rule during the wait does not change the steps the waiting run executes.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";
import {
  getActionModule,
  registerActionModule,
  unregisterActionModule,
  type ActionModule,
} from "../actions/registry.js";
import { runRule, type RunRuleJob, type ResumeRequest } from "../runner.js";
import type { RunLease } from "../run-lease.js";
import { workflowJobId } from "../job-ids.js";
import { cancelWorkflowRun } from "../../../services/workflow/run.service.js";
import { cancelWaitingRuns } from "../../../services/workflow/waiting-runs.js";
import { setRuleState, updateWorkflow } from "../../../services/workflow/workflow.service.js";
import { ITEM_DELETED, RULE_OFF, WORKFLOW_OFF } from "../../../services/workflow/run-reasons.js";
import { RUN_JOB_NAME, type WorkflowQueue } from "../../../services/workflow/events.js";
import { runScheduleTick } from "../../../workers/workflow-schedule.worker.js";

const sfx = (): string => Math.random().toString(36).slice(2, 9);
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const T0 = new Date("2026-12-18T09:00:00.000Z");
const TWO_DAYS_LATER = new Date(T0.getTime() + 2 * DAY_MS);

const S1_TYPE = "task.set_status";
const S2_TYPE = "task.set_priority";

/** Steps the fake modules ran, in order, with the item's status as each one saw it. */
let ran: { type: string; statusSeen: string | null }[] = [];

function fakeModule(type: string): ActionModule {
  return {
    type,
    authority: async () => ({ allowed: true }),
    plan: async () => ({ status: "skipped" }),
    run: async () => {
      const row = await prisma.task.findUnique({ where: { id: currentTaskId } });
      ran.push({ type, statusSeen: row?.status ?? null });
      return { status: "succeeded" };
    },
  };
}

let currentTaskId = "";
const displaced = new Map<string, ActionModule>();

function useFakes(): void {
  for (const type of [S1_TYPE, S2_TYPE]) {
    const real = getActionModule(type);
    if (real !== undefined) displaced.set(type, real);
    unregisterActionModule(type);
    registerActionModule(fakeModule(type));
  }
}

function restoreModules(): void {
  for (const type of [S1_TYPE, S2_TYPE]) {
    unregisterActionModule(type);
    const real = displaced.get(type);
    if (real !== undefined) registerActionModule(real);
  }
  displaced.clear();
}

function action(id: string, type: string, config: Record<string, unknown>): Prisma.InputJsonObject {
  return { id, kind: "action", type, config: config as Prisma.InputJsonObject, stopOnError: false };
}

function wait(id: string, amount: number, unit: "minutes" | "hours" | "days"): Prisma.InputJsonObject {
  return { id, kind: "wait", duration: { amount, unit } };
}

/** An in-memory lease with the runner's contract: one holder per run. */
function memoryLease(): RunLease & { holders: Map<string, string> } {
  const holders = new Map<string, string>();
  return {
    holders,
    async acquire(runId, token) {
      if (holders.has(runId)) return "busy";
      holders.set(runId, token);
      return "acquired";
    },
    async renew(runId, token) {
      return holders.get(runId) === token;
    },
    async release(runId, token) {
      if (holders.get(runId) !== token) return false;
      holders.delete(runId);
      return true;
    },
  };
}

describe("T121: wait steps", () => {
  let world: TwoWorkspaceWorld;
  let workspaceId: string;
  let adminId: string;
  let taskId: string;
  let projectId: string;

  beforeEach(async () => {
    world = await seedTwoWorkspaces();
    workspaceId = world.b.workspace.id;
    adminId = world.b.owner.id;
    ran = [];
    useFakes();
    const project = await prisma.project.create({
      data: { workspaceId, name: "Wait project", slug: `wait-${sfx()}` },
    });
    projectId = project.id;
    const task = await prisma.task.create({
      data: { projectId, workspaceId, title: "Wait task", status: "todo", priority: "MEDIUM", creatorId: adminId },
    });
    taskId = task.id;
    currentTaskId = task.id;
  });

  afterEach(() => {
    restoreModules();
  });

  /** A job for one event of the task. A resume job names the step it resumes. */
  function jobFor(ruleId: string, eventId: string, resumeStepId?: string): RunRuleJob {
    return {
      ruleId,
      eventId,
      ...(resumeStepId === undefined ? {} : { resumeStepId }),
      event: {
        eventId,
        type: "task.created",
        workspaceId,
        projectId,
        actorId: adminId,
        item: { kind: "task", id: taskId },
        data: {},
      },
    };
  }

  /** A workflow with one active rule of the given steps, owned by the admin. */
  async function workflowWithRule(steps: Prisma.InputJsonObject[]) {
    const workflow = await prisma.workflow.create({
      data: { workspaceId, name: `wait-${sfx()}`, createdById: adminId, ownerId: adminId, isActive: true },
    });
    const rule = await prisma.workflowRule.create({
      data: {
        workflowId: workflow.id,
        trigger: { type: "task.created", config: {} },
        triggerType: "task.created",
        conditions: { match: "all", items: [] },
        steps,
        layout: {},
        isActive: true,
        runOnWorkflowChanges: false,
        schemaVersion: 2,
      },
    });
    return { workflowId: workflow.id, ruleId: rule.id };
  }

  /** The steps of a run as the test reads them: the wait is first, then the action after it. */
  const waitingSteps = (): Prisma.InputJsonObject[] => [
    action("s1", S1_TYPE, { status: "done" }),
    wait("w", 2, "days"),
    action("s2", S2_TYPE, { priority: "HIGH" }),
  ];

  /** Starts the event: the run runs up to the wait and stops there. */
  async function startToWait(ruleId: string, eventId: string) {
    const enqueued: ResumeRequest[] = [];
    const lease = memoryLease();
    const result = await runRule(prisma, jobFor(ruleId, eventId), {
      now: () => T0,
      lease,
      enqueueResume: async (request) => {
        enqueued.push(request);
      },
    });
    return { result, enqueued, lease };
  }

  it("a wait sets the run WAITING with resumeAt and the step pointer, releases the lease, and enqueues one resume job", async () => {
    const { ruleId } = await workflowWithRule(waitingSteps());
    const eventId = `evt-${sfx()}`;
    const { result, enqueued, lease } = await startToWait(ruleId, eventId);

    expect(result).toMatchObject({ status: "WAITING", reused: false });
    const runId = "runId" in result ? result.runId : "";
    const row = await prisma.workflowRun.findUniqueOrThrow({ where: { id: runId } });
    expect(row.status).toBe("WAITING");
    expect(row.resumeAt?.getTime()).toBe(TWO_DAYS_LATER.getTime());
    expect(row.stepPointer).toBe("w");
    expect(lease.holders.size).toBe(0);

    // Only the step before the wait ran.
    expect(ran.map((step) => step.type)).toEqual([S1_TYPE]);

    expect(enqueued).toHaveLength(1);
    expect(enqueued[0]).toMatchObject({ runId, ruleId, eventId, stepId: "w" });
    expect(enqueued[0]?.resumeAt.getTime()).toBe(TWO_DAYS_LATER.getTime());
    expect(workflowJobId("resume", runId, "w")).toMatch(/^resume_[0-9a-f]{40}$/);
  });

  it("a resume after the wait continues with the item's current values, and runs the steps after the wait", async () => {
    const { ruleId } = await workflowWithRule(waitingSteps());
    const eventId = `evt-${sfx()}`;
    const { result, lease } = await startToWait(ruleId, eventId);
    const runId = "runId" in result ? result.runId : "";

    // The item changes while the run waits.
    await prisma.task.update({ where: { id: taskId }, data: { status: "doing" } });

    const resumed = await runRule(prisma, jobFor(ruleId, eventId, "w"), {
      now: () => new Date(TWO_DAYS_LATER.getTime() + MINUTE_MS),
      lease,
    });

    expect(resumed).toMatchObject({ runId, status: "SUCCESS", reused: false });
    // The step before the wait did not run again; the step after it saw the current status.
    expect(ran.map((step) => step.type)).toEqual([S1_TYPE, S2_TYPE]);
    expect(ran[1]?.statusSeen).toBe("doing");
    const row = await prisma.workflowRun.findUniqueOrThrow({ where: { id: runId } });
    expect(row.status).toBe("SUCCESS");
    expect(row.resumeAt).toBeNull();
    expect(row.stepPointer).toBeNull();
    // The wait did its job: its record closes as succeeded, not skipped (080 walk D5).
    const steps = Array.isArray(row.steps) ? row.steps : [];
    const waitStep = steps.find((step) => typeof step === "object" && step !== null && "stepId" in step && step.stepId === "w");
    expect(waitStep).toMatchObject({ kind: "wait", status: "succeeded" });
  });

  it("two resume jobs for one wait: only one claims the run and runs the rest", async () => {
    const { ruleId } = await workflowWithRule(waitingSteps());
    const eventId = `evt-${sfx()}`;
    const { lease } = await startToWait(ruleId, eventId);
    const resumeAt = new Date(TWO_DAYS_LATER.getTime() + MINUTE_MS);

    const [first, second] = await Promise.all([
      runRule(prisma, jobFor(ruleId, eventId, "w"), { now: () => resumeAt, lease }),
      runRule(prisma, jobFor(ruleId, eventId, "w"), { now: () => resumeAt, lease }),
    ]);

    const outcomes = [first, second];
    expect(outcomes.filter((outcome) => "status" in outcome && outcome.status === "SUCCESS")).toHaveLength(1);
    expect(ran.map((step) => step.type)).toEqual([S1_TYPE, S2_TYPE]);
  });

  it("cancelling the run during the wait ends it CANCELLED, and its resume job then does nothing", async () => {
    const { workflowId, ruleId } = await workflowWithRule(waitingSteps());
    const eventId = `evt-${sfx()}`;
    const { result, lease } = await startToWait(ruleId, eventId);
    const runId = "runId" in result ? result.runId : "";

    const cancelled = await cancelWorkflowRun(prisma, { workflowId, runId, userId: adminId });
    expect("data" in cancelled).toBe(true);

    const resumed = await runRule(prisma, jobFor(ruleId, eventId, "w"), {
      now: () => new Date(TWO_DAYS_LATER.getTime() + MINUTE_MS),
      lease,
    });

    // The run is already terminal, so the resume reports its status and runs nothing.
    expect(resumed).toMatchObject({ runId, status: "CANCELLED", reused: true });
    expect(ran.map((step) => step.type)).toEqual([S1_TYPE]);
    const row = await prisma.workflowRun.findUniqueOrThrow({ where: { id: runId } });
    expect(row.status).toBe("CANCELLED");
    expect(row.error?.startsWith("cancelled by ")).toBe(true);
  });

  it("deleting the item cancels its waiting run with the item-deleted reason", async () => {
    const { ruleId } = await workflowWithRule(waitingSteps());
    const eventId = `evt-${sfx()}`;
    const { result } = await startToWait(ruleId, eventId);
    const runId = "runId" in result ? result.runId : "";

    // The hook the item's delete calls (task services): cancel the waiting runs of that item.
    const count = await cancelWaitingRuns(prisma, { itemKind: "task", itemId: taskId }, ITEM_DELETED);

    expect(count).toBe(1);
    const row = await prisma.workflowRun.findUniqueOrThrow({ where: { id: runId } });
    expect(row.status).toBe("CANCELLED");
    expect(row.error).toBe(ITEM_DELETED);
  });

  it("a resume that finds its item deleted ends the run CANCELLED with the item-deleted reason", async () => {
    const { ruleId } = await workflowWithRule(waitingSteps());
    const eventId = `evt-${sfx()}`;
    const { result, lease } = await startToWait(ruleId, eventId);
    const runId = "runId" in result ? result.runId : "";

    await prisma.task.update({ where: { id: taskId }, data: { deletedAt: new Date() } });
    const resumed = await runRule(prisma, jobFor(ruleId, eventId, "w"), {
      now: () => new Date(TWO_DAYS_LATER.getTime() + MINUTE_MS),
      lease,
    });

    expect(resumed).toMatchObject({ runId, status: "CANCELLED" });
    expect(ran.map((step) => step.type)).toEqual([S1_TYPE]);
    const row = await prisma.workflowRun.findUniqueOrThrow({ where: { id: runId } });
    expect(row.error).toBe(ITEM_DELETED);
  });

  it("switching the rule off cancels its waiting run with the rule-off reason", async () => {
    const { workflowId, ruleId } = await workflowWithRule(waitingSteps());
    const eventId = `evt-${sfx()}`;
    const { result } = await startToWait(ruleId, eventId);
    const runId = "runId" in result ? result.runId : "";

    const switched = await setRuleState(prisma, workflowId, ruleId, adminId, false);

    expect("data" in switched).toBe(true);
    const row = await prisma.workflowRun.findUniqueOrThrow({ where: { id: runId } });
    expect(row.status).toBe("CANCELLED");
    expect(row.error).toBe(RULE_OFF);
  });

  it("switching the workflow off cancels its waiting runs with the workflow-off reason", async () => {
    const { workflowId, ruleId } = await workflowWithRule(waitingSteps());
    const eventId = `evt-${sfx()}`;
    const { result } = await startToWait(ruleId, eventId);
    const runId = "runId" in result ? result.runId : "";

    const switched = await updateWorkflow(prisma, workflowId, adminId, { isActive: false });

    expect("error" in switched).toBe(false);
    const row = await prisma.workflowRun.findUniqueOrThrow({ where: { id: runId } });
    expect(row.status).toBe("CANCELLED");
    expect(row.error).toBe(WORKFLOW_OFF);
  });

  it("the schedule tick enqueues again a waiting run whose resume job was lost, once it is 5 minutes late", async () => {
    const { ruleId } = await workflowWithRule(waitingSteps());
    const eventId = `evt-${sfx()}`;
    const { result } = await startToWait(ruleId, eventId);
    const runId = "runId" in result ? result.runId : "";

    const batches: { name: string; data: Record<string, unknown>; opts: { jobId: string } }[] = [];
    const queue: WorkflowQueue = {
      addBulk: async (jobs) => {
        for (const job of jobs) batches.push({ name: job.name, data: job.data as Record<string, unknown>, opts: job.opts });
        return jobs;
      },
    };
    const quiet = { scannedAt: new Map<string, Date>() };

    // Four minutes late: still within the grace period, nothing is enqueued.
    await runScheduleTick(prisma, { now: new Date(TWO_DAYS_LATER.getTime() + 4 * MINUTE_MS), queue, state: quiet });
    expect(batches.filter((job) => job.data["resumeStepId"] === "w")).toHaveLength(0);

    // Six minutes late: the resume job is enqueued again, under the job id of the wait.
    await runScheduleTick(prisma, { now: new Date(TWO_DAYS_LATER.getTime() + 6 * MINUTE_MS), queue, state: quiet });
    const resumes = batches.filter((job) => job.data["resumeStepId"] === "w");
    expect(resumes).toHaveLength(1);
    expect(resumes[0]?.name).toBe(RUN_JOB_NAME);
    expect(resumes[0]?.opts.jobId).toBe(workflowJobId("resume", runId, "w"));
    expect(resumes[0]?.data["eventId"]).toBe(eventId);
  });

  it("an edit of the rule during the wait does not change the steps the waiting run executes", async () => {
    const { ruleId } = await workflowWithRule(waitingSteps());
    const eventId = `evt-${sfx()}`;
    const { result, lease } = await startToWait(ruleId, eventId);
    const runId = "runId" in result ? result.runId : "";

    // The rule is edited while the run waits: its current steps are now empty.
    await prisma.workflowRule.update({ where: { id: ruleId }, data: { steps: [] as Prisma.InputJsonValue } });

    const resumed = await runRule(prisma, jobFor(ruleId, eventId, "w"), {
      now: () => new Date(TWO_DAYS_LATER.getTime() + MINUTE_MS),
      lease,
    });

    expect(resumed).toMatchObject({ runId, status: "SUCCESS" });
    // The run executes the version it started with: the step after the wait still runs.
    expect(ran.map((step) => step.type)).toEqual([S1_TYPE, S2_TYPE]);
  });
});
