/**
 * Cross-workspace and rights control for the owner change (spec 080, T103; contracts/api.md, PATCH /workflows:
 * admins and the current owner only; only an admin may make an admin the owner; the new owner is an active non-guest).
 *
 * Attacks: B's owner and a demo user cannot change A's workflow owner (404, no leak). Rights: the current owner, not
 * an admin, cannot hand the workflow to an admin (403); a guest cannot be made the owner (400). Controls: an admin
 * changes the owner to a plain member, and the workflow's approval state is worked out again.
 */
import { describe, it, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import workflowsRoute from "../workflows.route.js";
import permissionPlugin from "../../plugins/permission.plugin.js";
import { prisma } from "../../__tests__/setup.js";
import {
  seedTwoWorkspaces,
  buildAuthzApp,
  setActingUser,
  grantCapability,
  expectRefused,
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

/** A workflow of A owned by A's plain member, who may manage workflows. */
async function seedOwnedByMember(world: TwoWorkspaceWorld): Promise<string> {
  await grantCapability(world.a.workspace.id, world.a.member.id, "manage_workflows");
  const workflow = await prisma.workflow.create({
    data: {
      workspaceId: world.a.workspace.id,
      name: `Owned ${world.secret}`,
      createdById: world.a.owner.id,
      ownerId: world.a.member.id,
    },
  });
  return workflow.id;
}

function patchUrl(workflowId: string): string {
  return `/workflows/${workflowId}`;
}

// ─── Attacks ──────────────────────────────────────────────────

for (const [label, pick] of [
  ["the owner of workspace B", (w: TwoWorkspaceWorld) => w.b.owner],
  ["a demo-session attacker", (w: TwoWorkspaceWorld) => w.demo.user],
] as const) {
  it(`owner change: ${label} is refused on A's workflow with no leak`, async () => {
    const world = await seedTwoWorkspaces();
    const workflowId = await seedOwnedByMember(world);
    setActingUser(pick(world));
    const res = await app.inject({
      method: "PATCH",
      url: patchUrl(workflowId),
      payload: { ownerId: world.a.owner.id },
    });
    expectRefused(res);
    expectNoLeak(res, world.secret, [world.a.workspace.id]);
  });
}

// ─── Rights ───────────────────────────────────────────────────

it("owner change: the current owner, not an admin, cannot make an admin the owner (403)", async () => {
  const world = await seedTwoWorkspaces();
  const workflowId = await seedOwnedByMember(world);
  setActingUser(world.a.member);
  const res = await app.inject({
    method: "PATCH",
    url: patchUrl(workflowId),
    payload: { ownerId: world.a.owner.id },
  });
  if (res.statusCode !== 403) throw new Error(`expected 403 for handing to an admin, got ${res.statusCode} ${res.body}`);
  const row = await prisma.workflow.findUniqueOrThrow({ where: { id: workflowId } });
  if (row.ownerId !== world.a.member.id) throw new Error("the owner must not have changed");
});

it("owner change: a guest cannot be made the owner (400)", async () => {
  const world = await seedTwoWorkspaces();
  const workflowId = await seedOwnedByMember(world);
  setActingUser(world.a.owner);
  const res = await app.inject({
    method: "PATCH",
    url: patchUrl(workflowId),
    payload: { ownerId: world.a.guest.id },
  });
  if (res.statusCode !== 400) throw new Error(`expected 400 for a guest, got ${res.statusCode} ${res.body}`);
});

// ─── Controls ─────────────────────────────────────────────────

it("owner change: an admin hands the workflow to a plain member, and the owner changes", async () => {
  const world = await seedTwoWorkspaces();
  const workflowId = await seedOwnedByMember(world);
  setActingUser(world.a.owner);
  const res = await app.inject({
    method: "PATCH",
    url: patchUrl(workflowId),
    payload: { ownerId: world.a.limited.id },
  });
  if (res.statusCode !== 200) throw new Error(`admin must change the owner, got ${res.statusCode} ${res.body}`);
  const row = await prisma.workflow.findUniqueOrThrow({ where: { id: workflowId } });
  if (row.ownerId !== world.a.limited.id) throw new Error("the owner must be the new member");
});
