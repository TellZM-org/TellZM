/**
 * PUT /workflows/:workflowId/definition (spec 080, T019): the happy path, the
 * version conflict (409) and a refused rule (400 naming it).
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

type Envelope = { success: boolean; data?: unknown; error?: { code: string; message: string; details?: unknown } };

function parse(body: string): Envelope {
  return JSON.parse(body) as Envelope;
}

const notify = (userId: string) => ({
  id: "n1",
  kind: "action",
  type: "notification.send",
  config: { recipients: [{ kind: "user", userId }], title: "Created: {{task.title}}" },
  stopOnError: true,
});

const rule = (userId: string) => ({
  trigger: { type: "task.created", config: {} },
  conditions: { match: "all", items: [] },
  steps: [notify(userId)],
  layout: { n1: { x: 120, y: 40 } },
  isActive: false,
  runOnWorkflowChanges: false,
});

describe("PUT /workflows/:workflowId/definition", () => {
  it("saves the definition and answers the workflow detail with the new version", async () => {
    const world = await seedTwoWorkspaces();
    const workflow = await prisma.workflow.create({
      data: { workspaceId: world.a.workspace.id, name: "Route save", createdById: world.a.owner.id, ownerId: world.a.owner.id },
    });
    setActingUser(world.a.owner);

    const res = await app.inject({
      method: "PUT",
      url: `/workflows/${workflow.id}/definition`,
      payload: { version: 1, name: "Route save", rules: [rule(world.a.owner.id)] },
    });

    if (res.statusCode !== 200) throw new Error(`expected 200, got ${res.statusCode} ${res.body}`);
    const body = parse(res.body);
    const data = body.data as { version: number; rules: { id: string; summary: string }[]; permissions: { canEdit: boolean } };
    if (data.version !== 2) throw new Error(`expected version 2, got ${data.version}`);
    if (data.rules.length !== 1) throw new Error(`expected 1 rule, got ${data.rules.length}`);
    if (!data.rules[0]?.summary.includes("task")) throw new Error(`expected a summary, got ${data.rules[0]?.summary}`);
    if (data.permissions.canEdit !== true) throw new Error("the owner must be able to edit");
    const stored = await prisma.workflowRule.count({ where: { workflowId: workflow.id, schemaVersion: 2 } });
    if (stored !== 1) throw new Error(`expected 1 stored rule, got ${stored}`);
  });

  it("answers 409 WORKFLOW_VERSION_CONFLICT with the current version when the save is stale", async () => {
    const world = await seedTwoWorkspaces();
    const workflow = await prisma.workflow.create({
      data: { workspaceId: world.a.workspace.id, name: "Stale", createdById: world.a.owner.id, ownerId: world.a.owner.id, version: 3 },
    });
    setActingUser(world.a.owner);

    const res = await app.inject({
      method: "PUT",
      url: `/workflows/${workflow.id}/definition`,
      payload: { version: 1, name: "Stale", rules: [] },
    });

    if (res.statusCode !== 409) throw new Error(`expected 409, got ${res.statusCode} ${res.body}`);
    const body = parse(res.body);
    expectCode(body, "WORKFLOW_VERSION_CONFLICT");
    const details = body.error?.details as { currentVersion?: number } | undefined;
    if (details?.currentVersion !== 3) throw new Error(`expected currentVersion 3, got ${JSON.stringify(details)}`);
  });

  it("answers 400 naming the rule and the field when a rule is refused, and saves nothing", async () => {
    const world = await seedTwoWorkspaces();
    const workflow = await prisma.workflow.create({
      data: { workspaceId: world.a.workspace.id, name: "Refused", createdById: world.a.owner.id, ownerId: world.a.owner.id },
    });
    setActingUser(world.a.owner);

    const res = await app.inject({
      method: "PUT",
      url: `/workflows/${workflow.id}/definition`,
      payload: {
        version: 1,
        name: "Refused",
        rules: [{ ...rule(world.b.owner.id) }], // B's person is not a member of A
      },
    });

    if (res.statusCode !== 400) throw new Error(`expected 400, got ${res.statusCode} ${res.body}`);
    const body = parse(res.body);
    expectCode(body, "VALIDATION_ERROR");
    const details = body.error?.details as { ruleIndex?: number; stepId?: string; field?: string } | undefined;
    if (details?.ruleIndex !== 0 || details.stepId !== "n1" || details.field !== "recipients") {
      throw new Error(`expected the rule, step and field named, got ${JSON.stringify(details)}`);
    }
    const after = await prisma.workflow.findUniqueOrThrow({ where: { id: workflow.id } });
    if (after.version !== 1) throw new Error(`a refused save must not move the version, got ${after.version}`);
  });
});

function expectCode(body: Envelope, code: string): void {
  if (body.error?.code !== code) throw new Error(`expected error code ${code}, got ${JSON.stringify(body.error)}`);
}
