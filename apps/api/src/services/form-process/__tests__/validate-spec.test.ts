/**
 * Validator regression tests — every silent-failure class the prior PRs
 * eliminated gets a test asserting the validator now rejects it loudly,
 * with a structured error that includes the offending JSON path.
 *
 * Each test follows the same shape:
 *   1. Seed the sample fixture (good baseline)
 *   2. Mutate ONE thing in the spec to introduce the silent-failure
 *   3. Call validateSpec
 *   4. Assert the specific error code + that path is informative
 *
 * "This catches X" descriptions per test are in the inline comments above
 * each `it(...)` block. If a test ever passes against a deliberately-broken
 * validator (rule deleted), it's vacuous and should be removed.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { seedProcessFixture } from "../../../__tests__/fixtures/process-template.js";
import { validateSpec } from "../template.service.js";
import type { FormProcessTemplateSpec, ValidationIssue } from "@axon/shared-types";

type MutableSpec = FormProcessTemplateSpec & {
  nodes: Array<Record<string, unknown>>;
  edges: Array<Record<string, unknown>>;
};

async function loadBaseSpec(): Promise<{ workspaceId: string; spec: MutableSpec }> {
  const seeded = await seedProcessFixture(prisma);
  const tpl = await prisma.formProcessTemplate.findUniqueOrThrow({ where: { id: seeded.templateId } });
  return {
    workspaceId: seeded.workspaceId,
    spec: {
      name: tpl.name,
      nameAr: tpl.nameAr ?? undefined,
      description: tpl.description ?? undefined,
      triggerFormRef: tpl.triggerFormRef,
      masterTableId: tpl.masterTableId,
      slaHours: tpl.slaHours,
      nodes: JSON.parse(JSON.stringify(tpl.nodes)),
      edges: JSON.parse(JSON.stringify(tpl.edges)),
      nameTemplate: tpl.nameTemplate ?? undefined,
    } as MutableSpec,
  };
}

describe("validateSpec — silent-failure regression guards", () => {
  let workspaceId: string;
  let spec: MutableSpec;

  beforeEach(async () => {
    const base = await loadBaseSpec();
    workspaceId = base.workspaceId;
    spec = base.spec;
  });

  // Catches: two nodes with the same ref. Without this guard, the engine's
  // ref→state lookup is non-deterministic and downstream edge resolution
  // silently picks one node arbitrarily.
  it("rejects duplicate node refs with DUPLICATE_REF", async () => {
    spec.nodes.push({ ...spec.nodes[0] }); // dup of stage_1_goals
    const issues = await validateSpec(prisma, workspaceId, spec, null);
    expect(issues.some((i: ValidationIssue) => i.code === "DUPLICATE_REF" && i.severity === "error")).toBe(true);
  });

  // Catches: triggerFormRef pointing at a non-existent node. Without this,
  // triggerInstance fails at runtime with a confusing "trigger node not
  // found" instead of at publish time.
  it("rejects invalid triggerFormRef with INVALID_TRIGGER", async () => {
    spec.triggerFormRef = "nonexistent_stage";
    const issues = await validateSpec(prisma, workspaceId, spec, null);
    const issue = issues.find((i: ValidationIssue) => i.code === "INVALID_TRIGGER");
    expect(issue).toBeDefined();
    expect(issue?.severity).toBe("error");
    expect(issue?.path).toBe("triggerFormRef");
  });

  // Catches: orphan node — a stage that no edge points at, so the engine
  // can never reach it. Author probably forgot the wiring; loud rejection
  // beats a stage that silently never activates.
  it("rejects orphan node with ORPHAN_NODE", async () => {
    spec.nodes.push({
      ref: "ghost_stage",
      formId: spec.nodes[0]!["formId"],
      label: "Ghost",
      ownerResolver: { type: "role", roleKey: "activity_owner" },
      isTerminal: false,
    });
    const issues = await validateSpec(prisma, workspaceId, spec, null);
    const issue = issues.find((i: ValidationIssue) => i.code === "ORPHAN_NODE" && i.path.includes("ghost_stage"));
    expect(issue).toBeDefined();
    expect(issue?.severity).toBe("error");
  });

  // Catches: forward-edge cycle. Without this, walkForward can infinite-loop
  // or thrash node states on revisit. The DFS guard rejects at validation.
  it("rejects forward-edge cycles with CYCLE_DETECTED", async () => {
    // Add a back-edge as a forward edge: stage_2 → stage_1 (which already
    // points to stage_2 forward), forming a 2-node cycle.
    spec.edges.push({
      fromRef: "stage_2_audience",
      toRef: "stage_1_goals",
      kind: "forward",
      trigger: "on_submit",
    });
    const issues = await validateSpec(prisma, workspaceId, spec, null);
    expect(issues.some((i: ValidationIssue) => i.code === "CYCLE_DETECTED" && i.severity === "error")).toBe(true);
  });

  // Catches: G4 silent-failure — operator typo in edge condition (e.g. "in"
  // when "is_in" is the correct DSL operator). Pre-fix, unknown operators
  // evaluated false and left instances stuck in BLOCKED_NO_TRANSITION at
  // runtime. Now rejected at publish time with the valid alternatives.
  it("rejects unknown operator in edge condition with UNKNOWN_OPERATOR", async () => {
    spec.edges[0]!["condition"] = {
      logic: "AND",
      conditions: [{ field: "promotion_required", operator: "approximately_eq", value: true }],
    };
    const issues = await validateSpec(prisma, workspaceId, spec, null);
    const issue = issues.find((i: ValidationIssue) => i.code === "UNKNOWN_OPERATOR");
    expect(issue).toBeDefined();
    expect(issue?.severity).toBe("error");
    expect(issue?.message).toMatch(/approximately_eq/);
    // Path must surface which edge — debugging without it is hell.
    expect(issue?.path).toMatch(/edges\[0\]/);
  });

  // Catches: §5b silent-failure — onCompleteActions placed on a non-terminal
  // node. Pre-fix, the engine ignored them silently because it only fires
  // them on completion. Now rejected with a hint to use Forms v2 automations
  // instead.
  it("rejects onCompleteActions on non-terminal node with ON_COMPLETE_ON_NON_TERMINAL", async () => {
    // stage_1_goals is non-terminal (only stage_7 is terminal in the sample)
    spec.nodes[0]!["onCompleteActions"] = [
      { type: "clone_project_process", config: { process_template_id: "fake-id" } },
    ];
    const issues = await validateSpec(prisma, workspaceId, spec, null);
    const issue = issues.find((i: ValidationIssue) => i.code === "ON_COMPLETE_ON_NON_TERMINAL");
    expect(issue).toBeDefined();
    expect(issue?.severity).toBe("error");
    expect(issue?.path).toMatch(/stage_1_goals/);
  });

  // Catches: §5b silent-failure — clone_project_process missing the
  // process_template_id config. Pre-fix, the action silently no-op'd at
  // terminal time. Now caught at validation.
  it("rejects clone_project_process without process_template_id with MISSING_PROCESS_TEMPLATE_ID", async () => {
    const terminal = spec.nodes.find((n) => n["isTerminal"]);
    expect(terminal).toBeDefined();
    terminal!["onCompleteActions"] = [{ type: "clone_project_process", config: {} }];
    const issues = await validateSpec(prisma, workspaceId, spec, null);
    const issue = issues.find((i: ValidationIssue) => i.code === "MISSING_PROCESS_TEMPLATE_ID");
    expect(issue).toBeDefined();
    expect(issue?.severity).toBe("error");
    expect(issue?.path).toMatch(/process_template_id/);
  });

  // Catches: nameTemplate referencing a field key that doesn't exist on
  // the trigger form. Pre-fix, the renderer silently produced empty
  // master record names. Now rejected with the available field list.
  it("rejects nameTemplate with unknown field ref using UNKNOWN_NAME_TEMPLATE_REF", async () => {
    spec.nameTemplate = "{{nonexistent_field}} — Hi";
    const issues = await validateSpec(prisma, workspaceId, spec, null);
    const issue = issues.find((i: ValidationIssue) => i.code === "UNKNOWN_NAME_TEMPLATE_REF");
    expect(issue).toBeDefined();
    expect(issue?.severity).toBe("error");
    expect(issue?.message).toMatch(/nonexistent_field/);
    expect(issue?.message).toMatch(/Available:/); // hint surface
  });

  // Catches: typo in slaPolicy.actions[].kinds (e.g. "remind_assigne"
  // instead of "remind_assignee"). Pre-fix, the engine silently dropped
  // unknown kinds and SLA escalation never fired. Now rejected at
  // validation with the valid kinds enumerated.
  it("rejects unknown slaPolicy action kind with INVALID_SLA_ACTION_KIND", async () => {
    spec.slaPolicy = {
      thresholds: [80, 100],
      actions: [{ threshold: 80, kinds: ["remind_assignee_typo"] }],
    } as never;
    const issues = await validateSpec(prisma, workspaceId, spec, null);
    const issue = issues.find((i: ValidationIssue) => i.code === "INVALID_SLA_ACTION_KIND");
    expect(issue).toBeDefined();
    expect(issue?.severity).toBe("error");
    expect(issue?.path).toMatch(/slaPolicy.actions\[0\].kinds\[0\]/);
  });

  it("warns about an end that leads to another stage (TERMINAL_HAS_OUTGOING_EDGE)", async () => {
    const trigger = spec.nodes.find((n) => n.ref === spec.triggerFormRef);
    expect(trigger).toBeDefined();
    trigger!["isTerminal"] = true;
    spec.edges.push({
      fromRef: spec.triggerFormRef,
      toRef: "stage_2_audience",
      kind: "forward",
      trigger: "on_submit",
    });
    const issues = await validateSpec(prisma, workspaceId, spec, null);
    const issue = issues.find((i: ValidationIssue) => i.code === "TERMINAL_HAS_OUTGOING_EDGE");
    expect(issue).toBeDefined();
    expect(issue?.severity).toBe("warning");
  });

  // Catches: back-edge invalidatesDownstream pointing at a node that
  // doesn't exist. Pre-fix, the engine quietly skipped the bad ref and
  // downstream stale-marking was incomplete. Now rejected.
  it("rejects invalid invalidatesDownstream ref with INVALID_INVALIDATE_REF", async () => {
    const backEdge = spec.edges.find((e) => e["kind"] === "back");
    expect(backEdge).toBeDefined();
    backEdge!["invalidatesDownstream"] = ["stage_99_does_not_exist"];
    const issues = await validateSpec(prisma, workspaceId, spec, null);
    const issue = issues.find((i: ValidationIssue) => i.code === "INVALID_INVALIDATE_REF");
    expect(issue).toBeDefined();
    expect(issue?.severity).toBe("error");
    expect(issue?.message).toMatch(/stage_99_does_not_exist/);
  });
});
