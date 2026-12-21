/**
 * Cross-workspace and rights control for the workflow usage route (spec 080, R11; contracts/api.md
 * "Pickers and usage": viewer).
 *
 * Attacks: the owner of workspace B, or a demo-session user, reads A's usage. Each gets a refusal with
 * no leak of A's workspace id. Rights: a guest of A is refused with 403. Controls: A's owner reads the
 * two counts and their allowances.
 */
import { describe, it, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import workflowUsageRoute from "../workflow-usage.route.js";
import permissionPlugin from "../../plugins/permission.plugin.js";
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
  app = await buildAuthzApp([permissionPlugin, workflowUsageRoute]);
});

afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});

function usageUrl(world: TwoWorkspaceWorld): string {
  return `/workspaces/${world.a.workspace.id}/workflow-usage`;
}

// ─── Attacks ──────────────────────────────────────────────────

for (const [label, pick] of [
  ["the owner of workspace B", (w: TwoWorkspaceWorld) => w.b.owner],
  ["a demo-session attacker", (w: TwoWorkspaceWorld) => w.demo.user],
] as const) {
  describe(`workflow usage — attacks by ${label}`, () => {
    it("GET /workspaces/:id/workflow-usage is refused with no leak", async () => {
      const world = await seedTwoWorkspaces();
      setActingUser(pick(world));
      const res = await app.inject({ method: "GET", url: usageUrl(world) });
      expectRefused(res);
      expectNoLeak(res, world.secret, [world.a.workspace.id]);
    });
  });
}

// ─── Rights ───────────────────────────────────────────────────

describe("workflow usage — rights (a guest is refused)", () => {
  it("a guest of A is refused with 403", async () => {
    const world = await seedTwoWorkspaces({ lacksCapability: "manage_workflows" });
    setActingUser(world.a.guest);
    expectForbidden(await app.inject({ method: "GET", url: usageUrl(world) }));
  });
});

// ─── Controls ─────────────────────────────────────────────────

describe("workflow usage — controls (A's owner reads the counts)", () => {
  it("the owner reads the two counts and their allowances", async () => {
    const world = await seedTwoWorkspaces();
    setActingUser(world.a.owner);
    const res = await app.inject({ method: "GET", url: usageUrl(world) });
    if (res.statusCode !== 200) throw new Error(`owner must read the usage, got ${res.statusCode} ${res.body}`);
    const body = JSON.parse(res.body) as { data: Record<string, unknown> };
    for (const key of ["rulesOn", "rulesAllowance", "runsThisMonth", "runsAllowance", "period", "enforcement"]) {
      if (!(key in body.data)) throw new Error(`the usage answer lacks ${key}: ${res.body}`);
    }
  });
});
