/**
 * Integration tests for the SLA worker breach path.
 *
 * Strategy: seed an instance with the sample fixture, then directly mutate its
 * triggeredAt/slaDeadline so a known elapsed% has crossed (or not crossed)
 * the policy thresholds. Call runSlaPassNow() and assert on the resulting
 * instance state (status, slaBreachedAt, transitionLog markers).
 *
 * No time mocking — we move the deadline window relative to "now" and the
 * worker computes elapsedPct correctly. This keeps the tests deterministic
 * without mocking globals.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { seedProcessFixture } from "../../__tests__/fixtures/process-template.js";
import { triggerInstance } from "../../services/form-process/engine.service.js";
import { runSlaPassNow } from "../process-sla.worker.js";
import type { TransitionLogEntry } from "@axon/shared-types";

/**
 * Fast-forward an instance's perceived elapsed%. We do this by REWINDING
 * triggeredAt while keeping slaDeadline the same. A 168h SLA with
 * triggered=now-150h means elapsedPct = 150/168 ≈ 89% (over the 80%
 * threshold but under 100%).
 */
async function setElapsedPct(instanceId: string, pct: number, totalHours = 168): Promise<void> {
  const totalMs = totalHours * 3600 * 1000;
  const now = Date.now();
  const elapsedMs = (pct / 100) * totalMs;
  const triggered = new Date(now - elapsedMs);
  const deadline = new Date(triggered.getTime() + totalMs);
  await prisma.formProcessInstance.update({
    where: { id: instanceId },
    data: { triggeredAt: triggered, slaDeadline: deadline },
  });
}

async function getTransitionLog(instanceId: string): Promise<TransitionLogEntry[]> {
  const inst = await prisma.formProcessInstance.findUniqueOrThrow({ where: { id: instanceId } });
  return (inst.transitionLog as unknown as TransitionLogEntry[]) ?? [];
}

async function getStatus(instanceId: string): Promise<{ status: string; slaBreachedAt: Date | null }> {
  const inst = await prisma.formProcessInstance.findUniqueOrThrow({ where: { id: instanceId } });
  return { status: inst.status, slaBreachedAt: inst.slaBreachedAt };
}

