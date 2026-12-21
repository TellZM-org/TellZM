/**
 * The workflow runner (spec 080, T024, R6, R12; delta 06b). Runs against the test database.
 * Fake action modules are registered under real catalogue types, so the runner's config
 * parse runs against the real schemas. Each test unregisters what it added.
 */
import { describe, it, expect, beforeEach, afterEach, vi, type Mock } from "vitest";
import type { Prisma, PrismaClient } from "@prisma/client";
import { workflowV2 } from "@axon/shared-types";
import { prisma } from "../../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";
import {
  cutHtml,
  resetLeaseWarningForTests,
  runRule,
  statusOf,
  type ReportFn,
  type RunRuleDeps,
  type RunRuleJob,
  type RunRuleResult,
} from "../runner.js";
import type { RunLease } from "../run-lease.js";
import {
  getActionModule,
  registerActionModule,
  unregisterActionModule,
  type ActionModule,
} from "../actions/registry.js";
import { notificationSend } from "../actions/notification-send.js";
import {
  readSteps,
  recordStep,
  startRun,
  type StoredStep,
} from "../../../services/workflow/run.service.js";
import { runnableDefinition } from "../../../services/workflow/approval.service.js";
import {
  isRunJob,
  publishWorkflowEvents,
  type ChainStop,
  type EventOrigin,
  type PublishResult,
  type WorkflowQueue,
} from "../../../services/workflow/events.js";

const sfx = (): string => Math.random().toString(36).slice(2, 9);

type Behaviour = "ok" | "fail" | "throw";

/** Configs each fake module received, in call order. */
const received: { type: string; config: unknown }[] = [];

function fakeModule(type: string, behaviour: Behaviour): ActionModule {
  return {
    type,
    authority: async () => ({ allowed: true }),
    plan: async () => ({ status: "skipped" }),
    run: async (ctx) => {
      received.push({ type, config: ctx.config });
      if (behaviour === "throw") throw new Error("the module exploded");
      if (behaviour === "fail") return { status: "failed", plainReason: "The change was refused" };
      return { status: "succeeded" };
    },
  };
}

/**
 * Fakes registered by the current test, and the real module each one displaced (if any). The
 * real action modules can be registered in the same process (actions/index.ts), so a fake for
 * a real type takes its place for the test and the real one is put back afterwards.
 */
const registeredFakes = new Set<string>();
const displacedModules = new Map<string, ActionModule>();

function action(
  id: string,
  type: string,
  config: Record<string, string>,
  stopOnError = false,
): Prisma.InputJsonObject {
  return { id, kind: "action", type, config, stopOnError };
}

