/**
 * Resumable runs and temporary failures (spec 080, T092, T093, SC-008, US7 scenarios 3 and 5).
 *
 * - A job retried after a temporary failure continues the same run row; a step that finished is not run
 *   again; an item created or a message sent by a step is not repeated (T092).
 * - A temporary failure throws before the last attempt and ends FAILED on it; a permanent failure ends the
 *   step once and the run does not retry (T093).
 *
 * Runs against the test database. The queues, the live socket and the demo check are replaced by spies, as
 * messaging-actions.test.ts does. The `task.set_status` module is replaced by a scripted one for the T093
 * cases (the real module is put back afterwards).
 */
import { describe, it, expect, beforeEach, afterEach, vi, type Mock } from "vitest";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";
import { runRule, type ReportFn, type RunRuleJob } from "../runner.js";
import { TemporaryStepError } from "../failure-class.js";
import { getActionModule, registerActionModule, unregisterActionModule, type ActionModule } from "../actions/registry.js";
import "../actions/index.js";
import { readSteps } from "../../../services/workflow/run.service.js";
import { GENERIC_FAILURE } from "../../../services/workflow/run-reasons.js";

const spies = vi.hoisted(() => ({
  emails: { add: vi.fn() },
  webhooks: { add: vi.fn() },
  rules: { addBulk: vi.fn() },
  socket: { emitToUser: vi.fn() },
  demo: { sandbox: false, user: false },
}));

vi.mock("../../queues.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../queues.js")>()),
  emailsQueue: spies.emails,
  webhooksQueue: spies.webhooks,
  workflowRulesQueue: spies.rules,
}));

vi.mock("../../realtime-slot.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../realtime-slot.js")>()),
  getRealtimeSocketService: () => spies.socket,
}));

vi.mock("../../../edition/demo.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../edition/demo.js")>()),
  isDemoWorkspace: async () => spies.demo.sandbox,
  isDemoUser: async () => spies.demo.user,
}));

const sfx = (): string => Math.random().toString(36).slice(2, 9);

const TITLE = "Made by the run";

/** The scripted module that stands in for task.set_status in the T093 cases. */
const calls: string[] = [];
const callCounts = new Map<string, number>();
/** What a call throws, by step id and call number (1-based). `undefined` means the call succeeds. */
let throwFor: (stepId: string, callNo: number) => unknown = () => undefined;

const scripted: ActionModule = {
  type: "task.set_status",
  authority: async () => ({ allowed: true }),
  plan: async () => ({ status: "skipped" }),
  run: async (ctx) => {
    calls.push(ctx.stepId);
    const callNo = (callCounts.get(ctx.stepId) ?? 0) + 1;
    callCounts.set(ctx.stepId, callNo);
    const thrown = throwFor(ctx.stepId, callNo);
    if (thrown !== undefined) throw thrown;
    return { status: "succeeded" };
  },
};

function statusError(status: number): Error {
  return Object.assign(new Error(`The receiver answered ${status}`), { status });
}

