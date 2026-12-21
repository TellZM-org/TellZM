/**
 * Spec 080, T030: the release-gate trigger suite (SC-001).
 *
 * For each task trigger in contracts/catalogue.md, and each path its "Fires from" column
 * (and R4) names, a case makes a real change through that path and asserts that the rule
 * ran exactly once, and that a change which does not match runs nothing.
 *
 * How the cases run (see workflow-triggers.harness.ts for the details):
 *   - `lib/queues.js` is mocked, so the publisher's jobs are captured in memory;
 *   - `runCaptured()` runs them through the real runner, draining chained jobs too;
 *   - the rule's only step is a recorder, so "the step ran" is a recording.
 *
 * Paths exercised: REST (`app.inject` on the task routes), drag (move and reorder
 * routes), bulk (`POST /tasks/bulk`), assistant tools (the MCP tool handlers), another
 * workflow's change with the receiving rule's opt-in on and off, the system task writers
 * from T036 that the harness can reach directly (recurring clone, reopen), and checklist
 * completion through REST and the MCP toggle.
 *
 * The completeness test at the end checks that every trigger type is covered here or
 * listed in PENDING with the task that adds its case.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { workflowV2 } from "@axon/shared-types";
import { prisma } from "./setup.js";
// Registers the real action modules (task.set_status, task.create, ...) the chain cases use.
import "../lib/workflow/actions/index.js";
import tasksRoute from "../routes/tasks.route.js";
import spacesRoute from "../routes/spaces.route.js";
import {
  buildAuthzApp,
  setActingUser,
  teardownAuthzHarness,
} from "../routes/__tests__/authz-harness.js";
import { getTasksTools } from "../services/mcp/tools/tasks.tools.js";
import { getProcessTools } from "../services/mcp/tools/process.tools.js";
import type { ToolContext } from "../services/mcp/tools/types.js";
import type { ResolvedConnection } from "../services/oauth.service.js";
import { runRecurringRuleJob } from "../workers/recurring-task.worker.js";
import { runScheduleTick, runTimedScan } from "../workers/workflow-schedule.worker.js";
import { processWebhookDelivery } from "../workers/webhook-processor.worker.js";
import {
  actionStep,
  buildFixture,
  expectNoRun,
  expectRunOnce,
  expectUpstreamRunOnce,
  instantiateOneTaskTemplate,
  installRecorder,
  seedSpaceEntry,
  makeChecklistItem,
  makeTask,
  resetCapture,
  runCaptured,
  seedRule,
  uninstallRecorder,
  type Fixture,
  type SeededRule,
  type StepSpec,
  type TriggerSpec,
} from "./workflow-triggers.harness.js";

// The publisher's `workflow-rules` queue is captured in memory (see the capture module).
// The factory loads only that module, so no import cycle runs through the queue it replaces.
vi.mock("../lib/queues.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/queues.js")>();
  const { captureQueue } = await import("./workflow-triggers.capture.js");
  return { ...actual, workflowRulesQueue: captureQueue };
});

// Every publish registers its promise, so `settle()` can await the background ones exactly.
vi.mock("../services/workflow/events.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/workflow/events.js")>();
  const { trackPublish } = await import("./workflow-triggers.capture.js");
  return {
    ...actual,
    publishWorkflowEvents: (...args: Parameters<typeof actual.publishWorkflowEvents>) =>
      trackPublish(actual.publishWorkflowEvents(...args)),
  };
});

// ─── Coverage (SC-001) ──────────────────────────────────────────────────────
// Trigger types this file has a case for. Add to it as cases are written.
const COVERED: ReadonlySet<string> = new Set([
  "task.created",
  "task.status_changed",
  "task.completed",
  "task.assigned",
  "task.priority_changed",
  "task.due_date_changed",
  "task.entered_section",
  "task.moved",
  "task.deleted",
  "subtask.added",
  "checklist.all_completed",
  "schedule",
  "task.due_soon",
  "task.overdue",
  "webhook.received",
  // Cases in workflow-triggers-process-calendar.e2e.test.ts (T075, T076) and
  // workflow-triggers-forms-records.e2e.test.ts (T074, T077).
  "form.submitted",
  "form.submission_status_changed",
  "form_process.instance_completed",
  "calendar.event_created",
  "space_entry.created",
  "space_entry.updated",
  "space_entry.status_changed",
  "record.field_changed",
  // Cases in workflow-triggers-remaining.e2e.test.ts (T115, T116).
  "comment.added",
  "tag.added",
  "task.field_changed",
  "project.created",
  "page.published",
  "page.updated",
  "form_process.node_entered",
  "form_process.node_completed",
  // Cases in workflow-triggers-remaining.e2e.test.ts (T116, member.joined).
  "member.joined",
]);

// Trigger types with no case yet, each with the task that adds it. The producer is not wired
// (or the trigger is not built) until that task. T127 asserts this is empty.
const PENDING: Readonly<Record<string, string>> = {};

// ─── Setup and teardown ─────────────────────────────────────────────────────

let app: FastifyInstance;
let fx: Fixture;

beforeEach(async () => {
  await resetCapture();
  fx = await buildFixture();
  installRecorder();
  app = await buildAuthzApp([tasksRoute]);
  setActingUser({ id: fx.ownerId });
});

afterEach(async () => {
  uninstallRecorder();
  await app.close();
});

afterAll(async () => {
  await teardownAuthzHarness();
});

// ─── Helpers ────────────────────────────────────────────────────────────────

/** A REST call on the task routes, as the owner. Fails the case on a non-2xx answer. */
async function rest(method: "POST" | "PATCH" | "DELETE", url: string, payload?: object): Promise<void> {
  const res = await app.inject({ method, url, payload });
  expect(res.statusCode, `${method} ${url}: ${res.body}`).toBeLessThan(300);
}

