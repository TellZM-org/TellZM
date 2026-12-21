/**
 * Cross-workspace access control for the workflow routes (spec 080, T019; contracts/api.md "Who").
 *
 * Attacks: the owner of an unrelated workspace (B) and the demo-session attacker
 * name A's workflow. Each must get the standard 404 and leave A's rows alone.
 * Rights: a guest, and a member whose role lacks `manage_workflows`, are refused
 * the writes with 403. A plain member may read. Controls: A's owner keeps access.
 */
import { describe, it, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import workflowsRoute from "../workflows.route.js";
import permissionPlugin from "../../plugins/permission.plugin.js";
import {
  seedTwoWorkspaces,
  buildAuthzApp,
  setActingUser,
  expectRefused,
  expectForbidden,
  expectNoLeak,
  snapshotRows,
  expectUnchanged,
  runControls,
  teardownAuthzHarness,
} from "./authz-harness.js";
import type { TwoWorkspaceWorld, UserRow } from "./authz-harness.js";

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildAuthzApp([permissionPlugin, workflowsRoute]);
});

afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});

const sfx = (): string => Math.random().toString(36).slice(2, 9);

/** A's workflow, named with the secret, with one rule so the state route has a target. */
async function seedVictim(world: TwoWorkspaceWorld) {
  const workflow = await prisma.workflow.create({
    data: {
      workspaceId: world.a.workspace.id,
      name: `${world.secret}-WORKFLOW`,
      createdById: world.a.owner.id,
      ownerId: world.a.owner.id,
    },
  });
  const rule = await prisma.workflowRule.create({
    data: {
      workflowId: workflow.id,
      trigger: { type: "task.created", config: {} },
      conditions: { match: "all", items: [] },
      schemaVersion: 2,
    },
  });
  return { workflow, rule };
}

function victimQueries(workflowId: string) {
  return {
    workflow: () => prisma.workflow.findUniqueOrThrow({ where: { id: workflowId } }),
    rules: () => prisma.workflowRule.findMany({ where: { workflowId }, orderBy: { id: "asc" } }),
  };
}

const definitionBody = () => ({ version: 1, name: "defaced", rules: [] });

// ─── Attacks ──────────────────────────────────────────────────

for (const [label, pick] of [
  ["the owner of workspace B", (w: TwoWorkspaceWorld): UserRow => w.b.owner],
  ["a demo-session attacker", (w: TwoWorkspaceWorld): UserRow => w.demo.user],
] as const) {
  describe(`workflows family — attacks by ${label}`, () => {
    it("GET /workflows/:id is refused with no leak", async () => {
      const world = await seedTwoWorkspaces();
      const { workflow } = await seedVictim(world);
      setActingUser(pick(world));
      const res = await app.inject({ method: "GET", url: `/workflows/${workflow.id}` });
      expectRefused(res);
      expectNoLeak(res, world.secret, [workflow.id]);
    });

    it("PATCH /workflows/:id is refused and changes nothing", async () => {
      const world = await seedTwoWorkspaces();
      const { workflow } = await seedVictim(world);
      setActingUser(pick(world));
      const snap = await snapshotRows(victimQueries(workflow.id));
      const res = await app.inject({ method: "PATCH", url: `/workflows/${workflow.id}`, payload: { name: "defaced" } });
      expectRefused(res);
      expectNoLeak(res, world.secret, [workflow.id]);
      await expectUnchanged(snap);
    });

    it("PUT /workflows/:id/definition is refused and changes nothing", async () => {
      const world = await seedTwoWorkspaces();
      const { workflow } = await seedVictim(world);
      setActingUser(pick(world));
      const snap = await snapshotRows(victimQueries(workflow.id));
      const res = await app.inject({
        method: "PUT",
        url: `/workflows/${workflow.id}/definition`,
        payload: definitionBody(),
      });
      expectRefused(res);
      expectNoLeak(res, world.secret, [workflow.id]);
      await expectUnchanged(snap);
    });

    it("PATCH /workflows/:id/rules/:ruleId/state is refused and changes nothing", async () => {
      const world = await seedTwoWorkspaces();
      const { workflow, rule } = await seedVictim(world);
      setActingUser(pick(world));
      const snap = await snapshotRows(victimQueries(workflow.id));
      const res = await app.inject({
        method: "PATCH",
        url: `/workflows/${workflow.id}/rules/${rule.id}/state`,
        payload: { isActive: true },
      });
      expectRefused(res);
      expectNoLeak(res, world.secret, [workflow.id, rule.id]);
      await expectUnchanged(snap);
    });

    it("DELETE /workflows/:id is refused and the workflow stays", async () => {
      const world = await seedTwoWorkspaces();
      const { workflow } = await seedVictim(world);
      setActingUser(pick(world));
      const snap = await snapshotRows(victimQueries(workflow.id));
      const res = await app.inject({ method: "DELETE", url: `/workflows/${workflow.id}` });
      expectRefused(res);
      expectNoLeak(res, world.secret, [workflow.id]);
      await expectUnchanged(snap);
    });
  });
}