describe("SLA worker breach path", () => {
  let instanceId: string;
  let templateId: string;

  beforeEach(async () => {
    const seeded = await seedProcessFixture(prisma);
    templateId = seeded.templateId;
    const result = await triggerInstance(prisma, templateId, seeded.userId, {
      activity_name: "SLA Test",
      department_owner: "ecommerce_lead",
      account: "B2C",
      request_date: "2026-04-26",
      activity_objective: "test",
      channel: "WhatsApp",
      activity_type: "Promo",
      communication_type: "Broadcast",
      template_category: "Seasonal",
      trigger: "manual",
      target_outcomes: "test",
      start_date: "2026-05-01",
      end_date: "2026-05-15",
    });
    if ("error" in result) throw new Error(`trigger failed: ${result.error}`);
    instanceId = result.data.instanceId;
  });

  // Catches: worker fires escalation prematurely. With elapsed at 50% and
  // thresholds [80, 100, 150], no actions should run — no transitionLog
  // entry, no status change.
  it("no threshold crossed → no sla_milestone entries added", async () => {
    await setElapsedPct(instanceId, 50);
    const before = await getTransitionLog(instanceId);

    await runSlaPassNow();

    const after = await getTransitionLog(instanceId);
    const slaEntries = after.filter((t) => (t.trigger as unknown as string) === "sla_milestone");
    expect(slaEntries.length).toBe(0);
    // No new entries of any kind (the worker shouldn't append anything when nothing crossed)
    expect(after.length).toBe(before.length);
  });

  // Catches: 80% threshold not detected. The default policy fires
  // remind_assignee at 80%; after the pass, transitionLog should carry
  // an "sla_milestone" entry with comment="80".
  it("crossing 80% threshold appends sla_milestone[80] to transitionLog", async () => {
    await setElapsedPct(instanceId, 85); // safely past 80, under 100
    await runSlaPassNow();

    const log = await getTransitionLog(instanceId);
    const milestone80 = log.find(
      (t) => (t.trigger as unknown as string) === "sla_milestone" && Number(t.comment) === 80,
    );
    expect(milestone80).toBeDefined();

    const status = await getStatus(instanceId);
    // Only remind_assignee fires at 80% — instance status unchanged
    expect(status.status).toBe("ACTIVE");
    expect(status.slaBreachedAt).toBeNull();
  });

  // Catches: 100% threshold not detected, OR fires before 80% has been
  // marked. Crossing in one pass should record BOTH 80 and 100.
  it("crossing 100% threshold records 80 + 100 milestones (in-order)", async () => {
    await setElapsedPct(instanceId, 110);
    await runSlaPassNow();

    const log = await getTransitionLog(instanceId);
    const slaThresholds = log
      .filter((t) => (t.trigger as unknown as string) === "sla_milestone")
      .map((t) => Number(t.comment))
      .sort((a, b) => a - b);
    expect(slaThresholds).toEqual([80, 100]);

    // status STILL not flagged — flag_instance fires only at 150%
    const status = await getStatus(instanceId);
    expect(status.status).toBe("ACTIVE");
    expect(status.slaBreachedAt).toBeNull();
  });

  // Catches: 150% threshold doesn't actually flip status to SLA_BREACHED,
  // OR doesn't set slaBreachedAt. This is the user-visible breach signal
  // that the at-risk dashboard widget surfaces.
  it("crossing 150% threshold flips status to SLA_BREACHED with timestamp", async () => {
    await setElapsedPct(instanceId, 160);
    await runSlaPassNow();

    const status = await getStatus(instanceId);
    expect(status.status).toBe("SLA_BREACHED");
    expect(status.slaBreachedAt).not.toBeNull();
    // slaBreachedAt should be roughly "now" (within 1 minute of test start)
    expect(Math.abs(Date.now() - status.slaBreachedAt!.getTime())).toBeLessThan(60_000);

    // All 3 milestones recorded
    const log = await getTransitionLog(instanceId);
    const slaThresholds = log
      .filter((t) => (t.trigger as unknown as string) === "sla_milestone")
      .map((t) => Number(t.comment))
      .sort((a, b) => a - b);
    expect(slaThresholds).toEqual([80, 100, 150]);
  });

  // Catches: dedupe broken. Running the worker twice over the same instance
  // shouldn't re-fire actions — sla_milestone entries should be idempotent.
  it("running the worker twice doesn't duplicate sla_milestone entries", async () => {
    await setElapsedPct(instanceId, 110);
    await runSlaPassNow();
    const after1 = await getTransitionLog(instanceId);
    await runSlaPassNow();
    const after2 = await getTransitionLog(instanceId);

    const count1 = after1.filter((t) => (t.trigger as unknown as string) === "sla_milestone").length;
    const count2 = after2.filter((t) => (t.trigger as unknown as string) === "sla_milestone").length;
    expect(count2).toBe(count1); // no new entries on the second run
  });

  // Catches: SLA_BREACHED status flip not idempotent. After the instance
  // is already SLA_BREACHED, the worker must not flip slaBreachedAt to
  // a fresh timestamp on every subsequent run (would corrupt the audit
  // trail for "when did this breach").
  it("re-running after SLA_BREACHED preserves the original slaBreachedAt", async () => {
    await setElapsedPct(instanceId, 160);
    await runSlaPassNow();
    const first = await getStatus(instanceId);
    expect(first.status).toBe("SLA_BREACHED");

    // Wait a tick, then re-run. slaBreachedAt should not move.
    await new Promise((r) => setTimeout(r, 30));
    await runSlaPassNow();
    const second = await getStatus(instanceId);
    expect(second.slaBreachedAt!.getTime()).toBe(first.slaBreachedAt!.getTime());
  });
});