/** The MCP tool handlers, with a connection for the owner in the fixture workspace. */
const mcpTools = [...getTasksTools(), ...getProcessTools()];

async function mcp(name: string, args: Record<string, unknown>): Promise<void> {
  const tool = mcpTools.find((candidate) => candidate.name === name);
  if (!tool) throw new Error(`no MCP tool named ${name}`);
  const ctx: ToolContext = {
    prisma,
    connection: { workspaceId: fx.workspaceId, userId: fx.ownerId } as ResolvedConnection,
  };
  await tool.handler(args, ctx);
}

/** A bulk action on the given tasks, through `POST /tasks/bulk`. */
async function bulk(action: string, taskIds: string[], payload: Record<string, string> = {}): Promise<void> {
  await rest("POST", "/tasks/bulk", { action, taskIds, payload });
}

/**
 * Another workflow's change. The origin rule's step changes the task (through the real
 * action module, which passes the workflow source and origin). The receiver rule has
 * `runOnWorkflowChanges` set to `optIn`, so its run depends on the opt-in.
 */
async function chain(opts: {
  origin: { trigger: TriggerSpec; step: StepSpec };
  receiver: TriggerSpec;
  optIn: boolean;
  act: () => Promise<void>;
}): Promise<{ origin: SeededRule; receiver: SeededRule; outcomes: Awaited<ReturnType<typeof runCaptured>> }> {
  const origin = await seedRule(fx, {
    name: "Origin rule",
    projectId: fx.alpha,
    trigger: opts.origin.trigger,
    steps: [opts.origin.step],
  });
  const receiver = await seedRule(fx, {
    name: "Receiver rule",
    projectId: fx.alpha,
    trigger: opts.receiver,
    runOnWorkflowChanges: opts.optIn,
  });
  await opts.act();
  const outcomes = await runCaptured();
  return { origin, receiver, outcomes };
}

// ─── task.created ───────────────────────────────────────────────────────────

