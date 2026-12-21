/**
 * http.request header values are secrets at save (spec 080, T119, R17): encrypted with ENCRYPTION_KEY, never
 * stored in plaintext, masked on read, and kept when a save re-sends the masked value. Runs against the test
 * database.
 */
import { describe, it, expect, beforeAll, beforeEach } from "vitest";
import type { workflowV2 } from "@axon/shared-types";
import { prisma } from "../../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";
import { maskHeaderSecrets, revealHeaderValue, sealHeaderValue, SAVED_HEADER_VALUE } from "../../../lib/workflow/header-secrets.js";
import { writeWorkflowDefinition, type DefinitionWriteResult } from "../definition.service.js";

type Rule = workflowV2.RuleInput;
type Step = workflowV2.Step;

beforeAll(() => {
  process.env["ENCRYPTION_KEY"] ??= "ab".repeat(32);
});

const PLAIN = "s3cret-value";

function webCall(stepId: string, headers: { name: string; value: string }[]): Step {
  return {
    id: stepId,
    kind: "action",
    type: "http.request",
    config: { method: "POST", url: "https://example.com/hook", headers },
    stopOnError: true,
  };
}

function rule(steps: Step[]): Rule {
  return {
    trigger: { type: "task.created", config: {} },
    conditions: { match: "all", items: [] },
    steps,
    layout: {},
    isActive: false,
    runOnWorkflowChanges: false,
  };
}

async function newWorkflow(world: TwoWorkspaceWorld): Promise<{ id: string }> {
  return prisma.workflow.create({
    data: {
      workspaceId: world.b.workspace.id,
      name: "Header secrets",
      createdById: world.b.owner.id,
      ownerId: world.b.owner.id,
    },
  });
}

async function write(
  workflowId: string,
  version: number,
  rules: Rule[],
  actorId: string,
  trustSealedFrom?: { workflowId: string },
): Promise<DefinitionWriteResult> {
  return prisma.$transaction((tx) =>
    writeWorkflowDefinition(tx, {
      workflowId,
      save: { version, name: "Workflow", projectId: null, rules },
      actorId,
      ...(trustSealedFrom === undefined ? {} : { trustSealedFrom }),
    }),
  );
}

/** The stored steps of the workflow's first rule, as the database holds them. */
async function storedSteps(workflowId: string): Promise<unknown> {
  const row = await prisma.workflowRule.findFirstOrThrow({ where: { workflowId }, orderBy: { sortOrder: "asc" } });
  return row.steps;
}

/** The first header of the stored http.request step, read from the database. */
function storedHeader(steps: unknown): { name: string; value: string } {
  if (!Array.isArray(steps)) throw new Error("no steps");
  const step: unknown = steps[0];
  if (typeof step !== "object" || step === null || !("config" in step)) throw new Error("no step");
  const config = step.config;
  if (typeof config !== "object" || config === null || !("headers" in config)) throw new Error("no headers");
  const headers = config.headers;
  if (!Array.isArray(headers)) throw new Error("headers are not a list");
  const header: unknown = headers[0];
  if (typeof header !== "object" || header === null || !("name" in header) || !("value" in header)) {
    throw new Error("no header");
  }
  if (typeof header.name !== "string" || typeof header.value !== "string") throw new Error("header is not text");
  return { name: header.name, value: header.value };
}

