/**
 * Cross-workspace and rights control for the approval routes (spec 080, T101; contracts/api.md "Approvals": admin).
 *
 * Attacks: the owner of workspace B, or a demo-session user, reads A's approvals and decides A's approval. Each gets
 * a refusal with no leak of A's data, and another workspace's approval id under A's workflow answers 404.
 * Rights: a guest and a plain member of A are refused with 403. Controls: A's owner reads and decides.
 */
import { describe, it, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import workflowsRoute from "../workflows.route.js";
import permissionPlugin from "../../plugins/permission.plugin.js";
import { prisma } from "../../__tests__/setup.js";
import {
  seedTwoWorkspaces,
  buildAuthzApp,
  setActingUser,
  expectRefused,
  expectForbidden,
  expectNoLeak,
  teardownAuthzHarness,
} from "./authz-harness.js";
import type { TwoWorkspaceWorld } from "./authz-harness.js";

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildAuthzApp([permissionPlugin, workflowsRoute]);
});

afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});

const sfx = (): string => Math.random().toString(36).slice(2, 9);

/** A workflow owned by A's member, with one PENDING approval; returns both ids. */
async function seedApproval(world: TwoWorkspaceWorld): Promise<{ workflowId: string; approvalId: string }> {
  const workflow = await prisma.workflow.create({
    data: {
      workspaceId: world.a.workspace.id,
      name: `Approvals ${world.secret}`,
      createdById: world.a.member.id,
      ownerId: world.a.member.id,
    },
  });
  const approval = await prisma.workflowApproval.create({
    data: {
      workflowId: workflow.id,
      contentHash: `hash-${sfx()}`,
      definition: {} as Prisma.InputJsonValue,
      elevatedSteps: [] as Prisma.InputJsonValue,
      status: "PENDING",
      requestedById: world.a.member.id,
    },
  });
  return { workflowId: workflow.id, approvalId: approval.id };
}

function listUrl(world: TwoWorkspaceWorld): string {
  return `/workspaces/${world.a.workspace.id}/workflow-approvals`;
}

function decideUrl(workflowId: string, approvalId: string, verb: "approve" | "reject"): string {
  return `/workflows/${workflowId}/approvals/${approvalId}/${verb}`;
}

// ─── Attacks ──────────────────────────────────────────────────

for (const [label, pick] of [
  ["the owner of workspace B", (w: TwoWorkspaceWorld) => w.b.owner],
  ["a demo-session attacker", (w: TwoWorkspaceWorld) => w.demo.user],
] as const) {
  describe(`workflow approvals — attacks by ${label}`, () => {
    it("GET the approval queue of A is refused with no leak", async () => {
      const world = await seedTwoWorkspaces();
      await seedApproval(world);
      setActingUser(pick(world));
      const res = await app.inject({ method: "GET", url: listUrl(world) });
      expectRefused(res);
      expectNoLeak(res, world.secret, [world.a.workspace.id]);
    });

    it("POST approve on A's approval is refused and A's approval stays PENDING", async () => {
      const world = await seedTwoWorkspaces();
      const { workflowId, approvalId } = await seedApproval(world);
      setActingUser(pick(world));
      const res = await app.inject({ method: "POST", url: decideUrl(workflowId, approvalId, "approve") });
      expectRefused(res);
      expectNoLeak(res, world.secret, [world.a.workspace.id]);
      const row = await prisma.workflowApproval.findUniqueOrThrow({ where: { id: approvalId } });
      if (row.status !== "PENDING") throw new Error(`A's approval must stay PENDING, is ${row.status}`);
    });
  });
}

it("workflow approvals — another workspace's approval id under A's workflow answers 404", async () => {
  const world = await seedTwoWorkspaces();
  const { workflowId } = await seedApproval(world);
  // An approval of B's own workflow, addressed through A's workflow URL.
  const bWorkflow = await prisma.workflow.create({
    data: { workspaceId: world.b.workspace.id, name: `B ${sfx()}`, createdById: world.b.owner.id, ownerId: world.b.owner.id },
  });
  const bApproval = await prisma.workflowApproval.create({
    data: {
      workflowId: bWorkflow.id,
      contentHash: `hash-b-${sfx()}`,
      definition: {} as Prisma.InputJsonValue,
      elevatedSteps: [] as Prisma.InputJsonValue,
      status: "PENDING",
      requestedById: world.b.owner.id,
    },
  });
  setActingUser(world.a.owner);
  const res = await app.inject({ method: "POST", url: decideUrl(workflowId, bApproval.id, "approve") });
  if (res.statusCode !== 404) throw new Error(`expected 404 for another workflow's approval, got ${res.statusCode}`);
  const row = await prisma.workflowApproval.findUniqueOrThrow({ where: { id: bApproval.id } });
  if (row.status !== "PENDING") throw new Error("B's approval must not be decided through A");
});