describe("task.created", () => {
  it("REST: POST /tasks fires one run", async () => {
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.created" } });
    await rest("POST", "/tasks", { projectId: fx.alpha, title: "New task" });
    await expectRunOnce(rule, await runCaptured());
  });

  it("assistant tool: create_task fires one run", async () => {
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.created" } });
    await mcp("create_task", { projectId: fx.alpha, title: "From an assistant" });
    await expectRunOnce(rule, await runCaptured());
  });

  it("a task in another project does not fire a project-scoped rule", async () => {
    const rule = await seedRule(fx, { projectId: fx.beta, trigger: { type: "task.created" } });
    await rest("POST", "/tasks", { projectId: fx.alpha, title: "Wrong project" });
    await expectNoRun(rule, await runCaptured());
  });

  it("a subtask does not fire task.created unless includeSubtasks is on", async () => {
    const parent = await makeTask(fx);
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.created" } });
    await rest("POST", "/tasks", { projectId: fx.alpha, title: "Child", parentTaskId: parent.id });
    await expectNoRun(rule, await runCaptured());
  });

  it("another workflow's change fires the receiving rule when its opt-in is on", async () => {
    // The origin creates a task from a status change, so the new task is a workflow change.
    const task = await makeTask(fx);
    const { origin, receiver, outcomes } = await chain({
      origin: {
        trigger: { type: "task.status_changed" },
        step: actionStep("spawn", "task.create", { projectId: fx.alpha, title: "Spawned" }),
      },
      receiver: { type: "task.created" },
      optIn: true,
      act: () => rest("PATCH", `/tasks/${task.id}`, { status: "in_progress" }),
    });
    await expectUpstreamRunOnce(origin, outcomes);
    await expectRunOnce(receiver, outcomes);
  });

  // Opt-in OFF: the upstream run's own change carries its origin, so the receiver's opt-in is checked
  // and this rule does not run. (Was it.fails before the runner built each run's own origin.)
  it("another workflow's change does not fire the receiving rule when its opt-in is off", async () => {
    const task = await makeTask(fx);
    const { origin, receiver, outcomes } = await chain({
      origin: {
        trigger: { type: "task.status_changed" },
        step: actionStep("spawn", "task.create", { projectId: fx.alpha, title: "Spawned" }),
      },
      receiver: { type: "task.created" },
      optIn: false,
      act: () => rest("PATCH", `/tasks/${task.id}`, { status: "in_progress" }),
    });
    await expectUpstreamRunOnce(origin, outcomes);
    await expectNoRun(receiver, outcomes);
  });

  it("recurring clone (T036) fires one run", async () => {
    const recurring = await prisma.recurringRule.create({
      data: {
        frequency: "DAILY",
        daysOfWeek: [],
        startDate: new Date(Date.now() - 86_400_000),
        nextRunAt: new Date(Date.now() - 60_000),
        timezone: "UTC",
      },
    });
    await makeTask(fx, { recurringRuleId: recurring.id, title: "Weekly report" });
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.created" } });
    await runRecurringRuleJob(prisma, recurring.id);
    await expectRunOnce(rule, await runCaptured());
  });

  it("template instantiation (T036) fires one run per created task", async () => {
    // The template creates its own project, so the rule is workspace-wide. One task in the template.
    const rule = await seedRule(fx, { projectId: null, trigger: { type: "task.created" } });
    await instantiateOneTaskTemplate(fx, "Templated task");
    await expectRunOnce(rule, await runCaptured());
  });

  it("space entry converted to a task (T036) fires one run", async () => {
    const { spaceId, entryId } = await seedSpaceEntry(fx, "Write the report");
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.created" } });
    const spaces = await buildAuthzApp([spacesRoute]);
    try {
      const res = await spaces.inject({
        method: "POST",
        url: `/spaces/${spaceId}/entries/${entryId}/convert-to-task`,
        payload: { projectId: fx.alpha },
      });
      expect(res.statusCode, res.body).toBeLessThan(300);
    } finally {
      await spaces.close();
    }
    await expectRunOnce(rule, await runCaptured());
  });

  // Not written: the integration import (lib/integration/field-mapper.ts) needs an Integration row,
  // a field mapping and an external record fed through a sync run. That is more setup than this
  // suite's helpers cover, so the path stays open here rather than being guessed at.
  it.todo("task.created via integration import (T036): not written, needs an integration sync run with a field mapping");
});

// ─── task.status_changed ────────────────────────────────────────────────────

