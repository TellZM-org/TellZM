/**
 * Tests for the Workflow snapshot adapter (spec 080, T018).
 *
 * A Workflow row owns a set of WorkflowRule child rows. The adapter bundles
 * the workflow header + all rules into a single payload. `apply` writes the
 * payload through writeWorkflowDefinition, so a restored definition is validated
 * exactly as a saved one is.
 *
 * Pinned invariants:
 *   - serialize returns rules ordered by sortOrder ascending
 *   - apply REPLACES all rules (not merges)
 *   - apply resets sortOrder to the array index — array order wins
 *   - apply converts a v1 rule (saved before 080), and refuses one that cannot be converted, writing nothing
 *   - resolveWorkspaceId returns the workflow's workspaceId (or null)
 *
 * Workflow has no `deletedAt` column (verified against schema.prisma:768-785)
 * so there is no soft-delete branch in this adapter.
 *
 * Uses real Prisma against the testcontainer Postgres (see vitest config +
 * global-setup.ts). Each test seeds its own Workspace + User + Workflow; the
 * global `beforeEach` truncates Workspace which cascades to Workflow →
 * WorkflowRule.
 */
import { beforeAll, describe, it, expect } from "vitest";
import type { Prisma } from "@prisma/client";
import { workflowV2, type WorkflowSnapshotPayload } from "@axon/shared-types";
import { prisma } from "../../../__tests__/setup.js";
import { workflowAdapter } from "../adapters/workflow.adapter.js";
import { writeWorkflowDefinition } from "../../workflow/definition.service.js";
import { revealHeaderValue } from "../../../lib/workflow/header-secrets.js";

beforeAll(() => {
  process.env["ENCRYPTION_KEY"] ??= "ab".repeat(32);
});

// ─── Test fixture: minimal workspace + user + workflow graph ───────────────

async function seedWorkflow(opts: {
  name?: string;
  description?: string | null;
  isActive?: boolean;
} = {}) {
  const user = await prisma.user.create({
    data: {
      clerkId: `clerk_${Math.random().toString(36).slice(2)}`,
      email: `u_${Math.random().toString(36).slice(2)}@local`,
      name: "Test User",
      updatedAt: new Date(),
    },
  });
  const co = await prisma.company.create({
    data: { name: "Test Co", slug: `co-${Math.random().toString(36).slice(2, 10)}` },
  });
  const workspace = await prisma.workspace.create({
    data: {
      name: "Test Workspace",
      slug: `ws-${Math.random().toString(36).slice(2)}`,
      companyId: co.id,
      updatedAt: new Date(),
    },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: workspace.id, userId: user.id, role: "OWNER" },
  });
  const workflow = await prisma.workflow.create({
    data: {
      workspaceId: workspace.id,
      name: opts.name ?? "My Workflow",
      description: opts.description ?? null,
      isActive: opts.isActive ?? true,
      // projectId intentionally left null — feature tests don't need a real
      // project, and avoiding `prisma.project.create` keeps the fixture
      // independent of unrelated Project schema drift.
      createdById: user.id,
      ownerId: user.id,
    },
  });
  return { user, workspace, workflow };
}

/**
 * A stored rule with only the fields the serializer reads. The rule has no step tree,
 * which serialize reports as it stands; restore is tested through the payloads below.
 */
async function seedRule(
  workflowId: string,
  overrides: Partial<{
    sortOrder: number;
    trigger: unknown;
    isActive: boolean;
  }> = {},
) {
  return prisma.workflowRule.create({
    data: {
      workflowId,
      sortOrder: overrides.sortOrder ?? 0,
      trigger: (overrides.trigger ?? { type: "task.created", config: {} }) as Prisma.InputJsonValue,
      conditions: { match: "all", items: [] },
      isActive: overrides.isActive ?? true,
      schemaVersion: 2,
    },
  });
}

// ─── v2 fixtures (the same shapes the definition service test uses) ─────────

const notifyStep = (id: string, userId: string): workflowV2.Step => ({
  id,
  kind: "action",
  type: "notification.send",
  config: { recipients: [{ kind: "user", userId }], title: "Created: {{task.title}}" },
  stopOnError: true,
});

