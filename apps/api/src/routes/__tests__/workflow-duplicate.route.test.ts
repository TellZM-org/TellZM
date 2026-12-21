/**
 * POST /workflows/:workflowId/duplicate (spec 080, T111, FR-044).
 *
 * - the copy is 201, off, named "Copy of ‹name›" by default, owned by the caller, in the same project;
 * - its rules are new rows (new ids) with the source's content;
 * - the source is unchanged.
 */
import { describe, it, beforeAll, afterAll, expect } from "vitest";
import type { FastifyInstance } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import workflowsRoute from "../workflows.route.js";
import permissionPlugin from "../../plugins/permission.plugin.js";
import { createWorkflow } from "../../services/workflow/workflow.service.js";
import {
  seedTwoWorkspaces,
  buildAuthzApp,
  setActingUser,
  teardownAuthzHarness,
} from "./authz-harness.js";

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildAuthzApp([permissionPlugin, workflowsRoute]);
});

afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});

type Detail = {
  id: string;
  name: string;
  isActive: boolean;
  projectId: string | null;
  owner: { id: string } | null;
  rules: { id: string; needsConversion: boolean }[];
};

function detailOf(body: string): Detail {
  const parsed = JSON.parse(body) as { data: Detail };
  return parsed.data;
}

it("duplicate: the copy is off, named Copy of the source, owned by the caller, with new rule ids", async () => {
  const world = await seedTwoWorkspaces();
  const source = await createWorkflow(prisma, world.a.workspace.id, world.a.owner.id, {
    name: "Chase overdue",
    recipe: { key: "remind_assignee_overdue", inputs: {} },
  });
  if (!("id" in source)) throw new Error(`source was not created: ${JSON.stringify(source)}`);
  const sourceRuleIds = source.rules.map((rule) => rule.id);

  setActingUser(world.a.owner);
  const res = await app.inject({ method: "POST", url: `/workflows/${source.id}/duplicate`, payload: {} });

  expect(res.statusCode, res.body).toBe(201);
  const copy = detailOf(res.body);
  expect(copy.id).not.toBe(source.id);
  expect(copy.name).toBe("Copy of Chase overdue");
  expect(copy.isActive).toBe(false);
  expect(copy.owner?.id).toBe(world.a.owner.id);
  expect(copy.rules).toHaveLength(sourceRuleIds.length);
  for (const rule of copy.rules) {
    expect(sourceRuleIds).not.toContain(rule.id);
    expect(rule.needsConversion).toBe(false);
  }
  const unchanged = await prisma.workflow.findUniqueOrThrow({ where: { id: source.id } });
  expect(unchanged.name).toBe("Chase overdue");
});

it("duplicate: an explicit name is used, and the project is kept", async () => {
  const world = await seedTwoWorkspaces();
  const project = await prisma.project.create({
    data: { workspaceId: world.a.workspace.id, name: "Ops", slug: `ops-${Math.random().toString(36).slice(2, 8)}` },
  });
  const source = await createWorkflow(prisma, world.a.workspace.id, world.a.owner.id, {
    name: "Scoped",
    projectId: project.id,
  });
  if (!("id" in source)) throw new Error(`source was not created: ${JSON.stringify(source)}`);

  setActingUser(world.a.owner);
  const res = await app.inject({
    method: "POST",
    url: `/workflows/${source.id}/duplicate`,
    payload: { name: "Scoped (second)" },
  });

  expect(res.statusCode, res.body).toBe(201);
  const copy = detailOf(res.body);
  expect(copy.name).toBe("Scoped (second)");
  expect(copy.projectId).toBe(project.id);
});