describe("task.status_changed", () => {
  it("REST: PATCH status fires one run", async () => {
    const task = await makeTask(fx);
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.status_changed" } });
    await rest("PATCH", `/tasks/${task.id}`, { status: "in_progress" });
    await expectRunOnce(rule, await runCaptured());
  });

  it("a status that does not match toStatus fires nothing", async () => {
    const task = await makeTask(fx);
    const rule = await seedRule(fx, {
      projectId: fx.alpha,
      trigger: { type: "task.status_changed", config: { toStatus: "done" } },
    });
    await rest("PATCH", `/tasks/${task.id}`, { status: "in_progress" });
    await expectNoRun(rule, await runCaptured());
  });

  it("bulk: set_status fires one run", async () => {
    const task = await makeTask(fx);
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.status_changed" } });
    await bulk("set_status", [task.id], { status: "in_progress" });
    await expectRunOnce(rule, await runCaptured());
  });

  it("assistant tool: update_task status fires one run", async () => {
    const task = await makeTask(fx);
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.status_changed" } });
    await mcp("update_task", { taskId: task.id, status: "in_progress" });
    await expectRunOnce(rule, await runCaptured());
  });

  it("reopen (T036): a completed task reopened to todo fires one run", async () => {
    const task = await makeTask(fx, { status: "done" });
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.status_changed" } });
    await rest("POST", `/tasks/${task.id}/reopen`);
    await expectRunOnce(rule, await runCaptured());
  });

  it("another workflow's change fires the receiving rule when its opt-in is on", async () => {
    const { origin, receiver, outcomes } = await chain({
      origin: {
        trigger: { type: "task.created" },
        step: actionStep("status", "task.set_status", { status: "in_progress" }),
      },
      receiver: { type: "task.status_changed" },
      optIn: true,
      act: () => rest("POST", "/tasks", { projectId: fx.alpha, title: "Created for the chain" }),
    });
    await expectUpstreamRunOnce(origin, outcomes);
    await expectRunOnce(receiver, outcomes);
  });

  // Opt-in OFF: the receiver's opt-in is checked against the upstream run's origin, so no run.
  it("another workflow's change does not fire the receiving rule when its opt-in is off", async () => {
    const { origin, receiver, outcomes } = await chain({
      origin: {
        trigger: { type: "task.created" },
        step: actionStep("status", "task.set_status", { status: "in_progress" }),
      },
      receiver: { type: "task.status_changed" },
      optIn: false,
      act: () => rest("POST", "/tasks", { projectId: fx.alpha, title: "Created for the chain" }),
    });
    await expectUpstreamRunOnce(origin, outcomes);
    await expectNoRun(receiver, outcomes);
  });
});

// ─── task.completed ─────────────────────────────────────────────────────────

describe("task.completed", () => {
  it("REST: PATCH status to done fires one run", async () => {
    const task = await makeTask(fx);
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.completed" } });
    await rest("PATCH", `/tasks/${task.id}`, { status: "done" });
    await expectRunOnce(rule, await runCaptured());
  });

  it("a change to a status that is not complete fires nothing", async () => {
    const task = await makeTask(fx);
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.completed" } });
    await rest("PATCH", `/tasks/${task.id}`, { status: "in_progress" });
    await expectNoRun(rule, await runCaptured());
  });

  it("bulk: set_status to done fires one run", async () => {
    const task = await makeTask(fx);
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.completed" } });
    await bulk("set_status", [task.id], { status: "done" });
    await expectRunOnce(rule, await runCaptured());
  });

  it("assistant tool: update_task status to done fires one run", async () => {
    const task = await makeTask(fx);
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.completed" } });
    await mcp("update_task", { taskId: task.id, status: "done" });
    await expectRunOnce(rule, await runCaptured());
  });
});

// ─── task.assigned ──────────────────────────────────────────────────────────

