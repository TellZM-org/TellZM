/**
 * The editing routes of a workflow need `manage_workflows` (spec 080, T112, FR-040).
 *
 * - a Member without the capability is refused 403 on every editing route, and the workflow is unchanged;
 * - the same member reads the workflow and the recipes (view-only), and the detail says canEdit is false;
 * - a guest is refused the detail and the recipes (403).
 */
import { describe, it, beforeAll, afterAll, expect } from "vitest";
import type { FastifyInstance } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import workflowsRoute from "../workflows.route.js";
import permissionPlugin from "../../plugins/permission.plugin.js";
import {
  seedTwoWorkspaces,
  buildAuthzApp,
  setActingUser,
  expectForbidden,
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

/** A workflow of workspace A, owned by its OWNER, with no rules. */
async function seedWorkflow(world: TwoWorkspaceWorld): Promise<string> {
  const workflow = await prisma.workflow.create({
    data: {
      workspaceId: world.a.workspace.id,
      name: `Editing ${world.secret}`,
      createdById: world.a.owner.id,
      ownerId: world.a.owner.id,
    },
  });
  return workflow.id;
}

const draft = () => ({
  trigger: { type: "task.created", config: {} },
  conditions: { match: "all", items: [] },
  steps: [],
  layout: {},
  isActive: false,
  runOnWorkflowChanges: false,
});

type EditingCase = {
  label: string;
  method: "POST" | "PATCH" | "PUT" | "DELETE";
  url: (workflowId: string) => string;
  payload?: Record<string, unknown>;
};

/** Every route that changes a workflow or its rules, with a payload the route would otherwise accept. */
const EDITING_ROUTES: EditingCase[] = [
  { label: "save the definition", method: "PUT", url: (id) => `/workflows/${id}/definition`, payload: { version: 1, name: "x", rules: [] } },
  { label: "rename or switch on", method: "PATCH", url: (id) => `/workflows/${id}`, payload: { name: "Renamed" } },
  { label: "delete", method: "DELETE", url: (id) => `/workflows/${id}` },
  { label: "turn a rule on or off", method: "PATCH", url: (id) => `/workflows/${id}/rules/missing/state`, payload: { isActive: true } },
  { label: "test a rule", method: "POST", url: (id) => `/workflows/${id}/test`, payload: { rule: draft() } },
  { label: "duplicate", method: "POST", url: (id) => `/workflows/${id}/duplicate`, payload: {} },
  { label: "approve", method: "POST", url: (id) => `/workflows/${id}/approvals/missing/approve` },
  { label: "reject", method: "POST", url: (id) => `/workflows/${id}/approvals/missing/reject`, payload: { reason: "no" } },
];

for (const routeCase of EDITING_ROUTES) {
  it(`a member without manage_workflows is refused to ${routeCase.label} (403), and the workflow is unchanged`, async () => {
    const world = await seedTwoWorkspaces({ lacksCapability: "manage_workflows" });
    const workflowId = await seedWorkflow(world);
    setActingUser(world.a.limited);
    const res = await app.inject({
      method: routeCase.method,
      url: routeCase.url(workflowId),
      ...(routeCase.payload === undefined ? {} : { payload: routeCase.payload }),
    });
    expectForbidden(res);
    const row = await prisma.workflow.findUniqueOrThrow({ where: { id: workflowId } });
    expect(row.name).toBe(`Editing ${world.secret}`);
    expect(row.version).toBe(1);
  });
}

it("a member without manage_workflows is refused to create a workflow (403)", async () => {
  const world = await seedTwoWorkspaces({ lacksCapability: "manage_workflows" });
  setActingUser(world.a.limited);
  const res = await app.inject({
    method: "POST",
    url: `/workspaces/${world.a.workspace.id}/workflows`,
    payload: { name: "Not allowed" },
  });
  expectForbidden(res);
});

it("view-only: a member without manage_workflows reads the workflow, which says canEdit is false", async () => {
  const world = await seedTwoWorkspaces({ lacksCapability: "manage_workflows" });
  const workflowId = await seedWorkflow(world);
  setActingUser(world.a.limited);
  const res = await app.inject({ method: "GET", url: `/workflows/${workflowId}` });
  expect(res.statusCode, res.body).toBe(200);
  const body = JSON.parse(res.body) as { data: { permissions: { canEdit: boolean; canDelete: boolean } } };
  expect(body.data.permissions.canEdit).toBe(false);
  expect(body.data.permissions.canDelete).toBe(false);
});

it("view-only: a member without manage_workflows reads the recipes", async () => {
  const world = await seedTwoWorkspaces({ lacksCapability: "manage_workflows" });
  setActingUser(world.a.limited);
  const res = await app.inject({ method: "GET", url: `/workspaces/${world.a.workspace.id}/workflow-recipes` });
  expect(res.statusCode, res.body).toBe(200);
  const body = JSON.parse(res.body) as { data: { key: string }[] };
  expect(body.data).toHaveLength(6);
});

it("a guest is refused the detail and the recipes (403)", async () => {
  const world = await seedTwoWorkspaces();
  const workflowId = await seedWorkflow(world);
  setActingUser(world.a.guest);
  expectForbidden(await app.inject({ method: "GET", url: `/workflows/${workflowId}` }));
  expectForbidden(await app.inject({ method: "GET", url: `/workspaces/${world.a.workspace.id}/workflow-recipes` }));
});
