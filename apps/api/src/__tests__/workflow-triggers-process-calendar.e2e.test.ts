/**
 * Spec 080, T075 and T076: the process-completion and calendar-event triggers reach their rules end
 * to end. Companion to workflow-triggers.e2e.test.ts, which keeps its own PENDING list.
 *
 * The same harness runs the cases (see workflow-triggers.harness.ts):
 *   - `lib/queues.js` is mocked, so the publisher's jobs are captured in memory;
 *   - `runCaptured()` runs them through the real runner;
 *   - the rule's only step is a recorder, so "the rule ran" is a recording.
 */
import { describe, it, beforeEach, afterEach, afterAll, vi } from "vitest";
import { prisma } from "./setup.js";
import { seedProcessFixture, type ProcessSeedResult } from "./fixtures/process-template.js";
import { triggerInstance, submitStep } from "../services/form-process/engine.service.js";
import { createEvent } from "../services/calendar/calendar-event.service.js";
import { teardownAuthzHarness } from "../routes/__tests__/authz-harness.js";
import {
  buildFixture,
  expectNoRun,
  expectRunOnce,
  installRecorder,
  resetCapture,
  runCaptured,
  seedRule,
  uniq,
  uninstallRecorder,
  type Fixture,
} from "./workflow-triggers.harness.js";

// The publisher's `workflow-rules` queue is captured in memory (see the capture module).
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

beforeEach(async () => {
  await resetCapture();
  installRecorder();
});

afterEach(() => {
  uninstallRecorder();
});

afterAll(async () => {
  await teardownAuthzHarness();
});

// ─── Process completion (T075) ──────────────────────────────────────────────

/** Trigger form values, every required field non-null (as the engine's own tests use them). */
function triggerValues(): Record<string, unknown> {
  return {
    activity_name: "Holiday Promo",
    department_owner: "ecommerce_lead",
    account: "B2C",
    request_date: "2026-04-26",
    activity_objective: "Drive seasonal traffic",
    channel: "WhatsApp",
    activity_type: "Promo",
    communication_type: "Broadcast",
    template_category: "Seasonal",
    trigger: "manual",
    target_outcomes: "10% lift",
    start_date: "2026-05-01",
    end_date: "2026-05-15",
  };
}

/**
 * Starts one instance of the sample process and walks it to its terminal step, so the completion goes
 * through the engine's submit path (the one that publishes).
 */
async function completeOneProcess(seeded: ProcessSeedResult): Promise<void> {
  const started = await unwrap(triggerInstance(prisma, seeded.templateId, seeded.userId, triggerValues()));
  const id = started.instanceId;
  for (const [nodeRef, values] of [
    ["stage_2_audience", {}],
    ["stage_3_design", { promotion_required: true }],
    ["stage_4_promotion", {}],
    ["stage_5_message", {}],
    ["stage_6_testing", {}],
    ["stage_7_publish", {}],
  ] as const) {
    await unwrap(submitStep(prisma, id, nodeRef, seeded.userId, `sub-${nodeRef}`, { ...values }));
  }
}

/** The engine's result, or the error it reported: a failed step fails the case with its reason. */
async function unwrap<T>(p: Promise<{ data?: T; error?: string; message?: string }>): Promise<T> {
  const r = await p;
  if (r.error) throw new Error(`engine error: ${r.error} - ${r.message}`);
  if (!r.data) throw new Error("engine returned no data");
  return r.data;
}

/**
 * The sample fixture's workspace and owner, as a Fixture for seedRule. seedRule reads only the
 * workspace and the owner, so the rest of the two-workspace fixture is left as it is.
 */
async function processFixture(seeded: ProcessSeedResult): Promise<Fixture> {
  const fx = await buildFixture();
  return { ...fx, workspaceId: seeded.workspaceId, ownerId: seeded.userId };
}

describe("form_process.instance_completed", () => {
  it("a workspace rule runs once when a process instance completes", async () => {
    const seeded = await seedProcessFixture(prisma);
    const fx = await processFixture(seeded);
    const rule = await seedRule(fx, {
      projectId: null,
      trigger: { type: "form_process.instance_completed", config: {} },
    });

    await completeOneProcess(seeded);

    const outcomes = await runCaptured();
    await expectRunOnce(rule, outcomes);
  });

  it("a rule for another process template does not run", async () => {
    const seeded = await seedProcessFixture(prisma);
    const fx = await processFixture(seeded);
    const rule = await seedRule(fx, {
      projectId: null,
      trigger: { type: "form_process.instance_completed", config: { templateId: uniq("other-template") } },
    });

    await completeOneProcess(seeded);

    const outcomes = await runCaptured();
    await expectNoRun(rule, outcomes);
  });
});

// ─── Calendar event created (T076) ──────────────────────────────────────────

/** A workspace sub-calendar the fixture's owner can create events in. */
async function makeSubCalendar(fx: Fixture, name: string): Promise<string> {
  const sub = await prisma.subCalendar.create({
    data: {
      workspaceId: fx.workspaceId,
      createdById: fx.ownerId,
      name: uniq(name),
      color: "#7C6FF7",
      scope: "WORKSPACE",
    },
  });
  return sub.id;
}

describe("calendar.event_created", () => {
  it("a rule on a sub-calendar runs once when an event is created in it", async () => {
    const fx = await buildFixture();
    const calendar = await makeSubCalendar(fx, "Launches");
    const rule = await seedRule(fx, {
      projectId: null,
      trigger: { type: "calendar.event_created", config: { subCalendarId: calendar } },
    });

    const created = await createEvent(
      prisma,
      null,
      calendar,
      { title: "Launch day", startDate: "2026-05-01" },
      { userId: fx.ownerId, role: "OWNER" },
    );
    if (!created.ok) throw new Error(`createEvent failed: ${JSON.stringify(created.error)}`);

    const outcomes = await runCaptured();
    await expectRunOnce(rule, outcomes);
  });

  it("a rule on another sub-calendar does not run", async () => {
    const fx = await buildFixture();
    const calendar = await makeSubCalendar(fx, "Launches");
    const otherCalendar = await makeSubCalendar(fx, "Holidays");
    const rule = await seedRule(fx, {
      projectId: null,
      trigger: { type: "calendar.event_created", config: { subCalendarId: otherCalendar } },
    });

    const created = await createEvent(
      prisma,
      null,
      calendar,
      { title: "Launch day", startDate: "2026-05-01" },
      { userId: fx.ownerId, role: "OWNER" },
    );
    if (!created.ok) throw new Error(`createEvent failed: ${JSON.stringify(created.error)}`);

    const outcomes = await runCaptured();
    await expectNoRun(rule, outcomes);
  });
});