const v2Rule = (userId: string, overrides: Partial<workflowV2.RuleInput> = {}): workflowV2.RuleInput => ({
  trigger: { type: "task.created", config: {} },
  conditions: { match: "all", items: [] },
  steps: [notifyStep("n1", userId)],
  layout: {},
  isActive: false,
  runOnWorkflowChanges: false,
  ...overrides,
});

/**
 * A rule whose step names no particular user, so its definition can be applied to
 * another workspace's workflow (a user recipient from workspace B is correctly
 * refused in workspace A by the save check).
 */
const portableRule = (overrides: Partial<workflowV2.RuleInput> = {}): workflowV2.RuleInput => ({
  ...v2Rule("unused", overrides),
  steps: [
    {
      id: "n1",
      kind: "action",
      type: "notification.send",
      config: { recipients: [{ kind: "assignee" }], title: "Created: {{task.title}}" },
      stopOnError: true,
    },
  ],
});

/** Saves v2 rules over a workflow through the same service the snapshot restore uses. */
async function saveRules(workflowId: string, actorId: string, rules: workflowV2.RuleInput[]): Promise<void> {
  const wf = await prisma.workflow.findUniqueOrThrow({ where: { id: workflowId }, select: { version: true } });
  await prisma.$transaction(async (tx) => {
    const result = await writeWorkflowDefinition(tx, {
      workflowId,
      actorId,
      save: { version: wf.version, name: "wf", rules },
    });
    if (!result.ok) throw new Error(`fixture save refused: ${result.message}`);
  });
}

// ─── Tests ─────────────────────────────────────────────────────────────────

describe("workflowAdapter.serialize", () => {
  it("returns rules ordered by sortOrder ascending (inserted as 2, 0, 1 → 0, 1, 2)", async () => {
    const { workflow } = await seedWorkflow();

    // Insert in a non-sorted order.
    await seedRule(workflow.id, { sortOrder: 2, trigger: { type: "t2" } });
    await seedRule(workflow.id, { sortOrder: 0, trigger: { type: "t0" } });
    await seedRule(workflow.id, { sortOrder: 1, trigger: { type: "t1" } });

    const snap = await workflowAdapter.serialize(prisma, workflow.id);
    expect(snap).not.toBeNull();
    expect(snap!.rules).toHaveLength(3);
    expect(snap!.rules[0]?.sortOrder).toBe(0);
    expect(snap!.rules[1]?.sortOrder).toBe(1);
    expect(snap!.rules[2]?.sortOrder).toBe(2);
    expect(snap!.rules[0]?.trigger).toEqual({ type: "t0" });
    expect(snap!.rules[1]?.trigger).toEqual({ type: "t1" });
    expect(snap!.rules[2]?.trigger).toEqual({ type: "t2" });
  });

  it("returns entityType WORKFLOW and workflow header fields", async () => {
    const { workflow } = await seedWorkflow({
      name: "W1",
      description: "desc",
      isActive: false,
    });

    const snap = await workflowAdapter.serialize(prisma, workflow.id);

    expect(snap).not.toBeNull();
    expect(snap!.entityType).toBe("WORKFLOW");
    expect(snap!.workflow.name).toBe("W1");
    expect(snap!.workflow.description).toBe("desc");
    expect(snap!.workflow.isActive).toBe(false);
    // projectId mirrors the row exactly — null here because seedWorkflow
    // does not create a project.
    expect(snap!.workflow.projectId).toBeNull();
    expect(snap!.workflow.projectId).toBe(workflow.projectId);
  });

  it("returns null when the workflowId does not exist", async () => {
    const snap = await workflowAdapter.serialize(prisma, "does-not-exist");
    expect(snap).toBeNull();
  });

  it("returns an empty rules array when the workflow has no rules", async () => {
    const { workflow } = await seedWorkflow();
    const snap = await workflowAdapter.serialize(prisma, workflow.id);
    expect(snap).not.toBeNull();
    expect(snap!.rules).toEqual([]);
  });
});

