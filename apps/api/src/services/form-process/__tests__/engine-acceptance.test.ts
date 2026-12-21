/**
 * Engine acceptance tests — real-DB integration tests verifying engine
 * runtime behavior against the sample process template's actual
 * DAG patterns. These exercise paths previously validated only by
 * the manual acceptance run.
 *
 * Each test seeds the sample fixture (~200ms), then drives the engine
 * through a specific transition, then asserts on the resulting DB
 * state (instance status, active nodes, completed nodes, transitionLog,
 * activeAssigneeIds, master-record name).
 *
 * "This catches X" descriptions per test in the inline comment above
 * each `it(...)` block.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { seedProcessFixture, type ProcessSeedResult } from "../../../__tests__/fixtures/process-template.js";
import { triggerInstance, submitStep, rejectStep, cancelInstance } from "../engine.service.js";
import type { NodeState, CompletedNodeEntry, TransitionLogEntry } from "@axon/shared-types";

let seeded: ProcessSeedResult;

beforeEach(async () => {
  seeded = await seedProcessFixture(prisma);
});

/** Trigger form values — every required field non-null so triggerInstance
 *  doesn't blow up on validation. */
function triggerValues(overrides: Record<string, unknown> = {}): Record<string, unknown> {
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
    ...overrides,
  };
}

async function getInstanceState(instanceId: string) {
  const inst = await prisma.formProcessInstance.findUniqueOrThrow({ where: { id: instanceId } });
  return {
    inst,
    nodeStates: inst.nodeStates as unknown as NodeState[],
    completedNodes: inst.completedNodes as unknown as CompletedNodeEntry[],
    transitionLog: inst.transitionLog as unknown as TransitionLogEntry[],
    activeNodeRefs: inst.activeNodeRefs as unknown as string[],
  };
}

async function unwrap<T>(p: Promise<{ data?: T; error?: string; message?: string }>): Promise<T> {
  const r = await p;
  if (r.error) throw new Error(`engine error: ${r.error} - ${r.message}`);
  if (!r.data) throw new Error(`engine returned no data`);
  return r.data;
}

// ─── triggerInstance ────────────────────────────────────────────

describe("triggerInstance", () => {
  // Catches: trigger doesn't activate the first downstream node. Without
  // walkForward firing on trigger, the instance comes up ACTIVE but with
  // nothing to do, requiring manual unstick.
  it("activates the immediate forward neighbours of the trigger node", async () => {
    const r = await unwrap(triggerInstance(prisma, seeded.templateId, seeded.userId, triggerValues()));
    // stage_1_goals → stage_2_audience and stage_1_goals → stage_3_design (both forward, no condition)
    expect(new Set(r.activeNodes)).toEqual(new Set(["stage_2_audience", "stage_3_design"]));
    const state = await getInstanceState(r.instanceId);
    expect(state.inst.status).toBe("ACTIVE");
  });

  // Catches: nameTemplate renderer regression — master record's source
  // entity name must be derived from the trigger submission. Without it,
  // master tables become opaque CUIDs.
  it("renders nameTemplate into the master record's sourceEntityName", async () => {
    const r = await unwrap(triggerInstance(prisma, seeded.templateId, seeded.userId, triggerValues({
      activity_name: "Mother's Day Cross-Sell",
    })));
    const master = await prisma.baseRecord.findUniqueOrThrow({ where: { id: r.masterRecordId } });
    // Template is "{{activity_name}} — {{department_owner}}"
    expect(master.sourceEntityName).toBe("Mother's Day Cross-Sell — ecommerce_lead");
  });
});

// ─── submitStep — single-step transitions + parallel branches ───

