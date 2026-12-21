/**
 * Review round R7 (spec 078) — findings of the second independent review
 * (2026-12-11) that were confirmed against the code.
 *
 *   webhook endpoints — PATCH /webhook-endpoints/:endpointId needed only
 *     membership (a guest could re-point an endpoint), did not judge the new
 *     URL, and the three by-id routes told a foreign id (403) from a missing
 *     one (404).
 *   project template gallery — POST /templates/gallery/:templateId/import let
 *     a guest create a project, and told a foreign workspace id (403) from a
 *     missing one; GET /templates/gallery/:templateId returned unpublished
 *     global templates.
 *   webhook subscriptions — DELETE /webhook-subscriptions/:endpointId deleted
 *     ANY endpoint of the connection's workspace (an inbound endpoint too),
 *     and told a foreign id (403) from a missing one (404).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import type { FastifyInstance } from "fastify";

process.env["ENCRYPTION_KEY"] ??= "c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8";

import { prisma } from "../../__tests__/setup.js";
import permissionPlugin from "../../plugins/permission.plugin.js";
import integrationsRoute from "../integrations.route.js";
import templatesRoute from "../templates.route.js";
import workflowsRoute from "../workflows.route.js";
import webhookSubscriptionsRoute from "../webhook-subscriptions.route.js";
import { hashToken } from "../../services/oauth.service.js";
import {
  seedTwoWorkspaces,
  buildAuthzApp,
  setActingUser,
  expectRefused,
  expectForbidden,
  teardownAuthzHarness,
} from "./authz-harness.js";
import type { TwoWorkspaceWorld, UserRow } from "./authz-harness.js";

let app: FastifyInstance;
let world: TwoWorkspaceWorld;

beforeAll(async () => {
  app = await buildAuthzApp([permissionPlugin, integrationsRoute, templatesRoute, workflowsRoute, webhookSubscriptionsRoute]);
});

afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});

beforeEach(async () => {
  world = await seedTwoWorkspaces();
});

const sfx = (): string => Math.random().toString(36).slice(2, 9);

async function fire(
  user: UserRow,
  req: { method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; url: string; payload?: Record<string, unknown> },
) {
  setActingUser(user);
  return app.inject(req);
}

const mkEndpoint = (workspaceId: string, over: Record<string, unknown> = {}) =>
  prisma.webhookEndpoint.create({
    data: {
      workspaceId,
      name: "out",
      secret: "wbk_test",
      url: "https://hooks.example.net/in",
      events: [],
      isInbound: false,
      ...over,
    },
  });

// ─── Webhook endpoints by id ─────────────────────────────────────────────────

describe("webhook endpoints by id — odd bodies and who reads deliveries", () => {
  it("PATCH — a wrong-typed or empty url is a 400; the row is unchanged", async () => {
    const ep = await mkEndpoint(world.a.workspace.id);
    for (const url of [["https://example.com"], "", 7]) {
      const res = await fire(world.a.owner, {
        method: "PATCH",
        url: `/webhook-endpoints/${ep.id}`,
        payload: { url } as Record<string, unknown>,
      });
      expect(res.statusCode, JSON.stringify(url)).toBe(400);
    }
    expect((await prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: ep.id } })).url).toBe(
      "https://hooks.example.net/in",
    );
  });

  it("PATCH — no body at all changes nothing and does not crash", async () => {
    const ep = await mkEndpoint(world.a.workspace.id);
    const res = await fire(world.a.owner, { method: "PATCH", url: `/webhook-endpoints/${ep.id}` });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
  });

  it("deliveries — a guest is forbidden", async () => {
    const ep = await mkEndpoint(world.a.workspace.id);
    await prisma.webhookDelivery.create({
      data: { endpointId: ep.id, event: "x", payload: { secret: "payload" }, attempt: 1 },
    });
    const res = await fire(world.a.guest, { method: "GET", url: `/webhook-endpoints/${ep.id}/deliveries` });
    expectForbidden(res);
    expect(res.body).not.toContain("payload");
  });

  it("deliveries — a limit that is not a number, or is huge, is answered normally", async () => {
    const ep = await mkEndpoint(world.a.workspace.id);
    for (const limit of ["abc", "99999999", "-4"]) {
      const res = await fire(world.a.owner, {
        method: "GET",
        url: `/webhook-endpoints/${ep.id}/deliveries?limit=${limit}`,
      });
      expect(res.statusCode, limit).toBe(200);
    }
  });
});

describe("webhook endpoints by id", () => {
  it("PATCH — an outsider is answered like a missing endpoint; the row is unchanged", async () => {
    const ep = await mkEndpoint(world.a.workspace.id);
    const res = await fire(world.b.owner, {
      method: "PATCH",
      url: `/webhook-endpoints/${ep.id}`,
      payload: { url: "https://attacker.example.net/steal" },
    });
    expectRefused(res);
    expect((await prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: ep.id } })).url).toBe(
      "https://hooks.example.net/in",
    );
  });

  it("DELETE — an outsider is answered like a missing endpoint; the row stays", async () => {
    const ep = await mkEndpoint(world.a.workspace.id);
    const res = await fire(world.b.owner, { method: "DELETE", url: `/webhook-endpoints/${ep.id}` });
    expectRefused(res);
    expect(await prisma.webhookEndpoint.count({ where: { id: ep.id } })).toBe(1);
  });

  it("GET deliveries — an outsider is answered like a missing endpoint", async () => {
    const ep = await mkEndpoint(world.a.workspace.id);
    const res = await fire(world.b.owner, { method: "GET", url: `/webhook-endpoints/${ep.id}/deliveries` });
    expectRefused(res);
  });

  it("PATCH — a guest of the workspace is forbidden; the row is unchanged", async () => {
    const ep = await mkEndpoint(world.a.workspace.id);
    const res = await fire(world.a.guest, {
      method: "PATCH",
      url: `/webhook-endpoints/${ep.id}`,
      payload: { url: "https://elsewhere.example.net/x" },
    });
    expectForbidden(res);
    expect((await prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: ep.id } })).url).toBe(
      "https://hooks.example.net/in",
    );
  });

  it("PATCH — a plain member (no manage_integrations) is forbidden", async () => {
    const ep = await mkEndpoint(world.a.workspace.id);
    const res = await fire(world.a.member, {
      method: "PATCH",
      url: `/webhook-endpoints/${ep.id}`,
      payload: { name: "renamed" },
    });
    expectForbidden(res);
    expect((await prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: ep.id } })).name).toBe("out");
  });

  it("PATCH — a private address is refused at save time (400); the row is unchanged", async () => {
    const ep = await mkEndpoint(world.a.workspace.id);
    const res = await fire(world.a.owner, {
      method: "PATCH",
      url: `/webhook-endpoints/${ep.id}`,
      payload: { url: "http://169.254.169.254/latest/meta-data/" },
    });
    expect(res.statusCode).toBe(400);
    expect((await prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: ep.id } })).url).toBe(
      "https://hooks.example.net/in",
    );
  });

  it("control: the owner updates the URL and the name", async () => {
    const ep = await mkEndpoint(world.a.workspace.id);
    const res = await fire(world.a.owner, {
      method: "PATCH",
      url: `/webhook-endpoints/${ep.id}`,
      payload: { url: "https://hooks.example.net/v2", name: "renamed" },
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    const row = await prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: ep.id } });
    expect(row.url).toBe("https://hooks.example.net/v2");
    expect(row.name).toBe("renamed");
  });

  it("control: the owner deletes an endpoint and reads its deliveries", async () => {
    const ep = await mkEndpoint(world.a.workspace.id);
    const list = await fire(world.a.owner, { method: "GET", url: `/webhook-endpoints/${ep.id}/deliveries` });
    expect(list.statusCode, list.body.slice(0, 200)).toBe(200);
    const del = await fire(world.a.owner, { method: "DELETE", url: `/webhook-endpoints/${ep.id}` });
    expect(del.statusCode, del.body.slice(0, 200)).toBe(200);
    expect(await prisma.webhookEndpoint.count({ where: { id: ep.id } })).toBe(0);
  });
});

// ─── Project template gallery ────────────────────────────────────────────────

describe("project template gallery", () => {
  const mkGlobal = (isPublished: boolean) =>
    prisma.template.create({
      data: {
        workspaceId: world.b.workspace.id,
        name: `gallery-${sfx()}`,
        isGlobal: true,
        isPublished,
        structure: { sections: [] },
      },
    });

  it("import — a guest of the target workspace is forbidden; no project is created", async () => {
    const tpl = await mkGlobal(true);
    const before = await prisma.project.count({ where: { workspaceId: world.a.workspace.id } });
    const res = await fire(world.a.guest, {
      method: "POST",
      url: `/templates/gallery/${tpl.id}/import`,
      payload: { workspaceId: world.a.workspace.id, name: "planted" },
    });
    expectForbidden(res);
    expect(await prisma.project.count({ where: { workspaceId: world.a.workspace.id } })).toBe(before);
  });

  it("import — an outsider naming another workspace is answered like a missing one", async () => {
    const tpl = await mkGlobal(true);
    const before = await prisma.project.count({ where: { workspaceId: world.a.workspace.id } });
    const res = await fire(world.b.owner, {
      method: "POST",
      url: `/templates/gallery/${tpl.id}/import`,
      payload: { workspaceId: world.a.workspace.id, name: "planted" },
    });
    expectRefused(res);
    expect(await prisma.project.count({ where: { workspaceId: world.a.workspace.id } })).toBe(before);
  });

  it("detail — an unpublished global template is not found", async () => {
    const tpl = await mkGlobal(false);
    const res = await fire(world.a.member, { method: "GET", url: `/templates/gallery/${tpl.id}` });
    expect(res.statusCode).toBe(404);
  });

  it("import — a member whose role cannot create projects is forbidden (the built-in Member role)", async () => {
    const tpl = await mkGlobal(true);
    const before = await prisma.project.count({ where: { workspaceId: world.a.workspace.id } });
    const res = await fire(world.a.member, {
      method: "POST",
      url: `/templates/gallery/${tpl.id}/import`,
      payload: { workspaceId: world.a.workspace.id, name: "planted" },
    });
    expectForbidden(res);
    expect(await prisma.project.count({ where: { workspaceId: world.a.workspace.id } })).toBe(before);
  });

  it("import — a workspace id that is not a string is a 400, not a query", async () => {
    const tpl = await mkGlobal(true);
    const res = await fire(world.a.owner, {
      method: "POST",
      url: `/templates/gallery/${tpl.id}/import`,
      payload: { workspaceId: { not: "" } },
    });
    expect(res.statusCode).toBe(400);
  });

  it("control: a published global template is readable by a member, and the owner imports it", async () => {
    const tpl = await mkGlobal(true);
    const detail = await fire(world.a.member, { method: "GET", url: `/templates/gallery/${tpl.id}` });
    expect(detail.statusCode, detail.body.slice(0, 200)).toBe(200);
    const res = await fire(world.a.owner, {
      method: "POST",
      url: `/templates/gallery/${tpl.id}/import`,
      payload: { workspaceId: world.a.workspace.id, name: "from gallery" },
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(201);
  });
});

// ─── A workflow bound to a project ───────────────────────────────────────────

describe("a workflow's project must be a project of its own workspace", () => {
  const mkProject = (workspaceId: string) =>
    prisma.project.create({ data: { workspaceId, name: "p", slug: `p-${sfx()}` } });

  it("create — another workspace's project is refused; no workflow is stored", async () => {
    const foreign = await mkProject(world.a.workspace.id);
    const res = await fire(world.b.owner, {
      method: "POST",
      url: `/workspaces/${world.b.workspace.id}/workflows`,
      payload: { name: "bound", projectId: foreign.id },
    });
    expect(res.statusCode).toBe(404);
    expect(await prisma.workflow.count({ where: { projectId: foreign.id } })).toBe(0);
  });

  it("definition save — another workspace's project is refused; the workflow is unchanged", async () => {
    const foreign = await mkProject(world.a.workspace.id);
    const wf = await prisma.workflow.create({
      data: { workspaceId: world.b.workspace.id, name: "wf", createdById: world.b.owner.id, ownerId: world.b.owner.id },
    });
    const res = await fire(world.b.owner, {
      method: "PUT",
      url: `/workflows/${wf.id}/definition`,
      payload: { version: 1, name: "wf", projectId: foreign.id, rules: [] },
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(400);
    expect((await prisma.workflow.findUniqueOrThrow({ where: { id: wf.id } })).projectId).toBeNull();
  });

  it("update — PATCH does not bind a project: a projectId in the body is ignored", async () => {
    const own = await mkProject(world.b.workspace.id);
    const wf = await prisma.workflow.create({
      data: { workspaceId: world.b.workspace.id, name: "wf", createdById: world.b.owner.id, ownerId: world.b.owner.id },
    });
    const res = await fire(world.b.owner, {
      method: "PATCH",
      url: `/workflows/${wf.id}`,
      payload: { projectId: own.id },
    });
    expect(res.statusCode, res.body.slice(0, 300)).toBe(200);
    expect((await prisma.workflow.findUniqueOrThrow({ where: { id: wf.id } })).projectId).toBeNull();
  });

  it("update — a relation or a workspace id in the body is ignored; the workflow stays where it is", async () => {
    const foreign = await mkProject(world.a.workspace.id);
    const wf = await prisma.workflow.create({
      data: { workspaceId: world.b.workspace.id, name: "wf", createdById: world.b.owner.id, ownerId: world.b.owner.id },
    });
    for (const payload of [
      { project: { connect: { id: foreign.id } } },
      { workspaceId: world.a.workspace.id },
      { workspace: { connect: { id: world.a.workspace.id } } },
      { createdById: world.a.owner.id },
    ]) {
      const res = await fire(world.b.owner, { method: "PATCH", url: `/workflows/${wf.id}`, payload });
      expect(res.statusCode, JSON.stringify(payload)).toBeLessThan(500);
    }
    const after = await prisma.workflow.findUniqueOrThrow({ where: { id: wf.id } });
    expect(after.workspaceId).toBe(world.b.workspace.id);
    expect(after.projectId).toBeNull();
    expect(after.createdById).toBe(world.b.owner.id);
  });

  it("a project id that is not a string is refused on create, and the workflow is not stored", async () => {
    const created = await fire(world.b.owner, {
      method: "POST",
      url: `/workspaces/${world.b.workspace.id}/workflows`,
      payload: { name: "odd", projectId: { not: "" } },
    });
    expect(created.statusCode).toBe(400);
    expect(await prisma.workflow.count({ where: { workspaceId: world.b.workspace.id, name: "odd" } })).toBe(0);
  });

  it("control: a project of the workflow's own workspace is accepted on create and on the definition save", async () => {
    const own = await mkProject(world.b.workspace.id);
    const created = await fire(world.b.owner, {
      method: "POST",
      url: `/workspaces/${world.b.workspace.id}/workflows`,
      payload: { name: "bound", projectId: own.id },
    });
    expect(created.statusCode, created.body.slice(0, 300)).toBe(201);
    const wf = await prisma.workflow.create({
      data: { workspaceId: world.b.workspace.id, name: "wf2", createdById: world.b.owner.id, ownerId: world.b.owner.id },
    });
    const saved = await fire(world.b.owner, {
      method: "PUT",
      url: `/workflows/${wf.id}/definition`,
      payload: { version: 1, name: "wf2", projectId: own.id, rules: [] },
    });
    expect(saved.statusCode, saved.body.slice(0, 300)).toBe(200);
  });
});

// ─── Webhook subscriptions (assistant-token routes) ──────────────────────────

describe("webhook subscriptions", () => {
  async function connect(workspaceId: string, userId: string): Promise<string> {
    const s = sfx();
    const client = await prisma.oAuthClient.create({
      data: { name: "n8n", vendor: "n8n", clientId: `client_${s}`, redirectUris: ["https://example.com/cb"] },
    });
    const token = `ax_r7_${s}_${Date.now()}`;
    await prisma.assistantConnection.create({
      data: {
        userId,
        workspaceId,
        oauthClientId: client.id,
        // Subscribing and unsubscribing need write access (spec 078 T224).
        scopes: ["tasks.read", "tasks.write"],
        accessTokenHash: hashToken(token),
        refreshTokenHash: hashToken(`rx_${token}`),
        accessTokenExpiresAt: new Date(Date.now() + 3600_000),
        revokedAt: null,
      },
    });
    return token;
  }

  const del = (token: string, endpointId: string) => {
    setActingUser(null);
    return app.inject({
      method: "DELETE",
      url: `/webhook-subscriptions/${endpointId}`,
      headers: { authorization: `Bearer ${token}` },
    });
  };

  it("DELETE — an endpoint that is not a subscription is not found and stays", async () => {
    const token = await connect(world.a.workspace.id, world.a.owner.id);
    const inbound = await mkEndpoint(world.a.workspace.id, { isInbound: true, url: null });
    const res = await del(token, inbound.id);
    expect(res.statusCode).toBe(404);
    expect(await prisma.webhookEndpoint.count({ where: { id: inbound.id } })).toBe(1);
  });

  it("DELETE — another workspace's subscription answers the same 404 as a missing one and stays", async () => {
    const token = await connect(world.b.workspace.id, world.b.owner.id);
    const theirs = await mkEndpoint(world.a.workspace.id, { subscriptionEventType: "task.created" });
    const foreign = await del(token, theirs.id);
    const missing = await del(token, "does_not_exist");
    expect(foreign.statusCode).toBe(404);
    expect(foreign.body).toBe(missing.body);
    expect(await prisma.webhookEndpoint.count({ where: { id: theirs.id } })).toBe(1);
  });

  it("control: a connection deletes its own workspace's subscription", async () => {
    const token = await connect(world.a.workspace.id, world.a.owner.id);
    const own = await mkEndpoint(world.a.workspace.id, { subscriptionEventType: "task.created" });
    const res = await del(token, own.id);
    expect(res.statusCode).toBe(204);
    expect(await prisma.webhookEndpoint.count({ where: { id: own.id } })).toBe(0);
  });
});