describe("task.assigned", () => {
  it("REST: PATCH assigneeId fires one run", async () => {
    const task = await makeTask(fx);
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.assigned" } });
    await rest("PATCH", `/tasks/${task.id}`, { assigneeId: fx.memberId });
    await expectRunOnce(rule, await runCaptured());
  });

  it("REST: POST /tasks with an assignee fires one run", async () => {
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.assigned" } });
    await rest("POST", "/tasks", { projectId: fx.alpha, title: "Assigned on create", assigneeId: fx.memberId });
    await expectRunOnce(rule, await runCaptured());
  });

  it("bulk: assign fires one run", async () => {
    const task = await makeTask(fx);
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.assigned" } });
    await bulk("assign", [task.id], { assigneeId: fx.memberId });
    await expectRunOnce(rule, await runCaptured());
  });

  it("assistant tool: update_task assigneeId fires one run", async () => {
    const task = await makeTask(fx);
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.assigned" } });
    await mcp("update_task", { taskId: task.id, assigneeId: fx.memberId });
    await expectRunOnce(rule, await runCaptured());
  });

  it("an assignee other than toUserId fires nothing", async () => {
    const task = await makeTask(fx);
    const rule = await seedRule(fx, {
      projectId: fx.alpha,
      trigger: { type: "task.assigned", config: { toUserId: fx.ownerId } },
    });
    await rest("PATCH", `/tasks/${task.id}`, { assigneeId: fx.memberId });
    await expectNoRun(rule, await runCaptured());
  });

  it("clearing the assignee fires nothing", async () => {
    const task = await makeTask(fx, { assigneeId: fx.memberId });
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.assigned" } });
    await rest("PATCH", `/tasks/${task.id}`, { assigneeId: null });
    await expectNoRun(rule, await runCaptured());
  });
});

// ─── task.priority_changed ──────────────────────────────────────────────────

describe("task.priority_changed", () => {
  it("REST: PATCH priority fires one run", async () => {
    const task = await makeTask(fx);
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.priority_changed" } });
    await rest("PATCH", `/tasks/${task.id}`, { priority: "HIGH" });
    await expectRunOnce(rule, await runCaptured());
  });

  it("bulk: set_priority fires one run", async () => {
    const task = await makeTask(fx);
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.priority_changed" } });
    await bulk("set_priority", [task.id], { priority: "HIGH" });
    await expectRunOnce(rule, await runCaptured());
  });

  it("assistant tool: update_task priority fires one run", async () => {
    const task = await makeTask(fx);
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.priority_changed" } });
    await mcp("update_task", { taskId: task.id, priority: "HIGH" });
    await expectRunOnce(rule, await runCaptured());
  });

  it("a priority other than toPriority fires nothing", async () => {
    const task = await makeTask(fx);
    const rule = await seedRule(fx, {
      projectId: fx.alpha,
      trigger: { type: "task.priority_changed", config: { toPriority: "URGENT" } },
    });
    await rest("PATCH", `/tasks/${task.id}`, { priority: "HIGH" });
    await expectNoRun(rule, await runCaptured());
  });

  it("another workflow's change fires the receiving rule when its opt-in is on", async () => {
    const task = await makeTask(fx);
    const { origin, receiver, outcomes } = await chain({
      origin: {
        trigger: { type: "task.status_changed" },
        step: actionStep("priority", "task.set_priority", { priority: "HIGH" }),
      },
      receiver: { type: "task.priority_changed" },
      optIn: true,
      act: () => rest("PATCH", `/tasks/${task.id}`, { status: "in_progress" }),
    });
    await expectUpstreamRunOnce(origin, outcomes);
    await expectRunOnce(receiver, outcomes);
  });

  // Opt-in OFF: the receiver's opt-in is checked against the upstream run's origin, so no run.
  it("another workflow's change does not fire the receiving rule when its opt-in is off", async () => {
    const task = await makeTask(fx);
    const { origin, receiver, outcomes } = await chain({
      origin: {
        trigger: { type: "task.status_changed" },
        step: actionStep("priority", "task.set_priority", { priority: "HIGH" }),
      },
      receiver: { type: "task.priority_changed" },
      optIn: false,
      act: () => rest("PATCH", `/tasks/${task.id}`, { status: "in_progress" }),
    });
    await expectUpstreamRunOnce(origin, outcomes);
    await expectNoRun(receiver, outcomes);
  });
});

// ─── task.due_date_changed ──────────────────────────────────────────────────

describe("task.due_date_changed", () => {
  const dueDate = (): string => new Date(Date.now() + 2 * 86_400_000).toISOString();

  it("REST: PATCH dueDate fires one run", async () => {
    const task = await makeTask(fx);
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.due_date_changed" } });
    await rest("PATCH", `/tasks/${task.id}`, { dueDate: dueDate() });
    await expectRunOnce(rule, await runCaptured());
  });

  it("assistant tool: update_task dueDate fires one run", async () => {
    const task = await makeTask(fx);
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.due_date_changed" } });
    await mcp("update_task", { taskId: task.id, dueDate: dueDate() });
    await expectRunOnce(rule, await runCaptured());
  });

  it("a change to another field fires nothing", async () => {
    const task = await makeTask(fx);
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.due_date_changed" } });
    await rest("PATCH", `/tasks/${task.id}`, { title: "Renamed" });
    await expectNoRun(rule, await runCaptured());
  });
});

