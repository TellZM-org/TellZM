/**
 * Failure handling after a run ends (spec 080, T067, R13): the consecutive count, the owner's
 * `workflow.run_failed` notice (once a UTC day per rule), the pause at ten with `workflow.rule_paused`,
 * and the error report (once a UTC hour per rule). Runs against the test database; the notification
 * and error-report calls are replaced so their number can be counted.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";
import { finishRun, startRun, FAILURE_PAUSE_THRESHOLD } from "../run.service.js";

const { dispatch, report, publish } = vi.hoisted(() => ({
  // Mirrors dispatchNotification(prisma, args): the args are read by the tests.
  dispatch: vi.fn(async (_prisma: unknown, _args: unknown): Promise<void> => undefined),
  report: vi.fn((_err: unknown, _context?: unknown): void => undefined),
  publish: vi.fn((_workspaceId: string, _workflowId: string, _sender?: string): void => undefined),
}));

vi.mock("../../notification-dispatcher.service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../notification-dispatcher.service.js")>();
  return { ...actual, dispatchNotification: dispatch };
});

vi.mock("../socket-emit.js", () => ({ publishWorkflowUpdated: publish }));

vi.mock("../../../lib/instrument.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/instrument.js")>();
  return { ...actual, reportError: report };
});

const sfx = (): string => Math.random().toString(36).slice(2, 9);

describe("T067: failure handling after a run", () => {
  let world: TwoWorkspaceWorld;
  let workflowId: string;
  let ruleId: string;

  // Seeded per test: the global setup wipes the database before every test (resetDb).
  beforeEach(async () => {
    dispatch.mockClear();
    report.mockClear();
    world = await seedTwoWorkspaces();
    const workflow = await prisma.workflow.create({
      data: {
        workspaceId: world.b.workspace.id,
        name: "Failing workflow",
        createdById: world.b.owner.id,
        ownerId: world.b.owner.id,
      },
    });
    workflowId = workflow.id;
    const rule = await prisma.workflowRule.create({
      data: {
        workflowId,
        trigger: { type: "task.created", config: {} },
        triggerType: "task.created",
        conditions: { match: "all", items: [] },
        schemaVersion: 2,
      },
    });
    ruleId = rule.id;
  });

  /** One run of the rule, started and finished at `at` with the given status. */
  async function finishOne(status: "SUCCESS" | "FAILED" | "PARTIAL", at: Date): Promise<void> {
    const eventId = `evt-${sfx()}`;
    const started = await startRun(prisma, {
      ruleId,
      workflowId,
      eventId,
      event: {
        eventId,
        type: "task.created",
        workspaceId: world.b.workspace.id,
        projectId: null,
        actorId: world.b.owner.id,
        item: { kind: "task", id: null },
        data: {},
      },
      definitionHash: "hash",
      causedByWorkflowId: null,
      startedAt: at,
    });
    await finishRun(prisma, started.run.id, {
      status,
      finishedAt: at,
      durationMs: 1,
      error: status === "FAILED" ? "a step failed" : null,
    });
  }

  function typedCalls(typeKey: string): number {
    return dispatch.mock.calls.filter((call) => {
      const args = call[1] as { typeKey?: string } | undefined;
      return args?.typeKey === typeKey;
    }).length;
  }

  function errorReportCalls(): number {
    return report.mock.calls.length;
  }

  it("two failures on the same UTC day send one run_failed notice to the owner", async () => {
    await finishOne("FAILED", new Date("2026-12-10T08:00:00Z"));
    await finishOne("FAILED", new Date("2026-12-10T20:00:00Z"));

    expect(await prisma.workflowNotice.count({ where: { ruleId, kind: "run_failed" } })).toBe(1);
    expect(typedCalls("workflow.run_failed")).toBe(1);
    const first = dispatch.mock.calls[0]?.[1] as { userId?: string; workspaceId?: string } | undefined;
    expect(first?.userId).toBe(world.b.owner.id);
    expect(first?.workspaceId).toBe(world.b.workspace.id);
  });

  it("a failure on the next UTC day sends a second run_failed notice", async () => {
    await finishOne("FAILED", new Date("2026-12-10T23:30:00Z"));
    await finishOne("PARTIAL", new Date("2026-12-11T00:30:00Z"));

    expect(await prisma.workflowNotice.count({ where: { ruleId, kind: "run_failed" } })).toBe(2);
    expect(typedCalls("workflow.run_failed")).toBe(2);
  });

  it("a success resets the consecutive count to zero", async () => {
    const day = new Date("2026-12-10T08:00:00Z");
    await finishOne("FAILED", day);
    await finishOne("FAILED", day);
    await finishOne("PARTIAL", day);
    expect((await prisma.workflowRule.findUniqueOrThrow({ where: { id: ruleId } })).consecutiveFailures).toBe(3);

    await finishOne("SUCCESS", day);
    expect((await prisma.workflowRule.findUniqueOrThrow({ where: { id: ruleId } })).consecutiveFailures).toBe(0);
  });

  it("the tenth failure in a row pauses the rule with reason failures and notifies the owner once", async () => {
    expect(FAILURE_PAUSE_THRESHOLD).toBe(10);
    // Spread over days so every failure is counted; the notice dedupe is tested above.
    for (let i = 0; i < FAILURE_PAUSE_THRESHOLD - 1; i += 1) {
      await finishOne("FAILED", new Date(Date.UTC(2026, 11, 1 + i, 12)));
    }
    let rule = await prisma.workflowRule.findUniqueOrThrow({ where: { id: ruleId } });
    expect(rule.consecutiveFailures).toBe(FAILURE_PAUSE_THRESHOLD - 1);
    expect(rule.pausedReason).toBeNull();
    expect(typedCalls("workflow.rule_paused")).toBe(0);

    await finishOne("FAILED", new Date(Date.UTC(2026, 11, 20, 12)));
    rule = await prisma.workflowRule.findUniqueOrThrow({ where: { id: ruleId } });
    expect(rule.consecutiveFailures).toBe(FAILURE_PAUSE_THRESHOLD);
    expect(rule.pausedReason).toBe("failures");
    expect(typedCalls("workflow.rule_paused")).toBe(1);

    // A later failure of a paused rule (a run that was already going) does not send the notice again.
    await finishOne("FAILED", new Date(Date.UTC(2026, 11, 21, 12)));
    expect(typedCalls("workflow.rule_paused")).toBe(1);
  });

  it("each FAILED run is reported, but at most once per rule per UTC hour", async () => {
    await finishOne("FAILED", new Date("2026-12-10T08:05:00Z"));
    await finishOne("FAILED", new Date("2026-12-10T08:55:00Z"));
    expect(errorReportCalls()).toBe(1);
    expect(await prisma.workflowNotice.count({ where: { ruleId, kind: "error_report" } })).toBe(1);

    await finishOne("FAILED", new Date("2026-12-10T09:05:00Z"));
    expect(errorReportCalls()).toBe(2);
  });

  it("the failure pause publishes workflow:updated once, after it commits (T125, M8)", async () => {
    publish.mockClear();
    for (let i = 0; i < FAILURE_PAUSE_THRESHOLD - 1; i += 1) {
      await finishOne("FAILED", new Date(Date.UTC(2026, 11, 1 + i, 12)));
    }
    // Failures short of the threshold pause nothing, so nothing is published.
    expect(publish).not.toHaveBeenCalled();

    await finishOne("FAILED", new Date(Date.UTC(2026, 11, 20, 12)));
    expect((await prisma.workflowRule.findUniqueOrThrow({ where: { id: ruleId } })).pausedReason).toBe("failures");
    // Exactly one publish, for this workflow in its workspace, and no sender (the run has none).
    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish).toHaveBeenCalledWith(world.b.workspace.id, workflowId);

    // A later failure of the already-paused rule does not pause again, so nothing more is published.
    await finishOne("FAILED", new Date(Date.UTC(2026, 11, 21, 12)));
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it("a PARTIAL run counts as a failure but is not reported as an error", async () => {
    await finishOne("PARTIAL", new Date("2026-12-10T08:05:00Z"));
    expect((await prisma.workflowRule.findUniqueOrThrow({ where: { id: ruleId } })).consecutiveFailures).toBe(1);
    expect(errorReportCalls()).toBe(0);
  });
});
