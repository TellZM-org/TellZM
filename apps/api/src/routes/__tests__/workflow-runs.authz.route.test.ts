/**
 * Cross-workspace and rights control for the run routes (spec 080, T064; contracts/api.md "Who").
 *
 * Attacks: the owner of workspace B names A's workflow and A's run. Each gets the standard 404, and
 * A's run stays as it was. Rights: a guest of A is refused the reads with 403; a member without
 * manage_workflows reads but cannot cancel (403). Controls: A's owner reads and cancels a waiting run;
 * cancelling it again is a 409.
 */
import { describe, it, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import workflowRunsRoute from "../workflow-runs.route.js";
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
  teardownAuthzHarness,
} from "./authz-harness.js";
import type { TwoWorkspaceWorld, UserRow } from "./authz-harness.js";

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildAuthzApp([permissionPlugin, workflowRunsRoute]);
});

afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});

/** A's workflow with one waiting run and one finished run. */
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
      triggerType: "task.created",
      conditions: { match: "all", items: [] },
      schemaVersion: 2,
    },
  });
  const waiting = await prisma.workflowRun.create({
    data: {
      workflowId: workflow.id,
      ruleId: rule.id,
      eventId: `evt-wait-${world.secret}`,
      eventType: "task.created",
      status: "WAITING",
      startedAt: new Date(),
      resumeAt: new Date(Date.now() + 60_000),
    },
  });
  const finished = await prisma.workflowRun.create({
    data: {
      workflowId: workflow.id,
      ruleId: rule.id,
      eventId: `evt-done-${world.secret}`,
      eventType: "task.created",
      status: "SUCCESS",
      startedAt: new Date(),
      completedAt: new Date(),
      durationMs: 5,
    },
  });
  return { workflow, rule, waiting, finished };
}

function victimQueries(workflowId: string, runId: string) {
  return {
    run: () => prisma.workflowRun.findUniqueOrThrow({ where: { id: runId } }),
    workflow: () => prisma.workflow.findUniqueOrThrow({ where: { id: workflowId } }),
  };
}

// ─── Attacks ──────────────────────────────────────────────────

for (const [label, pick] of [
  ["the owner of workspace B", (w: TwoWorkspaceWorld): UserRow => w.b.owner],
  ["a demo-session attacker", (w: TwoWorkspaceWorld): UserRow => w.demo.user],
] as const) {
  describe(`workflow runs — attacks by ${label}`, () => {
    it("GET /workflows/:id/runs is refused with no leak", async () => {
      const world = await seedTwoWorkspaces();
      const { workflow, waiting } = await seedVictim(world);
      setActingUser(pick(world));
      const res = await app.inject({ method: "GET", url: `/workflows/${workflow.id}/runs` });
      expectRefused(res);
      expectNoLeak(res, world.secret, [workflow.id, waiting.id]);
    });

    it("GET /workflow-runs/:runId is refused with no leak", async () => {
      const world = await seedTwoWorkspaces();
      const { workflow, waiting } = await seedVictim(world);
      setActingUser(pick(world));
      const res = await app.inject({ method: "GET", url: `/workflow-runs/${waiting.id}` });
      expectRefused(res);
      expectNoLeak(res, world.secret, [workflow.id, waiting.id]);
    });

    it("POST cancel is refused and the waiting run stays waiting", async () => {
      const world = await seedTwoWorkspaces();
      const { workflow, waiting } = await seedVictim(world);
      setActingUser(pick(world));
      const snap = await snapshotRows(victimQueries(workflow.id, waiting.id));
      const res = await app.inject({
        method: "POST",
        url: `/workflows/${workflow.id}/runs/${waiting.id}/cancel`,
      });
      expectRefused(res);
      expectNoLeak(res, world.secret, [workflow.id, waiting.id]);
      await expectUnchanged(snap);
    });
  });
}

// ─── Rights ───────────────────────────────────────────────────