describe("http.request header values at save", () => {
  let world: TwoWorkspaceWorld;

  beforeEach(async () => {
    world = await seedTwoWorkspaces();
  });

  it("the stored definition holds no plaintext header value", async () => {
    const wf = await newWorkflow(world);
    const saved = await write(wf.id, 1, [rule([webCall("call", [{ name: "X-Api-Key", value: PLAIN }])])], world.b.owner.id);
    expect(saved.ok).toBe(true);

    const steps = await storedSteps(wf.id);
    expect(JSON.stringify(steps)).not.toContain(PLAIN);
    expect(storedHeader(steps).value.startsWith("enc:")).toBe(true);
    expect(storedHeader(steps).name).toBe("X-Api-Key");
  });

  it("the stored value decrypts to the value that was saved", async () => {
    const wf = await newWorkflow(world);
    await write(wf.id, 1, [rule([webCall("call", [{ name: "X-Api-Key", value: PLAIN }])])], world.b.owner.id);

    const stored = storedHeader(await storedSteps(wf.id)).value;
    expect(revealHeaderValue(stored)).toBe(PLAIN);
  });

  it("a pasted ciphertext is sealed again: it never decrypts to its original (T126 I2)", async () => {
    const wf = await newWorkflow(world);
    const sealed = sealHeaderValue(PLAIN);
    const saved = await write(wf.id, 1, [rule([webCall("call", [{ name: "X-Api-Key", value: sealed }])])], world.b.owner.id);
    expect(saved.ok).toBe(true);

    const stored = storedHeader(await storedSteps(wf.id)).value;
    expect(stored).not.toBe(sealed);
    expect(revealHeaderValue(stored)).toBe(sealed);
    expect(revealHeaderValue(stored)).not.toBe(PLAIN);
  });

  it("a sealed value equal to the rule's stored secret is kept as it is", async () => {
    const wf = await newWorkflow(world);
    await write(wf.id, 1, [rule([webCall("call", [{ name: "X-Api-Key", value: PLAIN }])])], world.b.owner.id);
    const stored = storedHeader(await storedSteps(wf.id)).value;
    const storedRule = await prisma.workflowRule.findFirstOrThrow({ where: { workflowId: wf.id } });

    const resaved = await write(
      wf.id,
      2,
      [{ ...rule([webCall("call", [{ name: "X-Api-Key", value: stored }])]), id: storedRule.id }],
      world.b.owner.id,
    );

    expect(resaved.ok).toBe(true);
    expect(storedHeader(await storedSteps(wf.id)).value).toBe(stored);
  });

  it("a masked value re-sent for another host is refused, and the stored secret is left as it was (T126 I2)", async () => {
    const wf = await newWorkflow(world);
    await write(wf.id, 1, [rule([webCall("call", [{ name: "X-Api-Key", value: PLAIN }])])], world.b.owner.id);
    const before = storedHeader(await storedSteps(wf.id)).value;
    const storedRule = await prisma.workflowRule.findFirstOrThrow({ where: { workflowId: wf.id } });
    const moved: Step = {
      id: "call",
      kind: "action",
      type: "http.request",
      config: {
        method: "POST",
        url: "https://other.example.org/hook",
        headers: [{ name: "X-Api-Key", value: SAVED_HEADER_VALUE }],
      },
      stopOnError: true,
    };

    const result = await write(wf.id, 2, [{ ...rule([moved]), id: storedRule.id }], world.b.owner.id);

    if (result.ok) throw new Error("expected a refusal");
    expect(result.code).toBe("VALIDATION_ERROR");
    if (result.code !== "VALIDATION_ERROR") throw new Error("expected a validation refusal");
    expect(result.details.problem).toBe("Re-enter the header value: the request now goes to another host");
    expect(storedHeader(await storedSteps(wf.id)).value).toBe(before);
  });

  it("a GET masks each header value, and keeps the header names", async () => {
    const wf = await newWorkflow(world);
    await write(wf.id, 1, [rule([webCall("call", [{ name: "X-Api-Key", value: PLAIN }])])], world.b.owner.id);

    const masked = maskHeaderSecrets(await storedSteps(wf.id));

    expect(masked).toEqual([
      {
        id: "call",
        kind: "action",
        type: "http.request",
        config: {
          method: "POST",
          url: "https://example.com/hook",
          headers: [{ name: "X-Api-Key", value: SAVED_HEADER_VALUE }],
        },
        stopOnError: true,
      },
    ]);
    expect(SAVED_HEADER_VALUE).toBe("__unchanged__");
  });

  it("a save that re-sends the masked value keeps the stored secret", async () => {
    const wf = await newWorkflow(world);
    await write(wf.id, 1, [rule([webCall("call", [{ name: "X-Api-Key", value: PLAIN }])])], world.b.owner.id);
    const before = storedHeader(await storedSteps(wf.id)).value;
    // A masked value is kept for the rule it came from, so the resave names that rule by its stored id (as the
    // web does). A rule with no id is a new rule, which has no stored secret to keep.
    const storedRule = await prisma.workflowRule.findFirstOrThrow({ where: { workflowId: wf.id } });

    const resaved = await write(
      wf.id,
      2,
      [{ ...rule([webCall("call", [{ name: "X-Api-Key", value: SAVED_HEADER_VALUE }])]), id: storedRule.id }],
      world.b.owner.id,
    );

    expect(resaved.ok).toBe(true);
    expect(storedHeader(await storedSteps(wf.id)).value).toBe(before);
    expect(revealHeaderValue(before)).toBe(PLAIN);
  });

  it("a REST save from another workflow re-seals a copied ciphertext (T126 round 36d)", async () => {
    const source = await newWorkflow(world);
    await write(source.id, 1, [rule([webCall("call", [{ name: "X-Api-Key", value: PLAIN }])])], world.b.owner.id);
    const copied = storedHeader(await storedSteps(source.id)).value;

    const target = await newWorkflow(world);
    const saved = await write(target.id, 1, [rule([webCall("call", [{ name: "X-Api-Key", value: copied }])])], world.b.owner.id);

    expect(saved.ok).toBe(true);
    const stored = storedHeader(await storedSteps(target.id)).value;
    expect(revealHeaderValue(stored)).toBe(copied);
    expect(revealHeaderValue(stored)).not.toBe(PLAIN);
  });

  it("a restore option naming another workflow does not keep a copied ciphertext (T126 round 36d)", async () => {
    const source = await newWorkflow(world);
    await write(source.id, 1, [rule([webCall("call", [{ name: "X-Api-Key", value: PLAIN }])])], world.b.owner.id);
    const copied = storedHeader(await storedSteps(source.id)).value;

    const target = await newWorkflow(world);
    const saved = await write(
      target.id,
      1,
      [rule([webCall("call", [{ name: "X-Api-Key", value: copied }])])],
      world.b.owner.id,
      { workflowId: source.id },
    );

    expect(saved.ok).toBe(true);
    expect(revealHeaderValue(storedHeader(await storedSteps(target.id)).value)).toBe(copied);
  });

  it("a restore keeps a decryptable secret equal to the original plaintext (T126 round 36d)", async () => {
    const wf = await newWorkflow(world);
    await write(wf.id, 1, [rule([webCall("call", [{ name: "X-Api-Key", value: PLAIN }])])], world.b.owner.id);
    const snapshotSealed = storedHeader(await storedSteps(wf.id)).value;

    // The header is changed after the snapshot was taken, so the stored value no longer equals the snapshot's.
    await write(wf.id, 2, [rule([webCall("call", [{ name: "X-Api-Key", value: "changed-value" }])])], world.b.owner.id);

    const restored = await write(
      wf.id,
      3,
      [rule([webCall("call", [{ name: "X-Api-Key", value: snapshotSealed }])])],
      world.b.owner.id,
      { workflowId: wf.id },
    );

    expect(restored.ok).toBe(true);
    const stored = storedHeader(await storedSteps(wf.id)).value;
    expect(stored).toBe(snapshotSealed);
    expect(revealHeaderValue(stored)).toBe(PLAIN);
  });

  it("a restore refuses a sealed value that does not open with this key, and writes nothing (T126 round 36d)", async () => {
    const wf = await newWorkflow(world);
    const result = await write(
      wf.id,
      1,
      [rule([webCall("call", [{ name: "X-Api-Key", value: "enc:not-a-ciphertext-of-this-key" }])])],
      world.b.owner.id,
      { workflowId: wf.id },
    );

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected a refusal");
    expect(result.code).toBe("VALIDATION_ERROR");
    if (result.code !== "VALIDATION_ERROR") throw new Error("expected a validation refusal");
    expect(result.details.problem).toContain("does not open with this key");
    expect(await prisma.workflowRule.count({ where: { workflowId: wf.id } })).toBe(0);
  });

  it("a masked value with no stored secret to keep is refused, and nothing is written", async () => {
    const wf = await newWorkflow(world);
    const result = await write(
      wf.id,
      1,
      [rule([webCall("call", [{ name: "X-Api-Key", value: SAVED_HEADER_VALUE }])])],
      world.b.owner.id,
    );

    expect(result.ok).toBe(false);
    if (result.ok) throw new Error("expected a refusal");
    expect(result.code).toBe("VALIDATION_ERROR");
    expect(await prisma.workflowRule.count({ where: { workflowId: wf.id } })).toBe(0);
  });
});
