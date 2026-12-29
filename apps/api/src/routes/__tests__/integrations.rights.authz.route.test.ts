// "Manage Integrations" is the one right for everything that connects the workspace with the outside (spec 088, FR-030):
// no permission of spec 019 and no membership type stands in for it, and whoever holds it is not refused for their type.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import permissionPlugin from "../../plugins/permission.plugin.js";
import integrationsRoute from "../integrations.route.js";
import {
  buildAuthzApp,
  expectUnchanged,
  seedTwoWorkspaces,
  setActingUser,
  snapshotRows,
  teardownAuthzHarness,
  type TwoWorkspaceWorld,
  type UserRow,
} from "./authz-harness.js";

const google = vi.hoisted(() => ({ exchanged: [] as string[] }));
vi.mock("../../services/google-sheets/oauth.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../services/google-sheets/oauth.service.js")>()),
  exchangeCodeForTokens: vi.fn(async (code: string) => {
    google.exchanged.push(code);
    return { refreshToken: "r", accessToken: "a", expiryDate: Date.now() + 1000, email: "sheets@test.local" };
  }),
}));
const { default: googleOauthRoute } = await import("../integrations-google-oauth.route.js");
const { default: googleRoute } = await import("../integrations-google.route.js");

const integrationsWithPermissions: FastifyPluginAsync = async (fastify) => {
  await fastify.register(permissionPlugin);
  await fastify.register(integrationsRoute);
};

let app: FastifyInstance;
let world: TwoWorkspaceWorld;
let workspaceId: string;
let integrationId: string;
let mappingId: string;
let endpointId: string;

const environment = {
  GOOGLE_SHEETS_ENABLED: "true",
  JWT_SECRET: "test-jwt-secret",
  GOOGLE_CLIENT_ID: "test-client",
  GOOGLE_CLIENT_SECRET: "test-secret",
  ENCRYPTION_KEY: "c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8c3d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8",
};

beforeAll(async () => {
  for (const [name, value] of Object.entries(environment)) vi.stubEnv(name, value);
  app = await buildAuthzApp([integrationsWithPermissions, googleOauthRoute, googleRoute]);
});
afterAll(async () => {
  await app.close();
  vi.unstubAllEnvs();
  await teardownAuthzHarness();
});

beforeEach(async () => {
  google.exchanged = [];
  world = await seedTwoWorkspaces({ lacksCapability: "manage_integrations" });
  workspaceId = world.a.workspace.id;
  const createdById = world.a.owner.id;
  integrationId = (
    await prisma.integration.create({ data: { workspaceId, provider: "GENERIC_REST", name: "Shop", config: {}, credentials: {}, createdById } })
  ).id;
  mappingId = (
    await prisma.integrationMapping.create({
      data: { integrationId, direction: "INBOUND", sourceEntity: "orders", targetEntity: "task", fieldMap: {} },
    })
  ).id;
  endpointId = (
    await prisma.webhookEndpoint.create({ data: { workspaceId, createdById, name: "Hook", secret: "s", url: "https://example.com/a", events: [], isInbound: false } })
  ).id;
});

async function fire(user: UserRow, method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: Record<string, unknown>) {
  setActingUser(user);
  return app.inject({ method, url, ...(payload === undefined ? {} : { payload }) });
}

/** The person as somebody with this type and a role with these rights. */
async function become(user: UserRow, role: "ADMIN" | "MEMBER", capabilities: Record<string, boolean>) {
  const { id } = await prisma.workspaceRole.create({ data: { workspaceId, name: `Role ${Math.random()}`, capabilities } });
  await prisma.workspaceMember.updateMany({ where: { workspaceId, userId: user.id }, data: { role, roleId: id } });
}

const mapping = { direction: "INBOUND", sourceEntity: "x", targetEntity: "task", fieldMap: {} };
/** Every change, in an order in which the owner can do all of them one after the other. */
const changes = () =>
  [
    ["PATCH", `/integrations/${integrationId}`, { name: "New" }],
    ["POST", `/integrations/${integrationId}/test`],
    ["POST", `/integrations/${integrationId}/sync`],
    ["POST", `/integrations/${integrationId}/mappings`, mapping],
    ["PATCH", `/integrations/${integrationId}/mappings/${mappingId}`, { isActive: false }],
    ["DELETE", `/integrations/${integrationId}/mappings/${mappingId}`],
    ["PATCH", `/webhook-endpoints/${endpointId}`, { name: "New" }],
    ["DELETE", `/webhook-endpoints/${endpointId}`],
    ["DELETE", `/integrations/${integrationId}`],
  ] as const;

