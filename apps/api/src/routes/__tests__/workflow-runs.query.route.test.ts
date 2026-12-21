/**
 * The run list's query checks (fix round 17b, items 3 and 9): `page` is capped at 10000, and `from` and
 * `to` take a full ISO date-time or a real calendar day, and nothing else. Refusals are 400s before the
 * service runs. Runs through the real route with the permission plugin.
 */
import { describe, it, beforeAll, afterAll, expect } from "vitest";
import type { FastifyInstance } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import workflowRunsRoute from "../workflow-runs.route.js";
import permissionPlugin from "../../plugins/permission.plugin.js";
import { seedTwoWorkspaces, buildAuthzApp, setActingUser, teardownAuthzHarness } from "./authz-harness.js";
import type { TwoWorkspaceWorld } from "./authz-harness.js";

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildAuthzApp([permissionPlugin, workflowRunsRoute]);
});

afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});

async function seedWorkflow(world: TwoWorkspaceWorld): Promise<string> {
  const workflow = await prisma.workflow.create({
    data: {
      workspaceId: world.a.workspace.id,
      name: "Query checks",
      createdById: world.a.owner.id,
      ownerId: world.a.owner.id,
    },
  });
  return workflow.id;
}

describe("GET /workflows/:id/runs — query checks", () => {
  it("page 10001 is refused with 400", async () => {
    const world = await seedTwoWorkspaces();
    const workflowId = await seedWorkflow(world);
    setActingUser(world.a.owner);
    const res = await app.inject({ method: "GET", url: `/workflows/${workflowId}/runs?page=10001` });
    // The harness has no app error handler, so the body is Fastify's default; the status is the contract.
    expect(res.statusCode).toBe(400);
  });

  it("page 10000 is accepted", async () => {
    const world = await seedTwoWorkspaces();
    const workflowId = await seedWorkflow(world);
    setActingUser(world.a.owner);
    const res = await app.inject({ method: "GET", url: `/workflows/${workflowId}/runs?page=10000` });
    expect(res.statusCode).toBe(200);
  });

  it("a date-only `to` and a full ISO `from` are accepted", async () => {
    const world = await seedTwoWorkspaces();
    const workflowId = await seedWorkflow(world);
    setActingUser(world.a.owner);
    const res = await app.inject({
      method: "GET",
      url: `/workflows/${workflowId}/runs?from=2026-12-01T00:00:00.000Z&to=2026-12-10`,
    });
    expect(res.statusCode).toBe(200);
  });

  it("a day that does not exist is refused with 400", async () => {
    const world = await seedTwoWorkspaces();
    const workflowId = await seedWorkflow(world);
    setActingUser(world.a.owner);
    const res = await app.inject({ method: "GET", url: `/workflows/${workflowId}/runs?to=2026-02-31` });
    expect(res.statusCode).toBe(400);
  });

  it("a value that is neither a date nor a date-time is refused with 400", async () => {
    const world = await seedTwoWorkspaces();
    const workflowId = await seedWorkflow(world);
    setActingUser(world.a.owner);
    const res = await app.inject({ method: "GET", url: `/workflows/${workflowId}/runs?from=yesterday` });
    expect(res.statusCode).toBe(400);
  });
});