describe("submitStep — parallel branches and conditional skip", () => {
  // Catches: parallel-branch fan-out regressing. Already covered as a
  // side-effect of triggerInstance, but here we re-confirm via the dedicated
  // submit path because the engine code paths are different.
  it("submitting stage_2 alone leaves stage_5 inactive (wait_all on stage_5)", async () => {
    const r = await unwrap(triggerInstance(prisma, seeded.templateId, seeded.userId, triggerValues()));
    // Submit stage_2 — stage_5 has incoming from stage_2 AND stage_4 with wait_all
    const stage2Sub = await unwrap(submitStep(prisma, r.instanceId, "stage_2_audience", seeded.userId, "sub-2", {}));
    expect(stage2Sub.activatedNodes).toEqual([]); // wait_all blocks stage_5 until stage_4 also done
    const state = await getInstanceState(r.instanceId);
    expect(state.activeNodeRefs).toContain("stage_3_design");
    expect(state.activeNodeRefs).not.toContain("stage_5_message");
  });

  // Catches: conditional-skip regressing — the FORWARD-or-SKIP edge pair
  // gated on promotion_required. With promotion_required=true, stage_4
  // must activate as a normal forward.
  it("submitting stage_3 with promotion_required=true activates stage_4 (forward path)", async () => {
    const r = await unwrap(triggerInstance(prisma, seeded.templateId, seeded.userId, triggerValues()));
    await unwrap(submitStep(prisma, r.instanceId, "stage_2_audience", seeded.userId, "sub-2", {}));
    const stage3Sub = await unwrap(submitStep(prisma, r.instanceId, "stage_3_design", seeded.userId, "sub-3", {
      promotion_required: true,
    }));
    expect(stage3Sub.activatedNodes).toContain("stage_4_promotion");
    expect(stage3Sub.skippedNodes).not.toContain("stage_4_promotion");
  });

  // Catches: the SKIP edge silently treated as a regular forward (the
  // exact bug the §7 wait_all interaction was supposed to prevent).
  // promotion_required=false must skip stage_4.
  it("submitting stage_3 with promotion_required=false marks stage_4 skipped", async () => {
    const r = await unwrap(triggerInstance(prisma, seeded.templateId, seeded.userId, triggerValues()));
    await unwrap(submitStep(prisma, r.instanceId, "stage_2_audience", seeded.userId, "sub-2", {}));
    const stage3Sub = await unwrap(submitStep(prisma, r.instanceId, "stage_3_design", seeded.userId, "sub-3", {
      promotion_required: false,
    }));
    expect(stage3Sub.skippedNodes).toContain("stage_4_promotion");
    const state = await getInstanceState(r.instanceId);
    const stage4 = state.nodeStates.find((s) => s.ref === "stage_4_promotion");
    expect(stage4?.status).toBe("skipped");
  });
});

// ─── wait_all join semantics ────────────────────────────────────

describe("submitStep — wait_all join semantics", () => {
  // Catches: wait_all join firing prematurely (without all incoming
  // edges complete). stage_5 is wait_all on stage_2 + stage_4 — it must
  // not activate until both feed-ins are done/skipped.
  it("stage_5 waits for both stage_2 AND stage_4 (or skip) before activating", async () => {
    const r = await unwrap(triggerInstance(prisma, seeded.templateId, seeded.userId, triggerValues()));
    // Submit stage_2 — stage_5 still waits on stage_4
    await unwrap(submitStep(prisma, r.instanceId, "stage_2_audience", seeded.userId, "sub-2", {}));
    let state = await getInstanceState(r.instanceId);
    expect(state.activeNodeRefs).not.toContain("stage_5_message");

    // Submit stage_3 with promotion_required=true → stage_4 activates
    await unwrap(submitStep(prisma, r.instanceId, "stage_3_design", seeded.userId, "sub-3", { promotion_required: true }));
    state = await getInstanceState(r.instanceId);
    expect(state.activeNodeRefs).toContain("stage_4_promotion");
    expect(state.activeNodeRefs).not.toContain("stage_5_message"); // still waits

    // Submit stage_4 → wait_all join releases stage_5
    const stage4Sub = await unwrap(submitStep(prisma, r.instanceId, "stage_4_promotion", seeded.userId, "sub-4", {}));
    expect(stage4Sub.activatedNodes).toContain("stage_5_message");
  });

  // Catches: skipped nodes not counting as "satisfied" for wait_all join.
  // If stage_4 is skipped and stage_2 is submitted, stage_5 must still
  // unblock — otherwise the conditional-skip path strands the instance.
  it("a skipped node satisfies wait_all (stage_5 activates after stage_2 + skipped stage_4)", async () => {
    const r = await unwrap(triggerInstance(prisma, seeded.templateId, seeded.userId, triggerValues()));
    await unwrap(submitStep(prisma, r.instanceId, "stage_2_audience", seeded.userId, "sub-2", {}));
    // promotion_required=false skips stage_4; stage_5 should activate as a
    // side-effect of the skip (not waiting for an "active" stage_4 submission).
    const stage3Sub = await unwrap(submitStep(prisma, r.instanceId, "stage_3_design", seeded.userId, "sub-3", {
      promotion_required: false,
    }));
    expect(stage3Sub.activatedNodes).toContain("stage_5_message");
  });
});

// ─── Back-transitions and downstream invalidation ───────────────

