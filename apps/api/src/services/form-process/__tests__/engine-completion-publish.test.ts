// Spec 080, T075: a completed process instance publishes `form_process.instance_completed`
// once, after its write, with the person whose action completed it as the actor. A cancelled
// instance publishes nothing. Live-DB, on the sample template fixture (the terminal step is
// stage_7_publish; the fixture user is the workspace OWNER).
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { seedProcessFixture, type ProcessSeedResult } from "../../../__tests__/fixtures/process-template.js";
import { triggerInstance, submitStep, applyAction } from "../engine.service.js";
import { publishWorkflowEvents } from "../../workflow/events.js";

vi.mock("../../workflow/events.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../workflow/events.js")>();
  return {
    ...actual,
    publishWorkflowEvents: vi.fn(async () => ({ enqueued: 0, chainStopped: [] })),
  };
});

const publish = vi.mocked(publishWorkflowEvents);

/** What the form of stage 2 asks for. */
const stage2 = { segment: "studio_ops", source: "internal", size: 4 };

let seeded: ProcessSeedResult;

beforeEach(async () => {
  seeded = await seedProcessFixture(prisma);
  publish.mockClear();
});

/** Trigger form values, every required field non-null (as engine-acceptance uses them). */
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

async function unwrap<T>(p: Promise<{ data?: T; error?: string; message?: string }>): Promise<T> {
  const r = await p;
  if (r.error) throw new Error(`engine error: ${r.error} - ${r.message}`);
  if (!r.data) throw new Error("engine returned no data");
  return r.data;
}

/** Every instance_completed event the engine has published so far. */
function completionEvents() {
  return publish.mock.calls
    .flatMap((call) => call[1])
    .filter((event) => event.type === "form_process.instance_completed");
}

describe("submitStep — the terminal step publishes the completion", () => {
  it("publishes once, with the submitter as the actor", async () => {
    const r = await unwrap(triggerInstance(prisma, seeded.templateId, seeded.userId, triggerValues()));
    await unwrap(submitStep(prisma, r.instanceId, "stage_2_audience", seeded.userId, "sub-2", {}));
    await unwrap(submitStep(prisma, r.instanceId, "stage_3_design", seeded.userId, "sub-3", { promotion_required: true }));
    await unwrap(submitStep(prisma, r.instanceId, "stage_4_promotion", seeded.userId, "sub-4", {}));
    await unwrap(submitStep(prisma, r.instanceId, "stage_5_message", seeded.userId, "sub-5", {}));
    await unwrap(submitStep(prisma, r.instanceId, "stage_6_testing", seeded.userId, "sub-6", {}));
    expect(completionEvents()).toHaveLength(0);

    const final = await unwrap(submitStep(prisma, r.instanceId, "stage_7_publish", seeded.userId, "sub-7", {}));
    expect(final.instanceStatus).toBe("COMPLETED");

    const events = completionEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      type: "form_process.instance_completed",
      workspaceId: seeded.workspaceId,
      actorId: seeded.userId,
      item: { kind: "process", id: r.instanceId },
      data: { templateId: seeded.templateId },
    });
    // A process has no project of its own.
    expect(events[0]?.projectId).toBeUndefined();
    // The template's name and the instance's master record ride on the event for the app wires.
    expect(events[0]?.data).toMatchObject({ masterRecordId: expect.any(String), templateName: expect.any(String) });
  });

  it("publishes nothing for a step that does not complete the instance", async () => {
    const r = await unwrap(triggerInstance(prisma, seeded.templateId, seeded.userId, triggerValues()));
    const step = await unwrap(submitStep(prisma, r.instanceId, "stage_2_audience", seeded.userId, "sub-2", {}));
    expect(step.instanceStatus).toBe("ACTIVE");
    expect(completionEvents()).toHaveLength(0);
  });
});

describe("applyAction complete — the complete action publishes the completion", () => {
  it("publishes once, with the caller who completed the instance as the actor", async () => {
    const r = await unwrap(triggerInstance(prisma, seeded.templateId, seeded.userId, triggerValues()));
    const res = await applyAction(prisma, r.instanceId, "stage_2_audience", "complete", seeded.userId, { values: stage2 });
    expect(res).toHaveProperty("data");

    const events = completionEvents();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      actorId: seeded.userId,
      item: { kind: "process", id: r.instanceId },
      data: { templateId: seeded.templateId },
    });
  });

  it("two concurrent completes publish one event; the loser reports not active", async () => {
    const r = await unwrap(triggerInstance(prisma, seeded.templateId, seeded.userId, triggerValues()));
    const [a, b] = await Promise.all([
      applyAction(prisma, r.instanceId, "stage_2_audience", "complete", seeded.userId, { values: stage2 }),
      applyAction(prisma, r.instanceId, "stage_2_audience", "complete", seeded.userId, { values: stage2 }),
    ]);

    // Exactly one call moved the row ACTIVE -> COMPLETED; the other was refused.
    const results = [a, b];
    expect(results.filter((res) => "data" in res)).toHaveLength(1);
    // The loser either passed applyAction's early status check and lost the guarded write
    // ("Instance is not ACTIVE"), or started after the winner committed and was stopped by that
    // check ("Instance is COMPLETED; actions require ACTIVE."). Both are BAD_REQUEST and name ACTIVE.
    const refused = results.find((res) => "error" in res);
    expect(refused).toMatchObject({ error: "BAD_REQUEST" });
    expect((refused as { message: string }).message).toContain("ACTIVE");

    expect(completionEvents()).toHaveLength(1);
  });

  it("a cancelled instance publishes no completion", async () => {
    const r = await unwrap(triggerInstance(prisma, seeded.templateId, seeded.userId, triggerValues()));
    const res = await applyAction(prisma, r.instanceId, "stage_2_audience", "cancel", seeded.userId, {
      reason: "no longer needed",
    });
    expect(res).toHaveProperty("data");
    expect(completionEvents()).toHaveLength(0);
  });
});
