/**
 * Who may delete and hand over a workflow, the version a header change moves, the
 * shape of a refused save, and foreign ids sent in a save body (delta 04a, points
 * 1, 5, 6, 10 and the route side of 2 and 8).
 *
 * Controls keep the allowed paths honest: a refusal here is only meaningful if the
 * same request succeeds for the person who is allowed to make it.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import workflowsRoute from "../workflows.route.js";
import permissionPlugin from "../../plugins/permission.plugin.js";
import {
  seedTwoWorkspaces,
  buildAuthzApp,
  setActingUser,
  expectForbidden,
  grantCapability,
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

type Envelope = {
  success: boolean;
  error?: { code: string; message: string; details?: Record<string, unknown> };
  data?: unknown;
};

function envelope(body: string): Envelope {
  return JSON.parse(body) as Envelope;
}

let world: TwoWorkspaceWorld;

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  // The built-in Member role does not hold manage_workflows. The "member" of these tests
  // is the capable editor the rule describes, so grant the capability for real.
  await grantCapability(world.a.workspace.id, world.a.member.id, "manage_workflows");
});

/** A workflow in workspace A, owned by `ownerId`, with no rules. */
async function workflowOf(ownerId: string, name = "wf"): Promise<{ id: string }> {
  return prisma.workflow.create({
    data: {
      workspaceId: world.a.workspace.id,
      name: `${name}-${sfx()}`,
      createdById: world.a.owner.id,
      ownerId,
    },
  });
}

const rule = (steps: unknown[] = []) => ({
  trigger: { type: "task.created", config: {} },
  conditions: { match: "all", items: [] },
  steps,
  layout: {},
  isActive: false,
  runOnWorkflowChanges: false,
});

const action = (id: string, type: string, config: Record<string, unknown>) => ({
  id,
  kind: "action",
  type,
  config,
  stopOnError: true,
});

// ─── Point 1: delete gating ──────────────────────────────────────────

describe("DELETE /workflows/:id — the editor rule, then the owner or an admin (point 1)", () => {
  it("a member-role owner who holds manage_workflows deletes the workflow", async () => {
    const wf = await workflowOf(world.a.member.id, "member-owned");
    setActingUser(world.a.member);
    const res = await app.inject({ method: "DELETE", url: `/workflows/${wf.id}` });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    expect(await prisma.workflow.count({ where: { id: wf.id } })).toBe(0);
  });

  it("a capable editor who is neither the owner nor an admin is refused 403 and the workflow stays", async () => {
    const wf = await workflowOf(world.a.owner.id, "owner-owned");
    setActingUser(world.a.member);
    const res = await app.inject({ method: "DELETE", url: `/workflows/${wf.id}` });
    expectForbidden(res);
    expect(await prisma.workflow.count({ where: { id: wf.id } })).toBe(1);
  });

  it("control: the owner (an admin) deletes their own workflow", async () => {
    const wf = await workflowOf(world.a.owner.id, "control");
    setActingUser(world.a.owner);
    const res = await app.inject({ method: "DELETE", url: `/workflows/${wf.id}` });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
  });

  it("a limited user without manage_workflows is refused 403 even when they own the workflow", async () => {
    const limitedWorld = await seedTwoWorkspaces({ lacksCapability: "manage_workflows" });
    const wf = await prisma.workflow.create({
      data: {
        workspaceId: limitedWorld.a.workspace.id,
        name: `limited-${sfx()}`,
        createdById: limitedWorld.a.limited.id,
        ownerId: limitedWorld.a.limited.id,
      },
    });
    setActingUser(limitedWorld.a.limited);
    const res = await app.inject({ method: "DELETE", url: `/workflows/${wf.id}` });
    expectForbidden(res);
  });
});

// ─── Point 6: who may hand the workflow over ─────────────────────────