describe("rejectStep — back-edges and downstream invalidation", () => {
  // Get to a state where stage_7_publish is active, ready for reject.
  async function driveToTerminal() {
    const r = await unwrap(triggerInstance(prisma, seeded.templateId, seeded.userId, triggerValues()));
    await unwrap(submitStep(prisma, r.instanceId, "stage_2_audience", seeded.userId, "sub-2", {}));
    await unwrap(submitStep(prisma, r.instanceId, "stage_3_design", seeded.userId, "sub-3", { promotion_required: true }));
    await unwrap(submitStep(prisma, r.instanceId, "stage_4_promotion", seeded.userId, "sub-4", {}));
    await unwrap(submitStep(prisma, r.instanceId, "stage_5_message", seeded.userId, "sub-5", {}));
    await unwrap(submitStep(prisma, r.instanceId, "stage_6_testing", seeded.userId, "sub-6", {}));
    return r.instanceId;
  }

  // Catches: rejectStep failing to reactivate the back-target node.
  // Without it, "reject from publish back to message" leaves the instance
  // hung — no node is active to act on.
  it("reject from stage_7 → stage_5 reactivates stage_5", async () => {
    const instanceId = await driveToTerminal();
    await unwrap(rejectStep(prisma, instanceId, "stage_7_publish", "stage_5_message", seeded.userId));
    const state = await getInstanceState(instanceId);
    expect(state.activeNodeRefs).toContain("stage_5_message");
    const stage5 = state.nodeStates.find((s) => s.ref === "stage_5_message");
    expect(stage5?.status).toBe("active");
  });

  // Catches: the invalidatesDownstream array being silently ignored on
  // back-edges. The spec on stage_7 → stage_5 says invalidates=[stage_6].
  // After rejection, stage_6 must be marked stale so the operator knows
  // they need to redo testing after the message is corrected.
  it("reject from stage_7 → stage_5 marks stage_6 stale (invalidatesDownstream honored)", async () => {
    const instanceId = await driveToTerminal();
    await unwrap(rejectStep(prisma, instanceId, "stage_7_publish", "stage_5_message", seeded.userId));
    const state = await getInstanceState(instanceId);
    const stage6 = state.nodeStates.find((s) => s.ref === "stage_6_testing");
    expect(stage6?.status).toBe("stale");
  });

  // Catches: a back-edge WITHOUT invalidatesDownstream still leaving
  // unrelated nodes stale. The stage_7 → stage_6 back-edge has no
  // invalidatesDownstream, so it should ONLY reactivate stage_6 and
  // leave everything else alone.
  it("reject from stage_7 → stage_6 (no invalidates) reactivates only stage_6", async () => {
    const instanceId = await driveToTerminal();
    await unwrap(rejectStep(prisma, instanceId, "stage_7_publish", "stage_6_testing", seeded.userId));
    const state = await getInstanceState(instanceId);
    expect(state.activeNodeRefs).toContain("stage_6_testing");
    expect(state.activeNodeRefs).not.toContain("stage_5_message");
    const stage5 = state.nodeStates.find((s) => s.ref === "stage_5_message");
    expect(stage5?.status).toBe("completed"); // still completed, not invalidated
  });
});

// ─── Revision tracking ──────────────────────────────────────────

describe("submitStep — revision tracking across re-submissions", () => {
  // Catches: revisionNumber not incrementing on re-submit. Without it,
  // the audit trail loses fidelity ("which version of the message was the
  // problem?") and the engine can't tell first-pass from rework.
  it("re-submitting after a back-transition increments revisionNumber and appends to submissions[]", async () => {
    const r = await unwrap(triggerInstance(prisma, seeded.templateId, seeded.userId, triggerValues()));
    await unwrap(submitStep(prisma, r.instanceId, "stage_2_audience", seeded.userId, "sub-2", {}));
    await unwrap(submitStep(prisma, r.instanceId, "stage_3_design", seeded.userId, "sub-3", { promotion_required: true }));
    await unwrap(submitStep(prisma, r.instanceId, "stage_4_promotion", seeded.userId, "sub-4", {}));
    await unwrap(submitStep(prisma, r.instanceId, "stage_5_message", seeded.userId, "sub-5-v1", {}));
    await unwrap(submitStep(prisma, r.instanceId, "stage_6_testing", seeded.userId, "sub-6", {}));
    // Reject from stage_7 back to stage_5 (invalidates stage_6).
    await unwrap(rejectStep(prisma, r.instanceId, "stage_7_publish", "stage_5_message", seeded.userId));
    // Re-submit stage_5 — second submission should carry revisionNumber 2.
    await unwrap(submitStep(prisma, r.instanceId, "stage_5_message", seeded.userId, "sub-5-v2", {}));
    const state = await getInstanceState(r.instanceId);
    const stage5 = state.nodeStates.find((s) => s.ref === "stage_5_message");
    expect(stage5?.submissions.length).toBe(2);
    expect(stage5?.submissions[0]?.revisionNumber).toBe(1);
    expect(stage5?.submissions[1]?.revisionNumber).toBe(2);
    expect(stage5?.currentRevision).toBe(2);
  });
});