// ─── Rights ───────────────────────────────────────────────────

describe("workflow approvals — rights (guests and members are refused)", () => {
  it("a guest of A is refused the queue with 403", async () => {
    const world = await seedTwoWorkspaces();
    await seedApproval(world);
    setActingUser(world.a.guest);
    expectForbidden(await app.inject({ method: "GET", url: listUrl(world) }));
  });

  it("a plain member of A is refused the queue with 403", async () => {
    const world = await seedTwoWorkspaces();
    await seedApproval(world);
    setActingUser(world.a.member);
    expectForbidden(await app.inject({ method: "GET", url: listUrl(world) }));
  });

  it("a plain member of A is refused approve and reject with 403, and the approval stays PENDING", async () => {
    const world = await seedTwoWorkspaces();
    const { workflowId, approvalId } = await seedApproval(world);
    setActingUser(world.a.member);
    expectForbidden(await app.inject({ method: "POST", url: decideUrl(workflowId, approvalId, "approve") }));
    expectForbidden(
      await app.inject({
        method: "POST",
        url: decideUrl(workflowId, approvalId, "reject"),
        payload: { reason: "No" },
      }),
    );
    const row = await prisma.workflowApproval.findUniqueOrThrow({ where: { id: approvalId } });
    if (row.status !== "PENDING") throw new Error(`a member must not decide, status is ${row.status}`);
  });
});

// ─── Controls ─────────────────────────────────────────────────

describe("workflow approvals — controls (A's owner reads and decides)", () => {
  it("the owner reads the pending queue of A", async () => {
    const world = await seedTwoWorkspaces();
    await seedApproval(world);
    setActingUser(world.a.owner);
    const res = await app.inject({ method: "GET", url: listUrl(world) });
    if (res.statusCode !== 200) throw new Error(`owner must read the queue, got ${res.statusCode} ${res.body}`);
    const body = JSON.parse(res.body) as { data: Array<{ status: string }> };
    if (body.data.length !== 1 || body.data[0]?.status !== "PENDING") {
      throw new Error(`expected one pending approval, got ${res.body}`);
    }
  });

  it("the owner approves, and the answer is the workflow detail with the approval", async () => {
    const world = await seedTwoWorkspaces();
    const { workflowId, approvalId } = await seedApproval(world);
    setActingUser(world.a.owner);
    const res = await app.inject({ method: "POST", url: decideUrl(workflowId, approvalId, "approve") });
    if (res.statusCode !== 200) throw new Error(`owner must approve, got ${res.statusCode} ${res.body}`);
    const row = await prisma.workflowApproval.findUniqueOrThrow({ where: { id: approvalId } });
    if (row.status !== "APPROVED") throw new Error(`expected APPROVED, is ${row.status}`);
  });

  it("the owner rejects with a reason, and an empty reason is refused with 400", async () => {
    const world = await seedTwoWorkspaces();
    const { workflowId, approvalId } = await seedApproval(world);
    setActingUser(world.a.owner);
    const empty = await app.inject({
      method: "POST",
      url: decideUrl(workflowId, approvalId, "reject"),
      payload: { reason: "" },
    });
    if (empty.statusCode !== 400) throw new Error(`an empty reason must be 400, got ${empty.statusCode}`);
    const res = await app.inject({
      method: "POST",
      url: decideUrl(workflowId, approvalId, "reject"),
      payload: { reason: "Too broad" },
    });
    if (res.statusCode !== 200) throw new Error(`owner must reject, got ${res.statusCode} ${res.body}`);
    const row = await prisma.workflowApproval.findUniqueOrThrow({ where: { id: approvalId } });
    if (row.status !== "REJECTED" || row.reason !== "Too broad") throw new Error(`expected REJECTED with reason`);
  });
});