// ─── task.entered_section ───────────────────────────────────────────────────

describe("task.entered_section", () => {
  // The rule watches `sectionB` of `alpha`. Each case moves a task from `sectionA` into it.
  const trigger = (): TriggerSpec => ({
    type: "task.entered_section",
    config: { projectId: fx.alpha, sectionId: fx.sectionB },
  });

  it("REST: PATCH sectionId fires one run", async () => {
    const task = await makeTask(fx);
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: trigger() });
    await rest("PATCH", `/tasks/${task.id}`, { sectionId: fx.sectionB });
    await expectRunOnce(rule, await runCaptured());
  });

  it("drag: POST /tasks/:id/move into the section fires one run", async () => {
    const task = await makeTask(fx);
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: trigger() });
    await rest("POST", `/tasks/${task.id}/move`, { sectionId: fx.sectionB, sortOrder: 0 });
    await expectRunOnce(rule, await runCaptured());
  });

  it("drag: a cross-column reorder into the section fires one run", async () => {
    const task = await makeTask(fx);
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: trigger() });
    await rest("POST", `/projects/${fx.alpha}/tasks/reorder`, {
      items: [{ id: task.id, parentTaskId: null, sectionId: fx.sectionB }],
    });
    await expectRunOnce(rule, await runCaptured());
  });

  it("bulk: move into the section fires one run", async () => {
    const task = await makeTask(fx);
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: trigger() });
    await bulk("move", [task.id], { sectionId: fx.sectionB });
    await expectRunOnce(rule, await runCaptured());
  });

  it("assistant tool: move_task into the section fires one run", async () => {
    const task = await makeTask(fx);
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: trigger() });
    await mcp("move_task", { taskId: task.id, sectionId: fx.sectionB });
    await expectRunOnce(rule, await runCaptured());
  });

  it("REST: POST /tasks into the section fires one run", async () => {
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: trigger() });
    await rest("POST", "/tasks", { projectId: fx.alpha, title: "Born in review", sectionId: fx.sectionB });
    await expectRunOnce(rule, await runCaptured());
  });

  it("a move into another section fires nothing", async () => {
    const task = await makeTask(fx);
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: trigger() });
    await rest("POST", `/tasks/${task.id}/move`, { sectionId: fx.sectionA, sortOrder: 0 });
    await expectNoRun(rule, await runCaptured());
  });

  it("a reorder inside the same section fires nothing", async () => {
    const task = await makeTask(fx, { sectionId: fx.sectionB });
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: trigger() });
    await rest("POST", `/projects/${fx.alpha}/tasks/reorder`, {
      items: [{ id: task.id, parentTaskId: null, sectionId: fx.sectionB }],
    });
    await expectNoRun(rule, await runCaptured());
  });
});

// ─── task.moved ─────────────────────────────────────────────────────────────

describe("task.moved", () => {
  it("drag: POST /tasks/:id/move to another section fires one run", async () => {
    const task = await makeTask(fx);
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.moved" } });
    await rest("POST", `/tasks/${task.id}/move`, { sectionId: fx.sectionB, sortOrder: 0 });
    await expectRunOnce(rule, await runCaptured());
  });

  it("drag: a move to another project fires a rule with toProjectId set to it", async () => {
    const task = await makeTask(fx);
    const rule = await seedRule(fx, {
      projectId: null,
      trigger: { type: "task.moved", config: { toProjectId: fx.beta } },
    });
    await rest("POST", `/tasks/${task.id}/move`, { projectId: fx.beta, sectionId: null, sortOrder: 0 });
    await expectRunOnce(rule, await runCaptured());
  });

  it("a reorder inside the same column is not a move", async () => {
    const task = await makeTask(fx);
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.moved" } });
    await rest("POST", `/projects/${fx.alpha}/tasks/reorder`, {
      items: [{ id: task.id, parentTaskId: null, sectionId: fx.sectionA }],
    });
    await expectNoRun(rule, await runCaptured());
  });

  it("bulk: move fires one run", async () => {
    const task = await makeTask(fx);
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.moved" } });
    await bulk("move", [task.id], { sectionId: fx.sectionB });
    await expectRunOnce(rule, await runCaptured());
  });

  it("assistant tool: move_task fires one run", async () => {
    const task = await makeTask(fx);
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.moved" } });
    await mcp("move_task", { taskId: task.id, sectionId: fx.sectionB });
    await expectRunOnce(rule, await runCaptured());
  });
});