describe("workflowAdapter.apply keeps sealed header values (T126 round 36d)", () => {
  it("restoring a snapshot brings back the header secret it was taken with, decryptable to the original", async () => {
    const PLAIN = "s3cret-value";
    const { user, workflow } = await seedWorkflow();
    const callRule = (value: string): workflowV2.RuleInput => ({
      ...v2Rule(user.id),
      steps: [
        {
          id: "call",
          kind: "action",
          type: "http.request",
          config: { method: "POST", url: "https://example.com/hook", headers: [{ name: "X-Api-Key", value }] },
          stopOnError: true,
        },
      ],
    });
    // The stored ciphertext is the one `enc:` token in the rule's steps.
    const sealedIn = async (): Promise<string> => {
      const row = await prisma.workflowRule.findFirstOrThrow({ where: { workflowId: workflow.id } });
      const found = /enc:[^"]+/.exec(JSON.stringify(row.steps));
      if (found === null) throw new Error("no sealed value stored");
      return found[0];
    };

    await saveRules(workflow.id, user.id, [callRule(PLAIN)]);
    const snapshot = await workflowAdapter.serialize(prisma, workflow.id);
    expect(snapshot).not.toBeNull();
    expect(revealHeaderValue(await sealedIn())).toBe(PLAIN);

    // The header changes after the snapshot, so the stored value no longer equals the snapshot's.
    await saveRules(workflow.id, user.id, [callRule("changed-value")]);
    expect(revealHeaderValue(await sealedIn())).toBe("changed-value");

    await prisma.$transaction(async (tx) => {
      await workflowAdapter.apply(tx, workflow.id, snapshot!, prisma);
    });

    expect(revealHeaderValue(await sealedIn())).toBe(PLAIN);
  });
});

describe("workflowAdapter.apply", () => {
  it("round-trips: serialize → mutate workflow + rule fields → apply → re-serialize equals snapshot", async () => {
    const { user, workflow } = await seedWorkflow({
      name: "Original",
      description: "original desc",
      isActive: true,
    });
    await saveRules(workflow.id, user.id, [
      v2Rule(user.id, { isActive: true }),
      v2Rule(user.id, { trigger: { type: "task.created", config: {} }, runOnWorkflowChanges: true }),
    ]);

    const original = await workflowAdapter.serialize(prisma, workflow.id);
    expect(original).not.toBeNull();

    // Garble the live state — both the workflow header and rules.
    await prisma.workflow.update({
      where: { id: workflow.id },
      data: { name: "Garbled", description: "garbled", isActive: false },
    });
    await prisma.workflowRule.updateMany({
      where: { workflowId: workflow.id },
      data: { isActive: false, runOnWorkflowChanges: false },
    });

    await prisma.$transaction(async (tx) => {
      await workflowAdapter.apply(tx, workflow.id, original!, prisma);
    });

    const restored = await workflowAdapter.serialize(prisma, workflow.id);
    expect(restored).not.toBeNull();
    expect(restored!.workflow).toEqual(original!.workflow);
    expect(restored!.rules).toHaveLength(original!.rules.length);
    // Rule contents round-trip exactly — only `id` may differ because apply
    // re-creates rules. We check the payload-relevant fields.
    for (let i = 0; i < restored!.rules.length; i++) {
      const r = restored!.rules[i]! as unknown as Record<string, unknown>;
      const o = original!.rules[i]! as unknown as Record<string, unknown>;
      for (const field of ["sortOrder", "trigger", "conditions", "steps", "layout", "isActive", "runOnWorkflowChanges"]) {
        expect(r[field], `rule ${i} field ${field}`).toEqual(o[field]);
      }
    }
  });

  it("REPLACES all rules (3 rules → apply a payload with 2 → exactly 2 remain matching the payload)", async () => {
    const { user, workflow } = await seedWorkflow();
    await saveRules(workflow.id, user.id, [v2Rule(user.id), v2Rule(user.id), v2Rule(user.id)]);

    const { user: otherUser, workflow: source } = await seedWorkflow();
    await saveRules(source.id, otherUser.id, [
      portableRule({ isActive: true }),
      portableRule({ runOnWorkflowChanges: true }),
    ]);
    const payload = await workflowAdapter.serialize(prisma, source.id);
    if (!payload) throw new Error("source payload missing");

    await prisma.$transaction(async (tx) => {
      await workflowAdapter.apply(tx, workflow.id, payload, prisma);
    });

    const finalRules = await prisma.workflowRule.findMany({
      where: { workflowId: workflow.id },
      orderBy: { sortOrder: "asc" },
    });
    expect(finalRules).toHaveLength(2);
    expect(finalRules[0]?.isActive).toBe(true);
    expect(finalRules[0]?.runOnWorkflowChanges).toBe(false);
    expect(finalRules[1]?.isActive).toBe(false);
    expect(finalRules[1]?.runOnWorkflowChanges).toBe(true);
  });

  it("resets sortOrder to array index regardless of payload sortOrder values", async () => {
    const { workflow } = await seedWorkflow();
    const { user: otherUser, workflow: source } = await seedWorkflow();
    await saveRules(source.id, otherUser.id, [
      portableRule(),
      portableRule({ runOnWorkflowChanges: true }),
      portableRule({ isActive: true }),
    ]);
    const payload = await workflowAdapter.serialize(prisma, source.id);
    if (!payload) throw new Error("source payload missing");

    // Every payload rule carries the same wrong sortOrder (99): the adapter must
    // overwrite it with the array index instead.
    const garbled = { ...payload, rules: payload.rules.map((r) => ({ ...r, sortOrder: 99 })) };
    await prisma.$transaction(async (tx) => {
      await workflowAdapter.apply(tx, workflow.id, garbled, prisma);
    });

    const finalRules = await prisma.workflowRule.findMany({
      where: { workflowId: workflow.id },
      orderBy: { sortOrder: "asc" },
    });
    expect(finalRules.map((r) => r.sortOrder)).toEqual([0, 1, 2]);
    expect(finalRules.map((r) => r.runOnWorkflowChanges)).toEqual([false, true, false]);
    expect(finalRules.map((r) => r.isActive)).toEqual([false, false, true]);
  });

  it("converts a v1 payload rule (saved before 080) on restore", async () => {
    const { user, workflow } = await seedWorkflow();
    await saveRules(workflow.id, user.id, [v2Rule(user.id)]);

    const payload: WorkflowSnapshotPayload = {
      entityType: "WORKFLOW",
      workflow: { name: "Legacy", description: null, isActive: true, projectId: null },
      rules: [
        {
          id: "old-1",
          sortOrder: 0,
          trigger: { type: "task.created", config: {} },
          conditions: [],
          conditionLogic: "AND",
          actions: [{ type: "notification.send", config: { to: "creator", message: "Created" } }],
          isActive: true,
        },
      ],
    };
    await prisma.$transaction(async (tx) => {
      await workflowAdapter.apply(tx, workflow.id, payload, prisma);
    });

    const rows = await prisma.workflowRule.findMany({ where: { workflowId: workflow.id }, orderBy: { sortOrder: "asc" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.schemaVersion).toBe(2);
    expect(rows[0]?.triggerType).toBe("task.created");
    expect(rows[0]?.isActive).toBe(true);
  });

  it("refuses a v1 payload rule that cannot be converted, with the reason, and writes nothing", async () => {
    const { user, workflow } = await seedWorkflow();
    await saveRules(workflow.id, user.id, [v2Rule(user.id)]);
    const before = await prisma.workflowRule.count({ where: { workflowId: workflow.id } });

    const payload: WorkflowSnapshotPayload = {
      entityType: "WORKFLOW",
      workflow: { name: "Legacy", description: null, isActive: true, projectId: null },
      rules: [
        {
          id: "old-1",
          sortOrder: 0,
          trigger: { type: "integration.event_received", config: {} },
          conditions: [],
          conditionLogic: "AND",
          actions: [],
          isActive: true,
        },
      ],
    };

    await expect(
      prisma.$transaction(async (tx) => {
        await workflowAdapter.apply(tx, workflow.id, payload, prisma);
      }),
    ).rejects.toMatchObject({ statusCode: 400, response: { error: { code: "SNAPSHOT_NOT_RESTORABLE" } } });

    expect(await prisma.workflowRule.count({ where: { workflowId: workflow.id } })).toBe(before);
  });
});

describe("workflowAdapter.resolveWorkspaceId", () => {
  it("returns the workflow's workspaceId", async () => {
    const { workspace, workflow } = await seedWorkflow();
    const wsId = await workflowAdapter.resolveWorkspaceId(prisma, workflow.id);
    expect(wsId).toBe(workspace.id);
  });

  it("returns null for a missing workflowId", async () => {
    const wsId = await workflowAdapter.resolveWorkspaceId(prisma, "does-not-exist");
    expect(wsId).toBeNull();
  });
});