describe("changing an integration", () => {
  const rows = {
    integration: () => prisma.integration.findUnique({ where: { id: integrationId } }),
    mappings: () => prisma.integrationMapping.findMany({ where: { integrationId } }),
    endpoint: () => prisma.webhookEndpoint.findUnique({ where: { id: endpointId } }),
  };

  it("a member with a permission of spec 019 and an admin with a limited role are refused", async () => {
    const { member, limited, owner } = world.a;
    await prisma.permission.create({
      data: { workspaceId, subjectType: "USER", subjectId: member.id, resourceType: "INTEGRATION", level: "MANAGE", grantedBy: owner.id },
    });
    await become(limited, "ADMIN", { view_projects: true });
    const before = await snapshotRows(rows);
    for (const person of [member, limited]) {
      for (const [method, url, body] of changes()) {
        const answer = await fire(person, method, url, body);
        expect(answer.statusCode, `${method} ${url} ${answer.body}`).toBe(403);
        expect(answer.body).toContain("Manage Integrations");
      }
    }
    await expectUnchanged(before);
  });

  it("a member whose role has the right does all of it", async () => {
    await become(world.a.member, "MEMBER", { manage_integrations: true });
    for (const [method, url, body] of changes()) {
      const answer = await fire(world.a.member, method, url, body);
      expect([403, 404], `${method} ${url} ${answer.body}`).not.toContain(answer.statusCode);
    }
  });

  it("the signing secret goes to people with the right only, whatever their type", async () => {
    const secretFor = async (person: UserRow) =>
      ((await fire(person, "GET", `/workspaces/${workspaceId}/webhook-endpoints`)).json() as { data: { secret: string | null }[] }).data[0]?.secret;
    await become(world.a.limited, "ADMIN", { view_projects: true });
    await become(world.a.member, "MEMBER", { manage_integrations: true });
    expect([await secretFor(world.a.limited), await secretFor(world.a.member)]).toEqual([null, "s"]);
  });
});

describe("connecting Google Sheets", () => {
  const start = (person: UserRow) => fire(person, "GET", `/integrations/google/oauth/start?workspaceId=${workspaceId}`);
  const connections = () => prisma.integration.count({ where: { workspaceId, provider: "GOOGLE_SHEETS" } });

  it("a member and a guest without the right cannot start; a stranger learns nothing", async () => {
    const { member, guest, owner } = world.a;
    expect([(await start(member)).statusCode, (await start(guest)).statusCode, (await start(world.b.owner)).statusCode]).toEqual([403, 403, 404]);
    expect((await start(owner)).statusCode).toBe(200);
  });

  it("the right is asked again when Google comes back: nothing is asked of Google and nothing is stored", async () => {
    const { member } = world.a;
    await become(member, "MEMBER", { manage_integrations: true });
    const { authorizeUrl } = ((await start(member)).json() as { data: { authorizeUrl: string } }).data;
    const callback = `/integrations/google/oauth/callback?code=c&state=${encodeURIComponent(new URL(authorizeUrl).searchParams.get("state") ?? "")}`;

    await become(member, "MEMBER", {});
    const refused = await fire(member, "GET", callback);
    expect(refused.headers.location).toMatch(/\/integrations\?googleError=FORBIDDEN$/);
    expect(google.exchanged).toEqual([]);
    expect(await connections()).toBe(0);

    await become(member, "MEMBER", { manage_integrations: true });
    expect((await fire(member, "GET", callback)).headers.location).toMatch(/status=ok$/);
    expect(await connections()).toBe(1);
  });

  it("somebody who lost the right cannot use their connection any more, but can end it", async () => {
    const { member } = world.a;
    const own = await prisma.integration.create({
      data: { workspaceId, provider: "GOOGLE_SHEETS", name: "Sheets", config: {}, credentials: {}, createdById: member.id },
    });
    const state = await fire(member, "GET", `/integrations/google/integration?workspaceId=${workspaceId}`);
    expect(state.body).not.toContain(own.id);
    for (const url of [`/integrations/google/spreadsheets?workspaceId=${workspaceId}`, `/integrations/google/tabs?workspaceId=${workspaceId}&spreadsheetId=s`]) {
      expect((await fire(member, "GET", url)).statusCode, url).toBe(403);
    }
    expect((await fire(member, "POST", "/integrations/google/oauth/disconnect", { workspaceId, integrationId: own.id })).statusCode).toBe(204);
  });
});