// ─── task.deleted ───────────────────────────────────────────────────────────

describe("task.deleted", () => {
  it("REST: DELETE fires one run", async () => {
    const task = await makeTask(fx);
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.deleted" } });
    await rest("DELETE", `/tasks/${task.id}`);
    await expectRunOnce(rule, await runCaptured());
  });

  it("bulk: delete fires one run", async () => {
    const task = await makeTask(fx);
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.deleted" } });
    await bulk("delete", [task.id]);
    await expectRunOnce(rule, await runCaptured());
  });

  it("assistant tool: delete_task fires one run", async () => {
    const task = await makeTask(fx);
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.deleted" } });
    await mcp("delete_task", { taskId: task.id });
    await expectRunOnce(rule, await runCaptured());
  });
});

// ─── subtask.added ──────────────────────────────────────────────────────────

describe("subtask.added", () => {
  it("REST: POST /tasks with a parent fires one run", async () => {
    const parent = await makeTask(fx);
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "subtask.added" } });
    await rest("POST", "/tasks", { projectId: fx.alpha, title: "Child", parentTaskId: parent.id });
    await expectRunOnce(rule, await runCaptured());
  });

  it("assistant tool: create_task with a parent fires one run", async () => {
    const parent = await makeTask(fx);
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "subtask.added" } });
    await mcp("create_task", { projectId: fx.alpha, title: "Child", parentTaskId: parent.id });
    await expectRunOnce(rule, await runCaptured());
  });

  it("a top-level task fires nothing", async () => {
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "subtask.added" } });
    await rest("POST", "/tasks", { projectId: fx.alpha, title: "Top level" });
    await expectNoRun(rule, await runCaptured());
  });
});

// ─── checklist.all_completed ────────────────────────────────────────────────

describe("checklist.all_completed", () => {
  it("REST: completing the last open item fires one run", async () => {
    const task = await makeTask(fx);
    const itemId = await makeChecklistItem(task.id, "Only item");
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "checklist.all_completed" } });
    await rest("PATCH", `/tasks/${task.id}/checklist/${itemId}`, { isCompleted: true });
    await expectRunOnce(rule, await runCaptured());
  });

  it("assistant tool: toggle_checklist_item on the last open item fires one run", async () => {
    const task = await makeTask(fx);
    const itemId = await makeChecklistItem(task.id, "Only item");
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "checklist.all_completed" } });
    await mcp("toggle_checklist_item", { taskId: task.id, itemId, checked: true });
    await expectRunOnce(rule, await runCaptured());
  });

  it("completing one of two items fires nothing", async () => {
    const task = await makeTask(fx);
    const first = await makeChecklistItem(task.id, "First");
    await makeChecklistItem(task.id, "Second");
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "checklist.all_completed" } });
    await rest("PATCH", `/tasks/${task.id}/checklist/${first}`, { isCompleted: true });
    await expectNoRun(rule, await runCaptured());
  });
});

// ─── schedule (T058) ────────────────────────────────────────────────────────

describe("schedule", () => {
  it("a due occurrence fires the rule once, and a second tick at the same moment fires nothing", async () => {
    const rule = await seedRule(fx, {
      projectId: fx.alpha,
      trigger: { type: "schedule", config: { frequency: "daily", time: "09:00", timeZone: "Europe/London" } },
    });
    const due = new Date("2027-03-01T09:00:00Z");
    await prisma.workflowRule.update({ where: { id: rule.ruleId }, data: { nextRunAt: due } });
    const now = new Date("2027-03-01T09:00:30Z");

    await runScheduleTick(prisma, { now, state: { scannedAt: new Map() } });
    await runScheduleTick(prisma, { now, state: { scannedAt: new Map() } });

    await expectRunOnce(rule, await runCaptured());
  });
});