function branch(
  id: string,
  conditions: Prisma.InputJsonObject,
  then: Prisma.InputJsonObject[],
  otherwise: Prisma.InputJsonObject[],
): Prisma.InputJsonObject {
  return { id, kind: "branch", conditions, then, else: otherwise };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A property of a config the module received, or undefined. */
function fieldOf(config: unknown, key: string): unknown {
  return isRecord(config) ? config[key] : undefined;
}

/** An in-memory lease with the same compare-and-set rules as the Redis one. */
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

/**
 * The database client, except that `$transaction` fails while `state.failTransactions`
 * is set. Every write of a step record goes through `$transaction`, so this stands in
 * for a lost database connection at that point.
 */
function withFlakyTransactions(state: { failTransactions: boolean }): PrismaClient {
  return new Proxy(prisma, {
    get(target, property) {
      if (property === "$transaction" && state.failTransactions) throw new Error("connection lost");
      return Reflect.get(target, property);
    },
  });
}

function stored(
  stepId: string,
  kind: StoredStep["kind"],
  status: StoredStep["status"],
  stopOnError = false,
): StoredStep {
  return {
    stepId,
    kind,
    type: kind === "action" ? "task.set_status" : kind,
    status,
    plainReason: null,
    details: null,
    outputs: {},
    stopOnError,
    attempt: 1,
    startedAt: null,
    finishedAt: null,
  };
}

describe("T024: the workflow runner", () => {
  let world: TwoWorkspaceWorld;
  let workspaceId: string;
  let ownerId: string;
  let projectId: string;
  let taskId: string;
  let report: Mock<ReportFn>;

  // Seeded per test: the global setup wipes the database before every test (resetDb).
  beforeEach(async () => {
    world = await seedTwoWorkspaces();
    workspaceId = world.b.workspace.id;
    ownerId = world.b.owner.id;
    received.length = 0;
    report = vi.fn<ReportFn>();
    const project = await prisma.project.create({
      data: { workspaceId, name: "Runner project", slug: `run-${sfx()}` },
    });
    projectId = project.id;
    const task = await prisma.task.create({
      data: {
        projectId,
        workspaceId,
        title: "Runner task",
        status: "todo",
        priority: "MEDIUM",
        creatorId: ownerId,
      },
    });
    taskId = task.id;
  });

  afterEach(() => {
    for (const type of registeredFakes) unregisterActionModule(type);
    registeredFakes.clear();
    for (const real of displacedModules.values()) registerActionModule(real);
    displacedModules.clear();
    resetLeaseWarningForTests();
    vi.restoreAllMocks();
  });

  /** Registers fakes. A real module already on the type is set aside and restored after the test. */
  function register(...modules: ActionModule[]): void {
    for (const module of modules) {
      const existing = getActionModule(module.type);
      if (existing !== undefined && !displacedModules.has(module.type)) {
        displacedModules.set(module.type, existing);
      }
      unregisterActionModule(module.type);
      registerActionModule(module);
      registeredFakes.add(module.type);
    }
  }

  function deps(overrides: RunRuleDeps = {}): RunRuleDeps {
    return { report, ...overrides };
  }

  async function makeRule(options: {
    steps?: Prisma.InputJsonObject[];
    conditions?: Prisma.InputJsonObject;
    paused?: boolean;
    workflowId?: string;
  } = {}): Promise<{ ruleId: string; workflowId: string }> {
    const workflow = await prisma.workflow.create({
      data: { workspaceId, name: "Workflow under test", createdById: ownerId, ownerId },
    });
    const rule = await prisma.workflowRule.create({
      data: {
        workflowId: workflow.id,
        trigger: { type: "task.created", config: {} },
        triggerType: "task.created",
        conditions: options.conditions ?? { match: "all", items: [] },
        steps: options.steps ?? [],
        layout: {},
        isActive: true,
        runOnWorkflowChanges: false,
        schemaVersion: 2,
        pausedReason: options.paused ? "failures" : null,
      },
    });
    return { ruleId: rule.id, workflowId: workflow.id };
  }

  function jobFor(ruleId: string, item = taskId, eventId = `evt-${sfx()}`): RunRuleJob {
    return {
      ruleId,
      eventId,
      event: {
        eventId,
        type: "task.created",
        workspaceId,
        projectId,
        actorId: ownerId,
        item: { kind: "task", id: item },
        data: {},
      },
    };
  }

  async function runOf(ruleId: string, eventId: string) {
    return prisma.workflowRun.findUniqueOrThrow({ where: { ruleId_eventId: { ruleId, eventId } } });
  }

  /**
   * The hash of the version the workflow runs now, recorded as its approval exactly as the first run of it does
   * (runnableDefinition). A run seeded by hand starts on this version, so a resume finds the version it started on.
   */
  async function currentVersionHash(workflowId: string): Promise<string> {
    const wf = await prisma.workflow.findUniqueOrThrow({
      where: { id: workflowId },
      select: { id: true, workspaceId: true, projectId: true, ownerId: true, createdById: true },
    });
    const runnable = await runnableDefinition(prisma, {
      id: wf.id,
      workspaceId: wf.workspaceId,
      projectId: wf.projectId,
      ownerId: wf.ownerId ?? wf.createdById,
    });
    if (runnable === null) throw new Error("the test version does not run");
    return runnable.contentHash;
  }

  it("all steps failed gives FAILED", async () => {
    register(fakeModule("task.set_status", "fail"), fakeModule("task.set_priority", "fail"));
    const { ruleId } = await makeRule({
      steps: [action("s1", "task.set_status", { status: "done" }), action("s2", "task.set_priority", { priority: "HIGH" })],
    });
    const job = jobFor(ruleId);

    const result = await runRule(prisma, job, deps());

    expect(result).toMatchObject({ status: "FAILED", reused: false });
    const run = await runOf(ruleId, job.eventId);
    expect(run.status).toBe("FAILED");
    expect(readSteps(run.steps).map((step) => step.status)).toEqual(["failed", "failed"]);
  });

  it("one of three failed gives PARTIAL", async () => {
    register(
      fakeModule("task.set_status", "ok"),
      fakeModule("task.set_priority", "fail"),
      fakeModule("task.add_tag", "ok"),
    );
    const { ruleId } = await makeRule({
      steps: [
        action("s1", "task.set_status", { status: "done" }),
        action("s2", "task.set_priority", { priority: "HIGH" }),
        action("s3", "task.add_tag", { tagId: "tag1" }),
      ],
    });
    const job = jobFor(ruleId);

    const result = await runRule(prisma, job, deps());

    expect(result).toMatchObject({ status: "PARTIAL" });
    const run = await runOf(ruleId, job.eventId);
    expect(readSteps(run.steps).map((step) => step.status)).toEqual(["succeeded", "failed", "succeeded"]);
  });

  it("stop-on-error stops the list: the later steps are neither run nor recorded", async () => {
    register(fakeModule("task.set_status", "fail"), fakeModule("task.set_priority", "ok"));
    const { ruleId } = await makeRule({
      steps: [
        action("s1", "task.set_status", { status: "done" }, true),
        action("s2", "task.set_priority", { priority: "HIGH" }),
      ],
    });
    const job = jobFor(ruleId);

    const result = await runRule(prisma, job, deps());

    expect(result).toMatchObject({ status: "FAILED" });
    const run = await runOf(ruleId, job.eventId);
    expect(readSteps(run.steps).map((step) => step.stepId)).toEqual(["s1"]);
    // The failing module ran; the one after it did not.
    expect(received.map((call) => call.type)).toEqual(["task.set_status"]);
  });

  it("a module that throws writes one FAILED run, and the error is reported once", async () => {
    register(fakeModule("task.set_status", "throw"));
    const { ruleId } = await makeRule({
      steps: [action("s1", "task.set_status", { status: "done" }, true)],
    });
    const job = jobFor(ruleId);

    const result = await runRule(prisma, job, deps());

    expect(result).toMatchObject({ status: "FAILED" });
    expect(await prisma.workflowRun.count({ where: { ruleId, eventId: job.eventId } })).toBe(1);
    expect(report).toHaveBeenCalledTimes(1);
    const run = await runOf(ruleId, job.eventId);
    expect(readSteps(run.steps)[0]?.plainReason).toBe("Something went wrong");
  });

  it("a step type with no module fails with a plain reason", async () => {
    // The real modules are loaded (authority.service imports them), so take this one away for the test.
    const real = getActionModule("task.set_status");
    unregisterActionModule("task.set_status");
    try {
      const { ruleId } = await makeRule({
        steps: [action("s1", "task.set_status", { status: "done" })],
      });
      const job = jobFor(ruleId);

      const result = await runRule(prisma, job, deps());

      expect(result).toMatchObject({ status: "FAILED" });
      const run = await runOf(ruleId, job.eventId);
      expect(readSteps(run.steps)[0]?.plainReason).toBe("This action is not available yet");
    } finally {
      if (real !== undefined) registerActionModule(real);
    }
  });

  it("conditions that do not pass give NOT_MATCHED, with the condition results and no steps", async () => {
    register(fakeModule("task.set_status", "ok"));
    const { ruleId } = await makeRule({
      conditions: { match: "all", items: [{ id: "c1", field: "task.status", op: "is", value: "done" }] },
      steps: [action("s1", "task.set_status", { status: "archived" })],
    });
    const job = jobFor(ruleId);

    const result = await runRule(prisma, job, deps());

    expect(result).toMatchObject({ status: "NOT_MATCHED" });
    const run = await runOf(ruleId, job.eventId);
    expect(run.status).toBe("NOT_MATCHED");
    expect(run.conditionResults).toMatchObject([{ conditionId: "c1", field: "task.status", passed: false }]);
    expect(readSteps(run.steps)).toEqual([]);
    expect(received).toEqual([]);
  });

  it("a branch takes the else path when its condition fails, and only that path runs", async () => {
    register(fakeModule("task.set_status", "ok"));
    const { ruleId } = await makeRule({
      steps: [
        branch(
          "gate",
          { match: "all", items: [{ id: "p", field: "task.priority", op: "is", value: "HIGH" }] },
          [action("hi", "task.set_status", { status: "hi" })],
          [action("lo", "task.set_status", { status: "lo" })],
        ),
      ],
    });
    const job = jobFor(ruleId);

    await runRule(prisma, job, deps());

    const run = await runOf(ruleId, job.eventId);
    expect(readSteps(run.steps).map((step) => step.stepId)).toEqual(["gate", "lo"]);
    expect(received).toEqual([{ type: "task.set_status", config: { status: "lo" } }]);
  });

  it("the same (rule, event) twice gives one run, and the workflow counts it once", async () => {
    register(fakeModule("task.set_status", "ok"));
    const { ruleId, workflowId } = await makeRule({
      steps: [action("s1", "task.set_status", { status: "done" })],
    });
    const job = jobFor(ruleId);

    const first = await runRule(prisma, job, deps());
    const second = await runRule(prisma, job, deps());

    expect(first).toMatchObject({ status: "SUCCESS", reused: false });
    expect(second).toMatchObject({ reused: true });
    if (!("runId" in first) || !("runId" in second)) throw new Error("expected runs");
    expect(second.runId).toBe(first.runId);
    expect(await prisma.workflowRun.count({ where: { ruleId } })).toBe(1);
    expect(received).toHaveLength(1);
    const workflow = await prisma.workflow.findUniqueOrThrow({ where: { id: workflowId } });
    expect(workflow.runCount).toBe(1);
  });

  it("a paused rule records no run", async () => {
    register(fakeModule("task.set_status", "ok"));
    const { ruleId } = await makeRule({
      paused: true,
      steps: [action("s1", "task.set_status", { status: "done" })],
    });

    const result = await runRule(prisma, jobFor(ruleId), deps());

    expect(result).toHaveProperty("skipped");
    expect(await prisma.workflowRun.count({ where: { ruleId } })).toBe(0);
    expect(received).toEqual([]);
  });

  it("a gate that refuses skips the run without a record", async () => {
    register(fakeModule("task.set_status", "ok"));
    const { ruleId } = await makeRule({
      steps: [action("s1", "task.set_status", { status: "done" })],
    });

    const result = await runRule(prisma, jobFor(ruleId), deps({ gate: async () => "The plan has no workflows" }));

    expect(result).toEqual({ skipped: "The plan has no workflows" });
    expect(await prisma.workflowRun.count({ where: { ruleId } })).toBe(0);
  });

  it("a missing item fails the run with the reason and runs no steps", async () => {
    register(fakeModule("task.set_status", "ok"));
    const { ruleId } = await makeRule({
      steps: [action("s1", "task.set_status", { status: "done" })],
    });
    const job = jobFor(ruleId, "task-that-was-removed");

    const result = await runRule(prisma, job, deps());

    expect(result).toMatchObject({ status: "FAILED" });
    const run = await runOf(ruleId, job.eventId);
    expect(run.error).toBe("The item no longer exists");
    expect(readSteps(run.steps)).toEqual([]);
    expect(received).toEqual([]);
  });

  it("templated config is rendered before the module sees it", async () => {
    // Only templated fields are rendered (a status is a choice, not text): use a comment.
    register(fakeModule("task.add_comment", "ok"));
    const { ruleId } = await makeRule({
      steps: [action("s1", "task.add_comment", { text: "was-{{task.status}}" })],
    });

    await runRule(prisma, jobFor(ruleId), deps());

    expect(received).toEqual([{ type: "task.add_comment", config: { text: "was-todo" } }]);
  });

  it("a rule whose workflow is off records no run", async () => {
    register(fakeModule("task.set_status", "ok"));
    const { ruleId, workflowId } = await makeRule({
      steps: [action("s1", "task.set_status", { status: "done" })],
    });
    await prisma.workflow.update({ where: { id: workflowId }, data: { isActive: false } });

    const result = await runRule(prisma, jobFor(ruleId), deps());

    expect(result).toHaveProperty("skipped");
    expect(await prisma.workflowRun.count({ where: { ruleId } })).toBe(0);
  });

  // ─── Delta 16b point 3: a run that ends on a skip path is CANCELLED, not left RUNNING ───

  async function openRun(ruleId: string, workflowId: string, eventId: string): Promise<void> {
    await prisma.workflowRun.create({
      data: { ruleId, workflowId, eventId, eventType: "task.created", status: "RUNNING", startedAt: new Date() },
    });
  }

  it("a rule turned off under an open run ends that run CANCELLED with a plain reason", async () => {
    register(fakeModule("task.set_status", "ok"));
    const { ruleId, workflowId } = await makeRule({
      steps: [action("s1", "task.set_status", { status: "done" })],
    });
    const job = jobFor(ruleId);
    await openRun(ruleId, workflowId, job.eventId);
    await prisma.workflowRule.update({ where: { id: ruleId }, data: { isActive: false } });

    const result = await runRule(prisma, job, deps());

    expect(result).toEqual({ skipped: "the rule is off" });
    const run = await runOf(ruleId, job.eventId);
    expect(run.status).toBe("CANCELLED");
    expect(run.error).toBe("The rule was turned off before this run finished");
    expect(run.completedAt).not.toBeNull();
    expect(received).toEqual([]);
  });

  it("a workflow turned off under an open run ends that run CANCELLED with a plain reason", async () => {
    register(fakeModule("task.set_status", "ok"));
    const { ruleId, workflowId } = await makeRule({
      steps: [action("s1", "task.set_status", { status: "done" })],
    });
    const job = jobFor(ruleId);
    await openRun(ruleId, workflowId, job.eventId);
    await prisma.workflow.update({ where: { id: workflowId }, data: { isActive: false } });

    await runRule(prisma, job, deps());

    const run = await runOf(ruleId, job.eventId);
    expect(run.status).toBe("CANCELLED");
    expect(run.error).toBe("The workflow was turned off before this run finished");
  });

  it("a rule paused under an open run ends that run CANCELLED with a plain reason", async () => {
    register(fakeModule("task.set_status", "ok"));
    const { ruleId, workflowId } = await makeRule({
      steps: [action("s1", "task.set_status", { status: "done" })],
    });
    const job = jobFor(ruleId);
    await openRun(ruleId, workflowId, job.eventId);
    await prisma.workflowRule.update({ where: { id: ruleId }, data: { pausedReason: "failures" } });

    await runRule(prisma, job, deps());

    const run = await runOf(ruleId, job.eventId);
    expect(run.status).toBe("CANCELLED");
    expect(run.error).toBe("The rule was paused before this run finished");
  });

  // ─── Delta 06b ──────────────────────────────────────────────────────────

  describe("the run lease (point 1)", () => {
    it("two concurrent runs of one event run the module once", async () => {
      register(fakeModule("task.set_status", "ok"));
      const { ruleId } = await makeRule({ steps: [action("s1", "task.set_status", { status: "done" })] });
      const job = jobFor(ruleId);
      const lease = memoryLease();

      const [first, second] = await Promise.all([
        runRule(prisma, job, deps({ lease })),
        runRule(prisma, job, deps({ lease })),
      ]);

      expect(received).toHaveLength(1);
      expect(await prisma.workflowRun.count({ where: { ruleId } })).toBe(1);
      const run = await runOf(ruleId, job.eventId);
      expect(run.status).toBe("SUCCESS");
      // Exactly one worker ran the steps; the other was skipped while the winner held
      // the lease, or found the run already finished.
      const steppedBack = [first, second].filter(
        (outcome) => "busy" in outcome || ("reused" in outcome && outcome.reused),
      );
      expect(steppedBack).toHaveLength(1);
      // The lease is released at the end.
      expect(lease.holders.size).toBe(0);
    });

    it("a job that does not get the lease returns busy and leaves the run as it is", async () => {
      register(fakeModule("task.set_status", "ok"));
      const { ruleId } = await makeRule({ steps: [action("s1", "task.set_status", { status: "done" })] });
      const job = jobFor(ruleId);
      const busy: RunLease = {
        acquire: async () => "busy",
        renew: async () => true,
        release: async () => true,
      };

      const result = await runRule(prisma, job, deps({ lease: busy }));

      expect(result).toEqual({ busy: true });
      expect(received).toEqual([]);
      expect((await runOf(ruleId, job.eventId)).status).toBe("RUNNING");
    });

    it("a lease store that is down lets the run go ahead unleased, and logs each time it goes down (point 8)", async () => {
      register(fakeModule("task.set_status", "ok"));
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      const lease = memoryLease();
      // The store is down, then up, then down again: three runs, two outages.
      const outages = [true, false, true];
      const flaky: RunLease = {
        acquire: async (runId, token, ttlMs) => {
          if (outages.shift() === true) throw new Error("redis is down");
          return lease.acquire(runId, token, ttlMs);
        },
        renew: (runId, token, ttlMs) => lease.renew(runId, token, ttlMs),
        release: (runId, token) => lease.release(runId, token),
      };
      const { ruleId } = await makeRule({ steps: [action("s1", "task.set_status", { status: "done" })] });

      const results = [];
      for (let attempt = 0; attempt < 3; attempt++) {
        results.push(await runRule(prisma, jobFor(ruleId), deps({ lease: flaky })));
      }

      expect(results).toEqual([
        expect.objectContaining({ status: "SUCCESS" }),
        expect.objectContaining({ status: "SUCCESS" }),
        expect.objectContaining({ status: "SUCCESS" }),
      ]);
      expect(received).toHaveLength(3);
      expect(warn).toHaveBeenCalledTimes(2);
    });

    it("a lease lost after a step stops the run before the next step, and leaves it RUNNING (point 1)", async () => {
      register(fakeModule("task.set_status", "ok"), fakeModule("task.set_priority", "ok"));
      const { ruleId } = await makeRule({
        steps: [action("s1", "task.set_status", { status: "done" }), action("s2", "task.set_priority", { priority: "HIGH" })],
      });
      const job = jobFor(ruleId);
      const lease = memoryLease();
      // Acquired, then renewal refused after the first step is recorded.
      const lost: RunLease = {
        acquire: (runId, token, ttlMs) => lease.acquire(runId, token, ttlMs),
        renew: async () => false,
        release: async () => false,
      };

      const result = await runRule(prisma, job, deps({ lease: lost }));

      expect(result).toEqual({ skipped: "lease lost" });
      expect(received.map((call) => call.type)).toEqual(["task.set_status"]);
      expect((await runOf(ruleId, job.eventId)).status).toBe("RUNNING");
    });

    it("a job that read its run as RUNNING, and got the lease after another job finished it, runs nothing (point 2)", async () => {
      register(fakeModule("task.set_status", "ok"));
      const { ruleId } = await makeRule({ steps: [action("s1", "task.set_status", { status: "done" })] });
      const job = jobFor(ruleId);
      const lease = memoryLease();
      // While this job waits for the lease, the other job runs the whole event and finishes it.
      let otherOutcome: RunRuleResult | null = null;
      const racing: RunLease = {
        acquire: async (runId, token, ttlMs) => {
          otherOutcome = await runRule(prisma, job, deps());
          return lease.acquire(runId, token, ttlMs);
        },
        renew: (runId, token, ttlMs) => lease.renew(runId, token, ttlMs),
        release: (runId, token) => lease.release(runId, token),
      };

      const result = await runRule(prisma, job, deps({ lease: racing }));

      expect(otherOutcome).toMatchObject({ status: "SUCCESS" });
      expect(result).toMatchObject({ status: "SUCCESS", reused: true });
      expect(received).toHaveLength(1);
    });

    it("the lease is renewed after each recorded step", async () => {
      register(fakeModule("task.set_status", "ok"), fakeModule("task.set_priority", "ok"));
      const { ruleId } = await makeRule({
        steps: [action("s1", "task.set_status", { status: "done" }), action("s2", "task.set_priority", { priority: "HIGH" })],
      });
      const lease = memoryLease();
      const renewals: string[] = [];
      const counting: RunLease = {
        acquire: (runId, token, ttlMs) => lease.acquire(runId, token, ttlMs),
        renew: async (runId, token, ttlMs) => {
          renewals.push(runId);
          return lease.renew(runId, token, ttlMs);
        },
        release: (runId, token) => lease.release(runId, token),
      };

      await runRule(prisma, jobFor(ruleId), deps({ lease: counting }));

      expect(renewals).toHaveLength(2);
    });
  });

  describe("resume (points 2, 3, 8, 9, 10)", () => {
    it("a resumed run does not run the steps after an earlier stop-on-error failure, and ends FAILED", async () => {
      register(fakeModule("task.set_status", "ok"), fakeModule("task.set_priority", "ok"));
      const { ruleId, workflowId } = await makeRule({
        steps: [
          action("s1", "task.set_status", { status: "done" }, true),
          action("s2", "task.set_priority", { priority: "HIGH" }),
        ],
      });
      const job = jobFor(ruleId);
      const { run } = await startRun(prisma, {
        ruleId,
        workflowId,
        eventId: job.eventId,
        event: job.event,
        definitionHash: await currentVersionHash(workflowId),
        causedByWorkflowId: null,
        startedAt: new Date(),
      });
      // The first attempt's stop-on-error failure, recorded before the job was lost.
      await recordStep(prisma, run.id, stored("s1", "action", "failed", true));

      const result = await runRule(prisma, job, deps());

      expect(result).toMatchObject({ status: "FAILED", reused: false });
      expect(received).toEqual([]);
      expect(readSteps((await runOf(ruleId, job.eventId)).steps).map((step) => step.stepId)).toEqual(["s1"]);
    });

    it("a step that ran but whose record was lost runs again on resume (T092 pins this; per-module idempotency is task T092)", async () => {
      const state = { failTransactions: false };
      // The module runs and arms the failure itself, so the writes before it (the run's start, its plan count) go through
      // and the next write, the step's record, fails: an infrastructure error.
      register({
        ...fakeModule("task.set_status", "ok"),
        run: async (ctx) => {
          received.push({ type: "task.set_status", config: ctx.config });
          state.failTransactions = true;
          return { status: "succeeded" };
        },
      });
      const { ruleId } = await makeRule({ steps: [action("s1", "task.set_status", { status: "done" })] });
      const job = jobFor(ruleId);

      await expect(runRule(withFlakyTransactions(state), job, deps())).rejects.toThrow("connection lost");
      expect(received).toHaveLength(1);
      // Infrastructure errors leave the run RUNNING (point 10): it is not a failed run.
      expect((await runOf(ruleId, job.eventId)).status).toBe("RUNNING");

      // The retry resumes the run. The lost record means the step runs again (T092).
      state.failTransactions = false;
      const retry = await runRule(prisma, job, deps());

      expect(retry).toMatchObject({ status: "SUCCESS", reused: false });
      expect(received).toHaveLength(2);
    });

    it("when the run's end write also fails, the original error is rethrown and the end failure is reported", async () => {
      register(fakeModule("task.set_status", "ok"));
      const { ruleId } = await makeRule({ steps: [action("s1", "task.set_status", { status: "done" })] });
      const job = jobFor(ruleId);
      const state = { failTransactions: false };
      // The clock fails on the step's start, outside any step, after the run has started and been counted. The failure
      // is armed there, so the run's end write fails too and the run tries to end as FAILED.
      let clockReads = 0;
      const clock = (): Date => {
        clockReads += 1;
        if (clockReads === 2) {
          state.failTransactions = true;
          throw new Error("the clock broke");
        }
        return new Date();
      };

      await expect(runRule(withFlakyTransactions(state), job, deps({ now: clock }))).rejects.toThrow("the clock broke");

      expect(report).toHaveBeenCalledWith(expect.objectContaining({ message: "connection lost" }), expect.anything());
      expect(received).toEqual([]);
      expect((await runOf(ruleId, job.eventId)).status).toBe("RUNNING");
    });

    it("a resumed run follows the branch arm it recorded, even after the item changed, and keeps its first condition result", async () => {
      register(fakeModule("task.set_status", "ok"));
      const priorityIsHigh: Prisma.InputJsonObject = {
        match: "all",
        items: [{ id: "p", field: "task.priority", op: "is", value: "HIGH" }],
      };
      // The task is MEDIUM now. Evaluated again, both the rule and the branch would fail.
      const { ruleId, workflowId } = await makeRule({
        conditions: priorityIsHigh,
        steps: [
          branch("gate", priorityIsHigh, [action("hi", "task.set_status", { status: "hi" })], [action("lo", "task.set_status", { status: "lo" })]),
        ],
      });
      const job = jobFor(ruleId);
      const { run } = await startRun(prisma, {
        ruleId,
        workflowId,
        eventId: job.eventId,
        event: job.event,
        definitionHash: await currentVersionHash(workflowId),
        causedByWorkflowId: null,
        startedAt: new Date(),
      });
      // The first attempt passed the conditions and took the `then` arm.
      await prisma.workflowRun.update({
        where: { id: run.id },
        data: {
          conditionResults: [{ conditionId: "p", field: "task.priority", op: "is", expected: "HIGH", actual: "HIGH", passed: true }],
        },
      });
      await recordStep(prisma, run.id, {
        stepId: "gate",
        kind: "branch",
        type: "branch",
        status: "succeeded",
        plainReason: null,
        details: { taken: "then" },
        outputs: { arm: "then" },
        stopOnError: false,
        attempt: 1,
        startedAt: null,
        finishedAt: null,
      });

      const result = await runRule(prisma, job, deps());

      expect(result).toMatchObject({ status: "SUCCESS", reused: false });
      expect(received).toEqual([{ type: "task.set_status", config: { status: "hi" } }]);
    });

    it("a resumed run bypasses the plan gate: it already started acting", async () => {
      register(fakeModule("task.set_status", "ok"));
      const { ruleId, workflowId } = await makeRule({ steps: [action("s1", "task.set_status", { status: "done" })] });
      const job = jobFor(ruleId);
      await startRun(prisma, {
        ruleId,
        workflowId,
        eventId: job.eventId,
        event: job.event,
        definitionHash: await currentVersionHash(workflowId),
        causedByWorkflowId: null,
        startedAt: new Date(),
      });

      const result = await runRule(prisma, job, deps({ gate: async () => "The plan has no workflows" }));

      expect(result).toMatchObject({ status: "SUCCESS" });
      expect(received).toHaveLength(1);
    });
  });

  describe("ownership and scope (points 4 and 11)", () => {
    it("an owner who has left the workspace pauses the rule with owner_left and records nothing", async () => {
      register(fakeModule("task.set_status", "ok"));
      const { ruleId, workflowId } = await makeRule({ steps: [action("s1", "task.set_status", { status: "done" })] });
      const departed = await prisma.user.create({
        data: { clerkId: `c_${sfx()}`, email: `departed-${sfx()}@local`, name: "Departed" },
      });
      await prisma.workflow.update({ where: { id: workflowId }, data: { ownerId: departed.id } });

      const result = await runRule(prisma, jobFor(ruleId), deps());

      expect(result).toEqual({ skipped: "owner left" });
      expect((await prisma.workflowRule.findUniqueOrThrow({ where: { id: ruleId } })).pausedReason).toBe("owner_left");
      expect(await prisma.workflowRun.count({ where: { ruleId } })).toBe(0);
      expect(received).toEqual([]);
    });

    it("an owner who is now a guest is treated as having left", async () => {
      register(fakeModule("task.set_status", "ok"));
      const { ruleId } = await makeRule({ steps: [action("s1", "task.set_status", { status: "done" })] });
      await prisma.workspaceMember.updateMany({ where: { workspaceId, userId: ownerId }, data: { role: "GUEST" } });

      const result = await runRule(prisma, jobFor(ruleId), deps());

      expect(result).toEqual({ skipped: "owner left" });
      expect(await prisma.workflowRun.count({ where: { ruleId } })).toBe(0);
    });

    it("an event from a project other than the workflow's is skipped without a record", async () => {
      register(fakeModule("task.set_status", "ok"));
      const { ruleId, workflowId } = await makeRule({ steps: [action("s1", "task.set_status", { status: "done" })] });
      const other = await prisma.project.create({ data: { workspaceId, name: "Other", slug: `other-${sfx()}` } });
      await prisma.workflow.update({ where: { id: workflowId }, data: { projectId: other.id } });

      const result = await runRule(prisma, jobFor(ruleId), deps());

      expect(result).toHaveProperty("skipped");
      expect(await prisma.workflowRun.count({ where: { ruleId } })).toBe(0);
    });
  });

  describe("status (point 7)", () => {
    it("the first counted failure being a stop-on-error step gives FAILED, even after a success", () => {
      expect(statusOf([stored("a", "action", "succeeded"), stored("b", "action", "failed", true)])).toBe("FAILED");
    });

    it("a non-stop failure followed by a success gives PARTIAL", () => {
      expect(statusOf([stored("a", "action", "failed"), stored("b", "action", "succeeded")])).toBe("PARTIAL");
    });

    it("a failed action with only skipped waits gives FAILED", () => {
      expect(statusOf([stored("a", "action", "failed"), stored("w", "wait", "skipped")])).toBe("FAILED");
    });

    it("steps that were all skipped give SUCCESS, and branch records are not counted", () => {
      expect(statusOf([stored("w", "wait", "skipped")])).toBe("SUCCESS");
      expect(statusOf([stored("g", "branch", "succeeded"), stored("a", "action", "succeeded")])).toBe("SUCCESS");
    });
  });

  describe("escaping and length (points 5 and 6)", () => {
    it("the escape each text field declares is on its descriptor", () => {
      const field = (type: workflowV2.ActionType, key: string) =>
        workflowV2.ACTIONS[type].configFields.find((item) => item.key === key);

      // The email body is text, not HTML (delta 10b), so it is not escaped as markup.
      expect(field("email.send", "body")?.escape).toBe("none");
      expect(field("webhook.deliver", "payload")?.escape).toBe("json");
      expect(field("http.request", "body")?.escape).toBe("json");
      expect(field("http.request", "headers")?.escape ?? "none").toBe("none");
      expect(field("http.request", "url")?.escape ?? "none").toBe("none");
    });

    it("a title with quotes and a backslash lands as a valid JSON string in a webhook payload", async () => {
      register(fakeModule("webhook.deliver", "ok"));
      const title = 'say "hi" \\ <b>';
      await prisma.task.update({ where: { id: taskId }, data: { title } });
      const { ruleId } = await makeRule({
        steps: [
          {
            id: "w1",
            kind: "action",
            type: "webhook.deliver",
            config: { endpointId: "ep1", payload: '{"t":"{{task.title}}"}' },
            stopOnError: false,
          },
        ],
      });

      await runRule(prisma, jobFor(ruleId), deps());

      const payload = fieldOf(received[0]?.config, "payload");
      if (typeof payload !== "string") throw new Error("the payload was not rendered");
      expect(JSON.parse(payload)).toEqual({ t: title });
    });

    it("a title with JSON breakout stays one string inside a webhook payload template", async () => {
      register(fakeModule("webhook.deliver", "ok"));
      const title = `","admin":true,"x":"`;
      await prisma.task.update({ where: { id: taskId }, data: { title } });
      const { ruleId } = await makeRule({
        steps: [
          {
            id: "w1",
            kind: "action",
            type: "webhook.deliver",
            config: { endpointId: "ep1", payload: '{"t":"{{task.title}}"}' },
            stopOnError: false,
          },
        ],
      });

      await runRule(prisma, jobFor(ruleId), deps());

      const payload = fieldOf(received[0]?.config, "payload");
      if (typeof payload !== "string") throw new Error("the payload was not rendered");
      const parsed: unknown = JSON.parse(payload);
      expect(parsed).toEqual({ t: title });
    });

    it("US6 scenario 4: a notification carries the real task title, assignee name and a date from the placeholders", async () => {
      // The real module, so the notification is written by the dispatcher the way a run writes it.
      register(notificationSend);
      await prisma.communicationChannel.upsert({
        where: { key: "in_app" },
        update: { isEnabled: true },
        create: { key: "in_app", name: "In-app", isEnabled: true },
      });
      await prisma.task.update({ where: { id: taskId }, data: { assigneeId: ownerId } });
      const owner = await prisma.user.findUniqueOrThrow({ where: { id: ownerId } });
      const { ruleId } = await makeRule({
        steps: [
          {
            id: "n1",
            kind: "action",
            type: "notification.send",
            config: {
              recipients: [{ kind: "triggering_person" }],
              title: "{{task.title}} for {{assignee.name}}",
              body: "Due {{today + 7d}}",
            },
            stopOnError: false,
          },
        ],
      });

      const result = await runRule(prisma, jobFor(ruleId), deps());

      expect(result).toMatchObject({ status: "SUCCESS" });
      const due = new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10);
      const row = await prisma.notification.findFirstOrThrow({ where: { userId: ownerId, type: "workflow.message" } });
      expect(row.title).toBe(`Runner task for ${owner.name}`);
      expect(row.body).toBe(`Due ${due}`);
    });

    it("text over its schema's maximum is cut with an ellipsis, not failed", async () => {
      register(fakeModule("task.add_comment", "ok"));
      const { ruleId } = await makeRule({
        steps: [action("c1", "task.add_comment", { text: "x".repeat(12_000) })],
      });

      const result = await runRule(prisma, jobFor(ruleId), deps());

      expect(result).toMatchObject({ status: "SUCCESS" });
      const text = fieldOf(received[0]?.config, "text");
      expect(typeof text === "string" && text.length === 10_000 && text.endsWith("…")).toBe(true);
    });

    it("an empty {{assignee.name}} in a required title fails the step with the field named", async () => {
      register(fakeModule("task.create", "ok"));
      const { ruleId } = await makeRule({
        steps: [
          {
            id: "t1",
            kind: "action",
            type: "task.create",
            config: { projectId, title: "{{assignee.name}}" },
            stopOnError: false,
          },
        ],
      });
      const job = jobFor(ruleId);

      const result = await runRule(prisma, job, deps());

      expect(result).toMatchObject({ status: "FAILED" });
      expect(readSteps((await runOf(ruleId, job.eventId)).steps)[0]?.plainReason).toBe(
        "Title was empty after filling in placeholders",
      );
      expect(received).toEqual([]);
    });

    it("a JSON field that renders over its maximum fails the step and is never cut (point 5)", async () => {
      register(fakeModule("webhook.deliver", "ok"));
      await prisma.task.update({ where: { id: taskId }, data: { title: "x".repeat(10_000) } });
      const { ruleId } = await makeRule({
        steps: [
          {
            id: "w1",
            kind: "action",
            type: "webhook.deliver",
            config: { endpointId: "ep1", payload: '{"t":"{{task.title}}"}' },
            stopOnError: false,
          },
        ],
      });
      const job = jobFor(ruleId);

      const result = await runRule(prisma, job, deps());

      expect(result).toMatchObject({ status: "FAILED" });
      expect(readSteps((await runOf(ruleId, job.eventId)).steps)[0]?.plainReason).toBe(
        "Payload (JSON template) is too long after filling in placeholders",
      );
      expect(received).toEqual([]);
    });

    // No catalogue field is HTML-escaped any more, so the html cut is checked on the helper itself.
    it("cutHtml backs off before an unclosed entity, so no half entity is left (point 5)", () => {
      // "&lt;" starts at index 9997 and the cut would fall inside it: back off to before the "&".
      expect(cutHtml(`${"a".repeat(9_997)}&lt;`, 10_000)).toBe(`${"a".repeat(9_997)}…`);
    });

    it("cutHtml keeps an entity that closes before the cut", () => {
      // "&lt;" ends at index 9993, before the cut at 9999: it is kept whole.
      expect(cutHtml(`${"a".repeat(9_990)}&lt;bbbbbbbb`, 10_000)).toBe(`${"a".repeat(9_990)}&lt;bbbbb…`);
    });

    it("a templated optional field that renders empty is omitted, not failed (point 6)", async () => {
      register(fakeModule("http.request", "ok"));
      const { ruleId } = await makeRule({
        steps: [
          {
            id: "h1",
            kind: "action",
            type: "http.request",
            // {{assignee.name}} is empty for a task with no assignee.
            config: { method: "POST", url: "https://example.com/x", body: "{{assignee.name}}" },
            stopOnError: false,
          },
        ],
      });

      const result = await runRule(prisma, jobFor(ruleId), deps());

      expect(result).toMatchObject({ status: "SUCCESS" });
      const config = received[0]?.config;
      expect(isRecord(config) && "body" in config).toBe(false);
    });

    it("key-value values are each cut to their own maximum (point 7)", async () => {
      register(fakeModule("record.create", "ok"));
      const { ruleId } = await makeRule({
        steps: [
          {
            id: "r1",
            kind: "action",
            type: "record.create",
            config: { tableId: "tb1", values: { f1: "x".repeat(12_000) } },
            stopOnError: false,
          },
        ],
      });

      const result = await runRule(prisma, jobFor(ruleId), deps());

      expect(result).toMatchObject({ status: "SUCCESS" });
      const values = fieldOf(received[0]?.config, "values");
      if (!isRecord(values)) throw new Error("the values were not passed to the action");
      const f1 = values.f1;
      expect(typeof f1 === "string" && f1.length === 10_000 && f1.endsWith("…")).toBe(true);
    });
  });

  // T038 (spec 080, US1 scenarios 3-5): the condition operators the runner evaluates through
  // evaluateGroup, with the result of each condition recorded.
  describe("T038: priority, before-a-date and is-one-of conditions", () => {
    it("scenario 3: a priority is-one-of condition that names the task's priority passes", async () => {
      register(fakeModule("task.set_status", "ok"));
      const { ruleId } = await makeRule({
        conditions: { match: "all", items: [{ id: "p", field: "task.priority", op: "is_one_of", value: ["MEDIUM", "HIGH"] }] },
        steps: [action("s1", "task.set_status", { status: "done" })],
      });
      const job = jobFor(ruleId);

      const result = await runRule(prisma, job, deps());

      expect(result).toMatchObject({ status: "SUCCESS" });
      const run = await runOf(ruleId, job.eventId);
      expect(run.conditionResults).toMatchObject([
        { conditionId: "p", field: "task.priority", op: "is_one_of", actual: "MEDIUM", passed: true },
      ]);
      expect(received).toHaveLength(1);
    });

    it("scenario 3: a priority is-one-of condition that does not name it gives NOT_MATCHED, with the result recorded", async () => {
      register(fakeModule("task.set_status", "ok"));
      const { ruleId } = await makeRule({
        conditions: { match: "all", items: [{ id: "p", field: "task.priority", op: "is_one_of", value: ["URGENT"] }] },
        steps: [action("s1", "task.set_status", { status: "done" })],
      });
      const job = jobFor(ruleId);

      const result = await runRule(prisma, job, deps());

      expect(result).toMatchObject({ status: "NOT_MATCHED" });
      const run = await runOf(ruleId, job.eventId);
      expect(run.conditionResults).toMatchObject([{ conditionId: "p", actual: "MEDIUM", passed: false }]);
      expect(received).toEqual([]);
    });

    it("scenario 4: a before-a-date condition compares the calendar day, and passes only before the date", async () => {
      register(fakeModule("task.set_status", "ok"));
      await prisma.task.update({ where: { id: taskId }, data: { dueDate: new Date("2026-03-10T12:00:00Z") } });
      const before = await makeRule({
        conditions: { match: "all", items: [{ id: "d", field: "task.dueDate", op: "before", value: "2027-01-01" }] },
        steps: [action("s1", "task.set_status", { status: "done" })],
      });
      const passing = jobFor(before.ruleId);
      expect(await runRule(prisma, passing, deps())).toMatchObject({ status: "SUCCESS" });

      const after = await makeRule({
        conditions: { match: "all", items: [{ id: "d", field: "task.dueDate", op: "before", value: "2026-01-01" }] },
        steps: [action("s1", "task.set_status", { status: "done" })],
      });
      const failing = jobFor(after.ruleId);
      expect(await runRule(prisma, failing, deps())).toMatchObject({ status: "NOT_MATCHED" });
      const run = await runOf(after.ruleId, failing.eventId);
      expect(run.conditionResults).toMatchObject([{ conditionId: "d", field: "task.dueDate", op: "before", passed: false }]);
    });

    it("scenario 5: a status is-one-of condition is evaluated against the task's current status", async () => {
      register(fakeModule("task.set_priority", "ok"));
      const { ruleId } = await makeRule({
        conditions: { match: "all", items: [{ id: "s", field: "task.status", op: "is_one_of", value: ["todo", "in_progress"] }] },
        steps: [action("s1", "task.set_priority", { priority: "HIGH" })],
      });
      const job = jobFor(ruleId);

      expect(await runRule(prisma, job, deps())).toMatchObject({ status: "SUCCESS" });
      const run = await runOf(ruleId, job.eventId);
      expect(run.conditionResults).toMatchObject([{ conditionId: "s", actual: "todo", passed: true }]);
    });
  });

  describe("the event hand-off (ruling 2)", () => {
    it("a step's module sees the event its job names, on its context", async () => {
      const seen: unknown[] = [];
      register({
        type: "task.set_status",
        authority: async () => ({ allowed: true }),
        plan: async () => ({ status: "skipped" }),
        run: async (ctx) => {
          seen.push(ctx.event);
          return { status: "succeeded" };
        },
      });
      const { ruleId } = await makeRule({
        steps: [action("s1", "task.set_status", { status: "done" })],
      });
      const job = jobFor(ruleId);

      await runRule(prisma, job, deps());

      expect(seen).toHaveLength(1);
      expect(seen[0]).toEqual(job.event);
      expect(seen[0]).toMatchObject({ eventId: job.eventId, type: "task.created" });
    });
  });

  describe("origin and loops (delta 06e point 1)", () => {
    // What the task module saw, and what its publish returned, per run.
    const seen: { origin: EventOrigin; causedBy: EventOrigin | null }[] = [];
    const published: PublishResult[] = [];
    const queued: { data: { ruleId: string } }[] = [];
    const fakeQueue: WorkflowQueue = {
      addBulk: async (jobs) => {
        queued.push(...jobs.filter(isRunJob));
      },
    };

    /** A task module that records its origin, then publishes a task.created like a real task write does. */
    function publishingModule(): ActionModule {
      return {
        type: "task.create",
        authority: async () => ({ allowed: true }),
        plan: async () => ({ status: "skipped" }),
        run: async (ctx) => {
          seen.push({ origin: ctx.source.origin, causedBy: ctx.causedBy });
          const event = {
            eventId: `made-${sfx()}`,
            type: "task.created" as const,
            workspaceId,
            projectId,
            actorId: ownerId,
            item: { kind: "task" as const, id: taskId },
            data: {},
          };
          published.push(await publishWorkflowEvents(ctx.prisma, [event], ctx.source.origin, { queue: fakeQueue }));
          return { status: "succeeded" };
        },
      };
    }

    // A function, not a constant: `projectId` is only set by the outer beforeEach, after this
    // describe block's body has run.
    const createStep = () =>
      ({
        id: "t1",
        kind: "action",
        type: "task.create",
        config: { projectId, title: "Made by the run" },
        stopOnError: false,
      }) as const;

    beforeEach(() => {
      seen.length = 0;
      published.length = 0;
      queued.length = 0;
    });

    it("a top-level run's change carries its own origin: depth 1, chain [this workflow]", async () => {
      register(publishingModule());
      const { ruleId, workflowId } = await makeRule({ steps: [createStep()] });

      const result = await runRule(prisma, jobFor(ruleId), deps());

      expect(result).toMatchObject({ status: "SUCCESS" });
      expect(seen[0]?.origin).toEqual({ workflowId, ruleId, runId: expect.any(String), chain: [workflowId], depth: 1 });
      expect(seen[0]?.causedBy).toBeNull();
    });

    it("a run started by another workflow's change: depth 2, chain [first, second], causedBy the upstream origin", async () => {
      register(publishingModule());
      const upstream: EventOrigin = { workflowId: "upstream-wf", ruleId: "upstream-rule", runId: "upstream-run", chain: ["upstream-wf"], depth: 1 };
      const { ruleId, workflowId } = await makeRule({ steps: [createStep()] });

      await runRule(prisma, { ...jobFor(ruleId), origin: upstream }, deps());

      expect(seen[0]?.origin).toEqual({ workflowId, ruleId, runId: expect.any(String), chain: ["upstream-wf", workflowId], depth: 2 });
      expect(seen[0]?.causedBy).toEqual(upstream);
    });

    it("a rule that creates a task matching its own trigger is ignored without the chaining opt-in", async () => {
      register(publishingModule());
      const { ruleId } = await makeRule({ steps: [createStep()] });

      await runRule(prisma, jobFor(ruleId), deps());

      expect(published).toEqual([{ enqueued: 0, chainStopped: [] }]);
      expect(queued).toEqual([]);
    });

    it("with the chaining opt-in, the second event stops at the loop check and is recorded as a chain stop", async () => {
      register(publishingModule());
      const { ruleId } = await makeRule({ steps: [createStep()] });
      await prisma.workflowRule.update({ where: { id: ruleId }, data: { runOnWorkflowChanges: true } });
      const stops: ChainStop[] = [{ ruleId, reason: "loop" }];

      await runRule(prisma, jobFor(ruleId), deps());

      expect(published).toEqual([{ enqueued: 0, chainStopped: stops }]);
      expect(queued).toEqual([]);
    });
  });

  describe("chain stops on a step (T087)", () => {
    it("a step whose change stopped a chain records the stopped rule's workflow name on the step", async () => {
      const chained = await makeRule({});
      await prisma.workflow.update({ where: { id: chained.workflowId }, data: { name: "Chained workflow" } });
      register({
        type: "task.set_status",
        authority: async () => ({ allowed: true }),
        plan: async () => ({ status: "skipped" }),
        run: async () => ({
          status: "succeeded",
          chainStopped: [{ ruleId: chained.ruleId, reason: "depth" }],
        }),
      });
      const { ruleId } = await makeRule({ steps: [action("s1", "task.set_status", { status: "done" })] });
      const job = jobFor(ruleId);

      await runRule(prisma, job, deps());

      const run = await runOf(ruleId, job.eventId);
      const [first] = readSteps(run.steps);
      expect(first?.details).toMatchObject({
        chainStopped: [{ ruleId: chained.ruleId, workflowName: "Chained workflow", reason: "depth" }],
      });
    });
  });

  describe("chain stop naming an app wire (M1, fix round 24c)", () => {
    it("a stop whose id is an app wire reads 'App <app name>' on the step, not an empty workflow name", async () => {
      const app = await prisma.app.create({
        data: {
          workspaceId,
          slug: `m1-app-${sfx()}`,
          name: "Intake app",
          color: "#7C6FF7",
          createdById: ownerId,
        },
      });
      const wire = await prisma.appWire.create({
        data: { appId: app.id, sourceEvent: "task.created", targetAction: "task.create", actionConfig: {} },
      });
      register({
        type: "task.set_status",
        authority: async () => ({ allowed: true }),
        plan: async () => ({ status: "skipped" }),
        run: async () => ({
          status: "succeeded",
          chainStopped: [{ ruleId: wire.id, reason: "depth" }],
        }),
      });
      const { ruleId } = await makeRule({ steps: [action("s1", "task.set_status", { status: "done" })] });
      const job = jobFor(ruleId);

      await runRule(prisma, job, deps());

      const run = await runOf(ruleId, job.eventId);
      const [first] = readSteps(run.steps);
      expect(first?.details).toMatchObject({
        chainStopped: [{ ruleId: wire.id, workflowName: "App Intake app", reason: "depth" }],
      });
    });
  });

  describe("approved authority (T088, R6)", () => {
    // Approved authority is on (T102): an APPROVED row lifts a refusal only for the definition whose hash it carries.
    // This row carries another hash, so it does not lift the refusal. The approved path itself is tested on
    // approvedStepFor (authority.service.test.ts).
    it("an APPROVED approval for another definition hash does not lift the owner's refusal (T102)", async () => {
      const seen: unknown[] = [];
      register({
        type: "task.set_status",
        authority: async () => ({ allowed: false, reason: "No rights", requirement: "edit_tasks", kind: "capability" }),
        plan: async () => ({ status: "skipped" }),
        run: async (ctx) => {
          seen.push(ctx.approvedAuthority);
          return { status: "succeeded" };
        },
      });
      const { ruleId, workflowId } = await makeRule({
        steps: [action("s1", "task.set_status", { status: "done" })],
      });
      await prisma.workflowApproval.create({
        data: {
          workflowId,
          contentHash: `hash-${sfx()}`,
          definition: {},
          elevatedSteps: [{ ruleId, stepId: "s1", actionType: "task.set_status", reason: "No rights" }],
          status: "APPROVED",
          requestedById: ownerId,
          decidedById: ownerId,
          decidedAt: new Date(),
        },
      });
      const job = jobFor(ruleId);

      await runRule(prisma, job, deps());

      expect(seen).toEqual([]);
      const run = await runOf(ruleId, job.eventId);
      expect(readSteps(run.steps)[0]).toMatchObject({ status: "failed", plainReason: "No rights" });
    });

    it("without an approval the owner's refusal stands and the module does not run", async () => {
      const seen: unknown[] = [];
      register({
        type: "task.set_status",
        authority: async () => ({ allowed: false, reason: "No rights", requirement: "edit_tasks", kind: "capability" }),
        plan: async () => ({ status: "skipped" }),
        run: async (ctx) => {
          seen.push(ctx.approvedAuthority);
          return { status: "succeeded" };
        },
      });
      const { ruleId } = await makeRule({
        steps: [action("s1", "task.set_status", { status: "done" })],
      });
      const job = jobFor(ruleId);

      await runRule(prisma, job, deps());

      expect(seen).toEqual([]);
      const run = await runOf(ruleId, job.eventId);
      expect(readSteps(run.steps)[0]).toMatchObject({ status: "failed", plainReason: "No rights" });
    });
  });
});