describe("PATCH /workflows/:id ownerId — only an admin may make an admin the owner (point 6)", () => {
  it("the owner (a member) hands the workflow to another non-admin member: 200", async () => {
    const wf = await workflowOf(world.a.member.id, "hand-over");
    setActingUser(world.a.member);
    const res = await app.inject({
      method: "PATCH",
      url: `/workflows/${wf.id}`,
      payload: { ownerId: world.a.limited.id },
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    expect((await prisma.workflow.findUniqueOrThrow({ where: { id: wf.id } })).ownerId).toBe(world.a.limited.id);
  });

  it("the owner (a member) cannot make an admin the owner: 403, and the owner stays", async () => {
    const wf = await workflowOf(world.a.member.id, "to-admin");
    setActingUser(world.a.member);
    const res = await app.inject({
      method: "PATCH",
      url: `/workflows/${wf.id}`,
      payload: { ownerId: world.a.owner.id },
    });
    expectForbidden(res);
    expect((await prisma.workflow.findUniqueOrThrow({ where: { id: wf.id } })).ownerId).toBe(world.a.member.id);
  });

  it("the owner cannot hand the workflow to a guest: 400", async () => {
    const wf = await workflowOf(world.a.member.id, "to-guest");
    setActingUser(world.a.member);
    const res = await app.inject({
      method: "PATCH",
      url: `/workflows/${wf.id}`,
      payload: { ownerId: world.a.guest.id },
    });
    expect(res.statusCode).toBe(400);
    expect(envelope(res.body).error?.code).toBe("VALIDATION");
  });

  it("the owner cannot hand the workflow to a user of another workspace: 400", async () => {
    const wf = await workflowOf(world.a.member.id, "to-stranger");
    setActingUser(world.a.member);
    const res = await app.inject({
      method: "PATCH",
      url: `/workflows/${wf.id}`,
      payload: { ownerId: world.b.owner.id },
    });
    expect(res.statusCode).toBe(400);
    expect((await prisma.workflow.findUniqueOrThrow({ where: { id: wf.id } })).ownerId).toBe(world.a.member.id);
  });

  it("an editor who is not the owner cannot change the owner: 403", async () => {
    const wf = await workflowOf(world.a.owner.id, "not-mine");
    setActingUser(world.a.member);
    const res = await app.inject({
      method: "PATCH",
      url: `/workflows/${wf.id}`,
      payload: { ownerId: world.a.member.id },
    });
    expectForbidden(res);
  });

  it("control: the owner (an admin) hands the workflow to a member: 200", async () => {
    const wf = await workflowOf(world.a.owner.id, "admin-hands-over");
    setActingUser(world.a.owner);
    const res = await app.inject({
      method: "PATCH",
      url: `/workflows/${wf.id}`,
      payload: { ownerId: world.a.member.id },
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
  });
});

// ─── Point 10: a header change moves the version ─────────────────────

describe("PATCH moves the version, so an older definition save answers 409 (point 10)", () => {
  it("a rename bumps the version; a save made from the old version is refused with the current one", async () => {
    const wf = await workflowOf(world.a.owner.id, "versioned");
    setActingUser(world.a.owner);
    const renamed = await app.inject({ method: "PATCH", url: `/workflows/${wf.id}`, payload: { name: "renamed" } });
    expect(renamed.statusCode, renamed.body.slice(0, 300)).toBe(200);
    expect((await prisma.workflow.findUniqueOrThrow({ where: { id: wf.id } })).version).toBe(2);

    const stale = await app.inject({
      method: "PUT",
      url: `/workflows/${wf.id}/definition`,
      payload: { version: 1, name: "stale", rules: [] },
    });
    expect(stale.statusCode).toBe(409);
    const body = envelope(stale.body);
    expect(body.error?.code).toBe("WORKFLOW_VERSION_CONFLICT");
    expect(body.error?.details).toEqual({ currentVersion: 2 });
  });
});

// ─── Point 5: the shape of a refused save ────────────────────────────

describe("PUT /workflows/:id/definition — a refused shape names its rule, step and field (point 5)", () => {
  it("a save of 26 rules answers VALIDATION_ERROR with ruleIndex null and field rules", async () => {
    const wf = await workflowOf(world.a.owner.id, "too-many");
    setActingUser(world.a.owner);
    const res = await app.inject({
      method: "PUT",
      url: `/workflows/${wf.id}/definition`,
      payload: { version: 1, name: "too many", rules: Array.from({ length: 26 }, () => rule()) },
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(400);
    const body = envelope(res.body);
    expect(body.error?.code).toBe("VALIDATION_ERROR");
    expect(body.error?.details).toMatchObject({ ruleIndex: null, field: "rules" });
    expect(await prisma.workflowRule.count({ where: { workflowId: wf.id } })).toBe(0);
  });

  it("an unknown step kind answers VALIDATION_ERROR naming rule 0, the step and the kind", async () => {
    const wf = await workflowOf(world.a.owner.id, "unknown-kind");
    setActingUser(world.a.owner);
    const res = await app.inject({
      method: "PUT",
      url: `/workflows/${wf.id}/definition`,
      payload: {
        version: 1,
        name: "unknown kind",
        rules: [rule([{ id: "x1", kind: "teleport", type: "task.set_status", config: {}, stopOnError: true }])],
      },
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(400);
    const body = envelope(res.body);
    expect(body.error?.code).toBe("VALIDATION_ERROR");
    expect(body.error?.details).toMatchObject({ ruleIndex: 0, stepId: "x1", field: "kind" });
  });

  it("control: a well-formed empty save is accepted", async () => {
    const wf = await workflowOf(world.a.owner.id, "well-formed");
    setActingUser(world.a.owner);
    const res = await app.inject({
      method: "PUT",
      url: `/workflows/${wf.id}/definition`,
      payload: { version: 1, name: "well formed", rules: [] },
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
  });
});

// ─── Point 2 (route side) and point 8: foreign ids in a save body ────

describe("PUT /workflows/:id/definition — an id of another workspace is refused, top level and in a branch", () => {
  let wfA: { id: string };
  let projectB: { id: string };
  let tagB: { id: string };
  let workflowB: { id: string };
  let outboundB: { id: string };

  beforeEach(async () => {
    wfA = await workflowOf(world.a.owner.id, "foreign-target");
    const s = sfx();
    projectB = await prisma.project.create({
      data: { workspaceId: world.b.workspace.id, name: "B project", slug: `b-${s}` },
    });
    tagB = await prisma.tag.create({ data: { workspaceId: world.b.workspace.id, name: `b-tag-${s}`, color: "#7C6FF7" } });
    workflowB = await prisma.workflow.create({
      data: { workspaceId: world.b.workspace.id, name: `b-wf-${s}`, createdById: world.b.owner.id, ownerId: world.b.owner.id },
    });
    outboundB = await prisma.webhookEndpoint.create({
      data: {
        workspaceId: world.b.workspace.id,
        name: "b out",
        secret: "wbk_b",
        url: "https://hooks.example.net/b",
        events: [],
        isInbound: false,
      },
    });
    setActingUser(world.a.owner);
  });

  async function save(body: object): Promise<{ status: number; error: Envelope["error"] }> {
    const res = await app.inject({ method: "PUT", url: `/workflows/${wfA.id}/definition`, payload: body });
    return { status: res.statusCode, error: envelope(res.body).error };
  }

  it("a project of another workspace in the save: refused, naming the project field", async () => {
    const out = await save({ version: 1, name: "x", projectId: projectB.id, rules: [] });
    expect(out.status).toBe(400);
    expect(out.error?.code).toBe("VALIDATION_ERROR");
    expect(out.error?.details).toMatchObject({ ruleIndex: null, field: "projectId" });
  });

  it("a tag of another workspace in a step: refused, naming the step and the field", async () => {
    const out = await save({
      version: 1,
      name: "x",
      rules: [rule([action("a1", "task.add_tag", { tagId: tagB.id })])],
    });
    expect(out.status).toBe(400);
    expect(out.error?.details).toMatchObject({ ruleIndex: 0, stepId: "a1", field: "tagId" });
  });

  it("a workflow of another workspace in workflow.run: refused", async () => {
    const out = await save({
      version: 1,
      name: "x",
      rules: [rule([action("a1", "workflow.run", { workflowId: workflowB.id })])],
    });
    expect(out.status).toBe(400);
    expect(out.error?.details).toMatchObject({ ruleIndex: 0, stepId: "a1", field: "workflowId" });
  });

  it("an outbound endpoint of another workspace in webhook.deliver: refused", async () => {
    const out = await save({
      version: 1,
      name: "x",
      rules: [rule([action("a1", "webhook.deliver", { endpointId: outboundB.id })])],
    });
    expect(out.status).toBe(400);
    expect(out.error?.details).toMatchObject({ ruleIndex: 0, stepId: "a1", field: "endpointId" });
  });

  it("a user of another workspace as a recipient: refused, naming the recipients field", async () => {
    const out = await save({
      version: 1,
      name: "x",
      rules: [
        rule([
          action("a1", "notification.send", {
            recipients: [{ kind: "user", userId: world.b.owner.id }],
            title: "hi",
          }),
        ]),
      ],
    });
    expect(out.status).toBe(400);
    expect(out.error?.details).toMatchObject({ ruleIndex: 0, stepId: "a1", field: "recipients" });
  });

  it("a foreign tag inside a branch: refused, naming the step inside the branch", async () => {
    const branch = {
      id: "b1",
      kind: "branch",
      conditions: { match: "all", items: [{ id: "c1", field: "task.status", op: "is", value: "done" }] },
      then: [action("inner", "task.add_tag", { tagId: tagB.id })],
      else: [],
    };
    const out = await save({ version: 1, name: "x", rules: [rule([branch])] });
    expect(out.status).toBe(400);
    expect(out.error?.details).toMatchObject({ ruleIndex: 0, stepId: "inner", field: "tagId" });
  });

  it("control: the same tag of this workspace is accepted", async () => {
    const own = await prisma.tag.create({
      data: { workspaceId: world.a.workspace.id, name: `a-tag-${sfx()}`, color: "#7C6FF7" },
    });
    const out = await save({
      version: 1,
      name: "x",
      rules: [rule([action("a1", "task.add_tag", { tagId: own.id })])],
    });
    expect(out.status, JSON.stringify(out.error)).toBe(200);
  });
});