// ─── task.due_soon and task.overdue (T059) ──────────────────────────────────

describe("task.due_soon and task.overdue", () => {
  const now = new Date("2027-03-01T10:00:00Z");

  it("a task that falls within the chosen days fires the due-soon rule once", async () => {
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.due_soon", config: { days: 2 } } });
    await makeTask(fx, { dueDate: new Date(now.getTime() + 24 * 3_600_000) });

    await runTimedScan(prisma, { now });
    await runTimedScan(prisma, { now });

    await expectRunOnce(rule, await runCaptured());
  });

  it("a task that became overdue after the overdue rule was saved fires it once", async () => {
    const rule = await seedRule(fx, { projectId: fx.alpha, trigger: { type: "task.overdue" } });
    await makeTask(fx, { dueDate: new Date(now.getTime() - 2 * 60_000) });

    await runTimedScan(prisma, { now });
    await runTimedScan(prisma, { now });

    await expectRunOnce(rule, await runCaptured());
  });
});

// ─── webhook.received (T060) ────────────────────────────────────────────────

describe("webhook.received", () => {
  it("a delivery to the chosen endpoint fires the rule once", async () => {
    const endpoint = await prisma.webhookEndpoint.create({
      data: {
        workspaceId: fx.workspaceId,
        name: "Inbound",
        secret: "e2e-webhook-secret-0123456789",
        events: ["inbound"],
        isInbound: true,
        isActive: true,
        requireSignature: true,
      },
    });
    const rule = await seedRule(fx, {
      projectId: null,
      trigger: { type: "webhook.received", config: { endpointId: endpoint.id } },
    });
    const payload = { order: 7 };
    const delivery = await prisma.webhookDelivery.create({
      data: { endpointId: endpoint.id, event: "inbound", payload, statusCode: 200, attempt: 1, deliveredAt: new Date() },
    });

    await processWebhookDelivery(prisma, {
      deliveryId: delivery.id,
      endpointId: endpoint.id,
      payload,
      headers: { "x-custom-header": "kept" },
    });

    await expectRunOnce(rule, await runCaptured());
  });

  it("a project-scoped workflow's webhook rule fires: a webhook names no project, so it is not in another one", async () => {
    const endpoint = await prisma.webhookEndpoint.create({
      data: {
        workspaceId: fx.workspaceId,
        name: "Project inbound",
        secret: "e2e-project-webhook-secret-0123",
        events: ["inbound"],
        isInbound: true,
        isActive: true,
        requireSignature: true,
      },
    });
    const rule = await seedRule(fx, {
      projectId: fx.alpha,
      trigger: { type: "webhook.received", config: { endpointId: endpoint.id } },
    });
    const payload = { order: 8 };
    const delivery = await prisma.webhookDelivery.create({
      data: { endpointId: endpoint.id, event: "inbound", payload, statusCode: 200, attempt: 1, deliveredAt: new Date() },
    });

    await processWebhookDelivery(prisma, { deliveryId: delivery.id, endpointId: endpoint.id, payload });

    await expectRunOnce(rule, await runCaptured());
  });
});

// ─── Release gate: coverage (SC-001) ────────────────────────────────────────

describe("release gate: every trigger is covered or pending", () => {
  it("each trigger type is covered by a case here, or pending with its task, and not both", () => {
    const known: readonly string[] = workflowV2.TRIGGER_TYPES;
    const problems: string[] = [];

    for (const type of known) {
      const covered = COVERED.has(type);
      const pending = Object.keys(PENDING).includes(type);
      if (covered && pending) problems.push(`${type}: in both COVERED and PENDING`);
      if (!covered && !pending) problems.push(`${type}: in neither COVERED nor PENDING`);
    }
    for (const key of [...COVERED, ...Object.keys(PENDING)]) {
      if (!known.includes(key)) problems.push(`${key}: not a trigger type`);
    }

    expect(problems).toEqual([]);
  });

  it("no trigger is pending at the release gate (T127): every catalogue trigger has a producer and a case", () => {
    expect(Object.keys(PENDING)).toEqual([]);
  });
});