// ─── Rights ───────────────────────────────────────────────────

describe("workflows family — rights (a guest and a member without manage_workflows are refused writes)", () => {
  it("a guest is refused the definition save with 403", async () => {
    const world = await seedTwoWorkspaces({ lacksCapability: "manage_workflows" });
    const { workflow } = await seedVictim(world);
    setActingUser(world.a.guest);
    const res = await app.inject({ method: "PUT", url: `/workflows/${workflow.id}/definition`, payload: definitionBody() });
    expectForbidden(res);
  });

  it("a member without manage_workflows cannot save, patch, change the rule state or delete", async () => {
    const world = await seedTwoWorkspaces({ lacksCapability: "manage_workflows" });
    const { workflow, rule } = await seedVictim(world);
    setActingUser(world.a.limited);
    const snap = await snapshotRows(victimQueries(workflow.id));

    expectForbidden(
      await app.inject({ method: "PUT", url: `/workflows/${workflow.id}/definition`, payload: definitionBody() }),
    );
    expectForbidden(
      await app.inject({ method: "PATCH", url: `/workflows/${workflow.id}`, payload: { name: "defaced" } }),
    );
    expectForbidden(
      await app.inject({
        method: "PATCH",
        url: `/workflows/${workflow.id}/rules/${rule.id}/state`,
        payload: { isActive: true },
      }),
    );
    expectForbidden(await app.inject({ method: "DELETE", url: `/workflows/${workflow.id}` }));

    await expectUnchanged(snap);
  });

  it("a member without manage_workflows can still read the workflow", async () => {
    const world = await seedTwoWorkspaces({ lacksCapability: "manage_workflows" });
    const { workflow } = await seedVictim(world);
    setActingUser(world.a.limited);
    const res = await app.inject({ method: "GET", url: `/workflows/${workflow.id}` });
    if (res.statusCode !== 200) throw new Error(`a viewer must read the workflow, got ${res.statusCode} ${res.body}`);
  });
});

// ─── Controls ─────────────────────────────────────────────────

describe("workflows family — controls (A's owner and plain member keep access)", () => {
  it("both can read the workflow", async () => {
    const world = await seedTwoWorkspaces({ lacksCapability: "manage_workflows" });
    const { workflow } = await seedVictim(world);
    await runControls("get workflow", world, () =>
      app.inject({ method: "GET", url: `/workflows/${workflow.id}` }),
    );
  });

  it("A's owner can save the definition and rename the workflow", async () => {
    const world = await seedTwoWorkspaces({ lacksCapability: "manage_workflows" });
    // No rules here: a workflow with a rule saved before the rebuild answers 409 (conversion), which is not what this control tests.
    const workflow = await prisma.workflow.create({
      data: {
        workspaceId: world.a.workspace.id,
        name: "control",
        createdById: world.a.owner.id,
        ownerId: world.a.owner.id,
      },
    });
    setActingUser(world.a.owner);
    const saved = await app.inject({
      method: "PUT",
      url: `/workflows/${workflow.id}/definition`,
      payload: definitionBody(),
    });
    if (saved.statusCode !== 200) throw new Error(`owner save must succeed, got ${saved.statusCode} ${saved.body}`);
    const renamed = await app.inject({
      method: "PATCH",
      url: `/workflows/${workflow.id}`,
      payload: { name: `ctl-${sfx()}` },
    });
    if (renamed.statusCode !== 200) throw new Error(`owner rename must succeed, got ${renamed.statusCode}`);
  });
});