describe("T092 and T093: resumable runs and temporary failures", () => {
  let world: TwoWorkspaceWorld;
  let workspaceId: string;
  let ownerId: string;
  let projectId: string;
  let taskId: string;
  let endpointId: string;
  let report: Mock<ReportFn>;
  let realModule: ActionModule | undefined;

  beforeEach(async () => {
    world = await seedTwoWorkspaces();
    workspaceId = world.b.workspace.id;
    ownerId = world.b.owner.id;
    report = vi.fn<ReportFn>();
    spies.emails.add.mockReset();
    spies.webhooks.add.mockReset();
    spies.rules.addBulk.mockReset();
    spies.socket.emitToUser.mockReset();
    spies.demo.sandbox = false;
    spies.demo.user = false;

    const project = await prisma.project.create({
      data: { workspaceId, name: "Resume project", slug: `res-${sfx()}` },
    });
    projectId = project.id;
    const task = await prisma.task.create({
      data: { projectId, workspaceId, title: "Event task", status: "todo", priority: "MEDIUM", creatorId: ownerId },
    });
    taskId = task.id;
    const endpoint = await prisma.webhookEndpoint.create({
      data: { workspaceId, name: "Receiver", secret: "receiver-secret", events: [], isInbound: false, isActive: true, url: "https://receiver.example.com/hook" },
    });
    endpointId = endpoint.id;

    calls.length = 0;
    callCounts.clear();
    throwFor = () => undefined;

    // Put the scripted module in place of the real task.set_status, and keep the real one to restore.
    realModule = getActionModule("task.set_status");
    unregisterActionModule("task.set_status");
    registerActionModule(scripted);
  });

  afterEach(() => {
    unregisterActionModule("task.set_status");
    if (realModule !== undefined) registerActionModule(realModule);
    vi.restoreAllMocks();
  });

  async function makeRule(steps: Prisma.InputJsonObject[]): Promise<string> {
    const workflow = await prisma.workflow.create({
      data: { workspaceId, name: "Resumable workflow", createdById: ownerId, ownerId },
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
    return rule.id;
  }

  function jobFor(ruleId: string, eventId = `evt-${sfx()}`): RunRuleJob {
    return {
      ruleId,
      eventId,
      event: {
        eventId,
        type: "task.created",
        workspaceId,
        projectId,
        actorId: ownerId,
        item: { kind: "task", id: taskId },
        data: {},
      },
    };
  }

  /** A status step on the scripted module. */
  function scriptedStep(id: string): Prisma.InputJsonObject {
    return { id, kind: "action", type: "task.set_status", config: { status: "done" }, stopOnError: false };
  }

  async function runOf(ruleId: string, eventId: string) {
    return prisma.workflowRun.findUniqueOrThrow({ where: { ruleId_eventId: { ruleId, eventId } } });
  }

  describe("T092: the US7 scenario, task then email then webhook then priority", () => {
    it("a temporary failure in the webhook step retries the job: one task, one email, one delivery, one run, SUCCESS", async () => {
      const ruleId = await makeRule([
        { id: "make-task", kind: "action", type: "task.create", config: { projectId, title: TITLE }, stopOnError: false },
        {
          id: "send-email",
          kind: "action",
          type: "email.send",
          config: { recipients: [{ kind: "user", userId: ownerId }], subject: "Task made", body: "A task was made." },
          stopOnError: false,
        },
        { id: "deliver", kind: "action", type: "webhook.deliver", config: { endpointId }, stopOnError: false },
        { id: "set-priority", kind: "action", type: "task.set_priority", config: { priority: "HIGH" }, stopOnError: false },
      ]);
      const job = jobFor(ruleId);

      // The webhook queue fails once with a dropped connection, then accepts the delivery.
      let webhookCalls = 0;
      let deliveries = 0;
      spies.webhooks.add.mockImplementation(async () => {
        webhookCalls += 1;
        if (webhookCalls === 1) throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
        deliveries += 1;
        return { id: "delivery" };
      });

      // Attempt 1 of 3: the webhook step fails temporarily, so the job throws and BullMQ will retry it.
      await expect(runRule(prisma, job, { report, lastAttempt: false })).rejects.toBeInstanceOf(TemporaryStepError);
      expect((await runOf(ruleId, job.eventId)).status).toBe("RUNNING");

      // Attempt 2 of 3: the run resumes at the webhook step and finishes.
      const second = await runRule(prisma, job, { report, lastAttempt: false });
      expect(second).toMatchObject({ status: "SUCCESS", reused: false });

      expect(await prisma.task.count({ where: { projectId, title: TITLE } })).toBe(1);
      expect(spies.emails.add).toHaveBeenCalledTimes(1);
      expect(webhookCalls).toBe(2);
      expect(deliveries).toBe(1);
      expect((await prisma.task.findUniqueOrThrow({ where: { id: taskId } })).priority).toBe("HIGH");

      const runs = await prisma.workflowRun.findMany({ where: { ruleId } });
      expect(runs).toHaveLength(1);
      expect(runs[0]?.status).toBe("SUCCESS");
      // One effect per outside-effect step, each exactly once. An email's effect is keyed per recipient ("<step>#<user>",
      // recipientStep); the run's plan-count marker ("__usage") is not a step's effect and is left out.
      const effects = await prisma.workflowStepEffect.findMany({ where: { runId: runs[0]?.id } });
      const stepIds = effects
        .map((effect) => effect.stepId)
        .filter((stepId) => stepId !== "__usage")
        .map((stepId) => stepId.split("#")[0]);
      expect(stepIds.sort()).toEqual(["deliver", "make-task", "send-email"]);
    });

    it("a retried job never creates a second task, even when the create step runs again", async () => {
      const ruleId = await makeRule([
        { id: "make-task", kind: "action", type: "task.create", config: { projectId, title: TITLE }, stopOnError: false },
        { id: "deliver", kind: "action", type: "webhook.deliver", config: { endpointId }, stopOnError: false },
      ]);
      const job = jobFor(ruleId);
      spies.webhooks.add.mockRejectedValueOnce(Object.assign(new Error("timed out"), { name: "TimeoutError" }));

      await expect(runRule(prisma, job, { report, lastAttempt: false })).rejects.toBeInstanceOf(TemporaryStepError);
      expect(await runRule(prisma, job, { report, lastAttempt: false })).toMatchObject({ status: "SUCCESS" });

      expect(await prisma.task.count({ where: { projectId, title: TITLE } })).toBe(1);
    });
  });

  describe("T093: temporary and permanent step failures", () => {
    it("a 503 receiver is tried three times, then the run is FAILED with the reason", async () => {
      throwFor = (stepId) => (stepId === "send" ? statusError(503) : undefined);
      const ruleId = await makeRule([scriptedStep("send")]);
      const job = jobFor(ruleId);

      await expect(runRule(prisma, job, { report, lastAttempt: false })).rejects.toBeInstanceOf(TemporaryStepError);
      await expect(runRule(prisma, job, { report, lastAttempt: false })).rejects.toBeInstanceOf(TemporaryStepError);
      const last = await runRule(prisma, job, { report, lastAttempt: true });

      expect(last).toMatchObject({ status: "FAILED" });
      expect(calls).toEqual(["send", "send", "send"]);
      const run = await runOf(ruleId, job.eventId);
      expect(run.status).toBe("FAILED");
      expect(run.error).toBe(GENERIC_FAILURE);
      const steps = readSteps(run.steps);
      expect(steps).toHaveLength(1);
      expect(steps[0]).toMatchObject({ stepId: "send", status: "failed", attempt: 3, plainReason: GENERIC_FAILURE });
      expect(steps[0]?.retrying).toBeUndefined();
    });

    it("on the last attempt the run ends FAILED and the later steps do not run", async () => {
      throwFor = (stepId) => (stepId === "send" ? statusError(503) : undefined);
      const ruleId = await makeRule([scriptedStep("send"), scriptedStep("later")]);
      const job = jobFor(ruleId);

      const result = await runRule(prisma, job, { report, lastAttempt: true });

      expect(result).toMatchObject({ status: "FAILED" });
      expect(calls).toEqual(["send"]);
    });

    it("a 400 is tried once and the run is FAILED without a retry", async () => {
      throwFor = () => statusError(400);
      const ruleId = await makeRule([scriptedStep("send")]);
      const job = jobFor(ruleId);

      // A permanent failure returns normally: the job is not thrown, so BullMQ does not retry it.
      const result = await runRule(prisma, job, { report, lastAttempt: false });

      expect(result).toMatchObject({ status: "FAILED" });
      expect(calls).toEqual(["send"]);
      expect((await runOf(ruleId, job.eventId)).status).toBe("FAILED");
    });

    it("a 429 counts as temporary: the job is retried and the run succeeds", async () => {
      throwFor = (stepId, callNo) => (stepId === "send" && callNo === 1 ? statusError(429) : undefined);
      const ruleId = await makeRule([scriptedStep("send")]);
      const job = jobFor(ruleId);

      await expect(runRule(prisma, job, { report, lastAttempt: false })).rejects.toBeInstanceOf(TemporaryStepError);
      expect(await runRule(prisma, job, { report, lastAttempt: false })).toMatchObject({ status: "SUCCESS" });
      expect(calls).toEqual(["send", "send"]);
    });

    it("a database deadlock counts as temporary: the job is retried and the run succeeds", async () => {
      throwFor = (stepId, callNo) =>
        stepId === "send" && callNo === 1
          ? Object.assign(new Error("Transaction failed due to a write conflict or a deadlock"), { code: "P2034" })
          : undefined;
      const ruleId = await makeRule([scriptedStep("send")]);
      const job = jobFor(ruleId);

      await expect(runRule(prisma, job, { report, lastAttempt: false })).rejects.toBeInstanceOf(TemporaryStepError);
      expect(await runRule(prisma, job, { report, lastAttempt: false })).toMatchObject({ status: "SUCCESS" });
    });

    it("a resumed run does not run the steps that finished, and runs the failed one again", async () => {
      throwFor = (stepId, callNo) => (stepId === "send" && callNo === 1 ? statusError(503) : undefined);
      const ruleId = await makeRule([scriptedStep("first"), scriptedStep("send"), scriptedStep("last")]);
      const job = jobFor(ruleId);

      await expect(runRule(prisma, job, { report, lastAttempt: false })).rejects.toBeInstanceOf(TemporaryStepError);
      expect(await runRule(prisma, job, { report, lastAttempt: false })).toMatchObject({ status: "SUCCESS" });

      expect(calls).toEqual(["first", "send", "send", "last"]);
      const steps = readSteps((await runOf(ruleId, job.eventId)).steps);
      expect(steps.map((step) => [step.stepId, step.status])).toEqual([
        ["first", "succeeded"],
        ["send", "succeeded"],
        ["last", "succeeded"],
      ]);
    });
  });
});