describe("workflow runs — rights (a guest is refused the reads; a member without manage_workflows cannot cancel)", () => {
  it("a guest of A is refused the run list and the run detail with 403", async () => {
    const world = await seedTwoWorkspaces({ lacksCapability: "manage_workflows" });
    const { workflow, waiting } = await seedVictim(world);
    setActingUser(world.a.guest);
    expectForbidden(await app.inject({ method: "GET", url: `/workflows/${workflow.id}/runs` }));
    expectForbidden(await app.inject({ method: "GET", url: `/workflow-runs/${waiting.id}` }));
  });

  it("a member without manage_workflows reads the runs but cannot cancel, and the run is unchanged", async () => {
    const world = await seedTwoWorkspaces({ lacksCapability: "manage_workflows" });
    const { workflow, waiting } = await seedVictim(world);
    setActingUser(world.a.limited);
    const snap = await snapshotRows(victimQueries(workflow.id, waiting.id));

    const list = await app.inject({ method: "GET", url: `/workflows/${workflow.id}/runs` });
    if (list.statusCode !== 200) throw new Error(`a viewer must read the runs, got ${list.statusCode} ${list.body}`);
    const detail = await app.inject({ method: "GET", url: `/workflow-runs/${waiting.id}` });
    if (detail.statusCode !== 200) throw new Error(`a viewer must read the run, got ${detail.statusCode} ${detail.body}`);

    expectForbidden(await app.inject({ method: "POST", url: `/workflows/${workflow.id}/runs/${waiting.id}/cancel` }));
    await expectUnchanged(snap);
  });
});

// ─── Controls ─────────────────────────────────────────────────

// ─── Same workspace, another workflow ─────────────────────────

describe("workflow runs — a run of another workflow in the same workspace", () => {
  it("cancelling it through an editor's own workflow URL answers 404 and leaves it unchanged", async () => {
    const world = await seedTwoWorkspaces();
    const { workflow } = await seedVictim(world);
    // A second workflow of the same workspace, with a waiting run of its own.
    const other = await prisma.workflow.create({
      data: {
        workspaceId: world.a.workspace.id,
        name: `${world.secret}-OTHER-WORKFLOW`,
        createdById: world.a.owner.id,
        ownerId: world.a.owner.id,
      },
    });
    const otherRun = await prisma.workflowRun.create({
      data: {
        workflowId: other.id,
        eventId: `evt-other-${world.secret}`,
        eventType: "task.created",
        status: "WAITING",
        startedAt: new Date(),
        resumeAt: new Date(Date.now() + 60_000),
      },
    });
    setActingUser(world.a.owner);
    const snap = await snapshotRows({
      run: () => prisma.workflowRun.findUniqueOrThrow({ where: { id: otherRun.id } }),
    });

    const res = await app.inject({
      method: "POST",
      url: `/workflows/${workflow.id}/runs/${otherRun.id}/cancel`,
    });
    expectRefused(res);
    expectNoLeak(res, world.secret, [other.id, otherRun.id]);
    await expectUnchanged(snap);
  });
});

describe("workflow runs — controls (A's owner reads and cancels)", () => {
  it("the owner cancels a waiting run once; a second cancel answers 409", async () => {
    const world = await seedTwoWorkspaces({ lacksCapability: "manage_workflows" });
    const { workflow, waiting } = await seedVictim(world);
    setActingUser(world.a.owner);

    const cancelled = await app.inject({ method: "POST", url: `/workflows/${workflow.id}/runs/${waiting.id}/cancel` });
    if (cancelled.statusCode !== 200) throw new Error(`owner cancel must succeed, got ${cancelled.statusCode} ${cancelled.body}`);
    const row = await prisma.workflowRun.findUniqueOrThrow({ where: { id: waiting.id } });
    if (row.status !== "CANCELLED") throw new Error(`expected CANCELLED, got ${row.status}`);
    if (row.error === null || !row.error.startsWith("cancelled by ")) {
      throw new Error(`expected the reason "cancelled by …", got ${row.error}`);
    }

    const again = await app.inject({ method: "POST", url: `/workflows/${workflow.id}/runs/${waiting.id}/cancel` });
    if (again.statusCode !== 409) throw new Error(`a second cancel must answer 409, got ${again.statusCode}`);
  });

  it("the owner reads the run list filtered by status", async () => {
    const world = await seedTwoWorkspaces({ lacksCapability: "manage_workflows" });
    const { workflow } = await seedVictim(world);
    setActingUser(world.a.owner);
    const res = await app.inject({ method: "GET", url: `/workflows/${workflow.id}/runs?status=SUCCESS` });
    if (res.statusCode !== 200) throw new Error(`owner must read the runs, got ${res.statusCode} ${res.body}`);
    const body = JSON.parse(res.body) as { data: { status: string }[]; meta: { total: number } };
    if (body.meta.total !== 1 || body.data[0]?.status !== "SUCCESS") {
      throw new Error(`expected one SUCCESS run, got ${res.body}`);
    }
  });
});