// ─── Terminal completion ────────────────────────────────────────

describe("submitStep — terminal completion", () => {
  // Catches: terminal node submission not transitioning instance to
  // COMPLETED. Without this, finished instances sit ACTIVE forever and
  // appear in the at-risk dashboard widget.
  it("submitting the terminal node marks instance COMPLETED with completedAt set", async () => {
    const r = await unwrap(triggerInstance(prisma, seeded.templateId, seeded.userId, triggerValues()));
    await unwrap(submitStep(prisma, r.instanceId, "stage_2_audience", seeded.userId, "sub-2", {}));
    await unwrap(submitStep(prisma, r.instanceId, "stage_3_design", seeded.userId, "sub-3", { promotion_required: true }));
    await unwrap(submitStep(prisma, r.instanceId, "stage_4_promotion", seeded.userId, "sub-4", {}));
    await unwrap(submitStep(prisma, r.instanceId, "stage_5_message", seeded.userId, "sub-5", {}));
    await unwrap(submitStep(prisma, r.instanceId, "stage_6_testing", seeded.userId, "sub-6", {}));
    const final = await unwrap(submitStep(prisma, r.instanceId, "stage_7_publish", seeded.userId, "sub-7", {}));
    expect(final.instanceStatus).toBe("COMPLETED");
    const state = await getInstanceState(r.instanceId);
    expect(state.inst.completedAt).toBeTruthy();
    expect(state.activeNodeRefs).toEqual([]);
  });
});

// ─── cancelInstance ─────────────────────────────────────────────

describe("cancelInstance", () => {
  // Catches: cancellation leaving the instance in a half-cancelled state
  // — the at-risk widget would still escalate, the search would still
  // surface it as actionable, the assignee feed would still show it.
  it("cancels an active instance: status CANCELLED, activeAssigneeIds drained", async () => {
    const r = await unwrap(triggerInstance(prisma, seeded.templateId, seeded.userId, triggerValues()));
    await unwrap(cancelInstance(prisma, r.instanceId));
    const state = await getInstanceState(r.instanceId);
    expect(state.inst.status).toBe("CANCELLED");
    expect(state.inst.cancelledAt).toBeTruthy();
    expect(state.activeNodeRefs).toEqual([]);
    expect(state.inst.activeAssigneeIds).toEqual([]);
  });
});

// ─── Search-index maintenance ───────────────────────────────────

describe("search-index column maintenance", () => {
  // Catches: refreshIndexColumns regression — activeAssigneeIds must
  // reflect currently-active assignees so /my-work and the assignee
  // filter on the instance list endpoint can find the instance.
  it("activeAssigneeIds is populated after triggerInstance and updates after submit", async () => {
    const r = await unwrap(triggerInstance(prisma, seeded.templateId, seeded.userId, triggerValues()));
    let state = await getInstanceState(r.instanceId);
    // After trigger, stage_2 + stage_3 are active and assigned to seeded.userId
    // (every role in the sample template resolves to the seeded test user).
    expect(state.inst.activeAssigneeIds).toContain(seeded.userId);

    // Submit stage_2 — it becomes completed; user still active on stage_3
    await unwrap(submitStep(prisma, r.instanceId, "stage_2_audience", seeded.userId, "sub-2", {}));
    state = await getInstanceState(r.instanceId);
    expect(state.inst.activeAssigneeIds).toContain(seeded.userId);

    // Submit stage_3 (skip stage_4) → stage_5 active, still assigned to user
    await unwrap(submitStep(prisma, r.instanceId, "stage_3_design", seeded.userId, "sub-3", { promotion_required: false }));
    state = await getInstanceState(r.instanceId);
    expect(state.inst.activeAssigneeIds).toContain(seeded.userId);
  });

  // Catches: searchBlob not capturing the master-record name. The blob
  // backs the Cmd+K palette ILIKE; without it, instances are unreachable
  // by name from the unified search.
  it("searchBlob includes the rendered master-record name (lowercased)", async () => {
    const r = await unwrap(triggerInstance(prisma, seeded.templateId, seeded.userId, triggerValues({
      activity_name: "Black Friday Mega",
    })));
    const state = await getInstanceState(r.instanceId);
    expect(state.inst.searchBlob).toBeTruthy();
    expect(state.inst.searchBlob?.toLowerCase()).toContain("black friday mega");
  });
});
