// Contract tests for /workspaces/:workspaceId/mcp-policy. Stub Prisma +
// stub auth, mirrors calendar.route.test.ts. Exercises the auth gate,
// the access_settings capability gate, the GET response shape, and the
// PATCH side-effects (mcpEnabled update + audit row write).
import { describe, expect, it, vi } from "vitest";
import Fastify from "fastify";
import workspaceMcpPolicyRoute from "../workspace-mcp-policy.route.js";

// The capability check treats only an ACTIVE member of a live workspace as a
// member (spec 078), so the stub row carries that state like a real row does.
type MemberStub = {
  isActive: boolean;
  workspace: { deletedAt: Date | null };
  user: { deletedAt: Date | null };
  workspaceRole: { id: string; name: string; capabilities: Record<string, unknown> } | null;
} | null;

const activeState = {
  isActive: true,
  workspace: { deletedAt: null },
  user: { deletedAt: null },
};

type RolesStub = Array<{
  id: string;
  name: string;
  isBuiltIn: boolean;
  capabilities: Record<string, unknown>;
}>;

function buildApp(stubs: {
  member: MemberStub;
  workspace?: { id: string; mcpEnabled: boolean } | null;
  roles?: RolesStub;
}) {
  const app = Fastify();

  app.decorateRequest("user", null);
  app.addHook("preHandler", async (request) => {
    const u = request.headers["x-test-user"];
    if (typeof u === "string" && u) {
      (request as unknown as { user: { id: string } }).user = { id: u };
    }
  });

  const workspaceUpdate = vi.fn(async (args: { data: { mcpEnabled: boolean } }) => ({
    id: stubs.workspace?.id ?? "ws1",
    mcpEnabled: args.data.mcpEnabled,
  }));
  const auditCreate = vi.fn(async (args: unknown) => args);
  // Use explicit "has key" so a caller can pass `workspace: null` to assert
  // the NOT_FOUND path. `??` collapses null and undefined together which
  // accidentally falls back to the default for both cases.
  const workspaceState = {
    current:
      "workspace" in stubs
        ? stubs.workspace
        : ({ id: "ws1", mcpEnabled: true } as { id: string; mcpEnabled: boolean } | null),
  };

  const prismaStub = {
    workspaceMember: {
      // requireCapability + permission-resolver both call this.
      findUnique: async () => stubs.member,
    },
    teamMember: {
      // permission-resolver merges team-role capabilities; empty is fine.
      findMany: async () => [],
    },
    workspace: {
      findUnique: async () =>
        workspaceState.current ? { ...workspaceState.current } : null,
      // The capability resolver reads the LIVE workspace row with findFirst
      // (deletedAt: null) since the 078 review round.
      findFirst: async () =>
        workspaceState.current ? { ...workspaceState.current } : null,
      update: async (args: { where: { id: string }; data: { mcpEnabled: boolean } }) => {
        const result = await workspaceUpdate(args);
        if (workspaceState.current) {
          workspaceState.current = { ...workspaceState.current, mcpEnabled: args.data.mcpEnabled };
        }
        return result;
      },
    },
    workspaceRole: {
      findMany: async () => stubs.roles ?? [],
    },
    permissionAuditLog: {
      create: auditCreate,
    },
  };
  app.decorate("prisma", prismaStub as never);

  app.register(workspaceMcpPolicyRoute);
  return { app, workspaceUpdate, auditCreate };
}

const adminMember: MemberStub = {
  ...activeState,
  workspaceRole: {
    id: "role-admin",
    name: "Admin",
    capabilities: { access_settings: true },
  },
};
const nonAdminMember: MemberStub = {
  ...activeState,
  workspaceRole: {
    id: "role-member",
    name: "Member",
    capabilities: { access_settings: false },
  },
};

describe("GET /workspaces/:workspaceId/mcp-policy", () => {
  // Catches: route forgetting to require auth at all.
  it("returns 401 when unauthenticated", async () => {
    const { app } = buildApp({ member: adminMember });
    await app.ready();
    const r = await app.inject({ method: "GET", url: "/workspaces/ws1/mcp-policy" });
    expect(r.statusCode).toBe(401);
  });

  // Catches: missing requireCapability preHandler.
  it("returns 403 when caller lacks access_settings", async () => {
    const { app } = buildApp({ member: nonAdminMember });
    await app.ready();
    const r = await app.inject({
      method: "GET",
      url: "/workspaces/ws1/mcp-policy",
      headers: { "x-test-user": "u1" },
    });
    expect(r.statusCode).toBe(403);
    expect(r.json().error.code).toBe("FORBIDDEN");
  });

  // Catches: service returning a fake-empty policy instead of NOT_FOUND.
  it("returns 404 when workspace missing", async () => {
    const { app } = buildApp({
      member: adminMember,
      workspace: null,
      roles: [],
    });
    await app.ready();
    const r = await app.inject({
      method: "GET",
      url: "/workspaces/ws1/mcp-policy",
      headers: { "x-test-user": "u1" },
    });
    expect(r.statusCode).toBe(404);
  });

  // Catches: response envelope drift; the admin UI keys off success+data+roles[].
  it("returns 200 with enabled + per-role view when admin", async () => {
    const { app } = buildApp({
      member: adminMember,
      workspace: { id: "ws1", mcpEnabled: true },
      roles: [
        { id: "role-owner", name: "Owner",  isBuiltIn: true,  capabilities: { use_mcp_tools: true  } },
        { id: "role-guest", name: "Guest",  isBuiltIn: true,  capabilities: { use_mcp_tools: false } },
        { id: "role-qa",    name: "QA",     isBuiltIn: false, capabilities: {} },
      ],
    });
    await app.ready();
    const r = await app.inject({
      method: "GET",
      url: "/workspaces/ws1/mcp-policy",
      headers: { "x-test-user": "u1" },
    });
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body.success).toBe(true);
    expect(body.data.enabled).toBe(true);
    expect(body.data.roles).toEqual([
      { id: "role-owner", name: "Owner", isBuiltIn: true,  useMcpTools: true  },
      { id: "role-guest", name: "Guest", isBuiltIn: true,  useMcpTools: false },
      { id: "role-qa",    name: "QA",    isBuiltIn: false, useMcpTools: false },
    ]);
  });
});

describe("PATCH /workspaces/:workspaceId/mcp-policy", () => {
  // Catches: route forgetting to require auth at all.
  it("returns 401 when unauthenticated", async () => {
    const { app } = buildApp({ member: adminMember });
    await app.ready();
    const r = await app.inject({
      method: "PATCH",
      url: "/workspaces/ws1/mcp-policy",
      payload: { enabled: false },
    });
    expect(r.statusCode).toBe(401);
  });

  // Catches: forgetting the capability preHandler on the mutating route
  // (the dangerous one — anyone could disable MCP for the workspace).
  it("returns 403 when caller lacks access_settings", async () => {
    const { app } = buildApp({ member: nonAdminMember });
    await app.ready();
    const r = await app.inject({
      method: "PATCH",
      url: "/workspaces/ws1/mcp-policy",
      payload: { enabled: false },
      headers: { "x-test-user": "u1" },
    });
    expect(r.statusCode).toBe(403);
  });

  // Catches: Zod parsing being skipped or accepting arbitrary payloads.
  it("returns 400 when body lacks 'enabled'", async () => {
    const { app } = buildApp({
      member: adminMember,
      workspace: { id: "ws1", mcpEnabled: true },
      roles: [],
    });
    await app.ready();
    const r = await app.inject({
      method: "PATCH",
      url: "/workspaces/ws1/mcp-policy",
      payload: {},
      headers: { "x-test-user": "u1" },
    });
    expect(r.statusCode).toBe(400);
  });

  // Catches: forgetting to write the audit row, or writing it under the
  // wrong roleAction (the workspace activity feed filters by this string).
  it("200 + persists mcpEnabled flip + writes audit row when admin", async () => {
    const { app, workspaceUpdate, auditCreate } = buildApp({
      member: adminMember,
      workspace: { id: "ws1", mcpEnabled: true },
      roles: [
        { id: "role-owner", name: "Owner", isBuiltIn: true, capabilities: { use_mcp_tools: true } },
      ],
    });
    await app.ready();
    const r = await app.inject({
      method: "PATCH",
      url: "/workspaces/ws1/mcp-policy",
      payload: { enabled: false },
      headers: { "x-test-user": "u1" },
    });
    expect(r.statusCode).toBe(200);
    expect(r.json().data.enabled).toBe(false);

    expect(workspaceUpdate).toHaveBeenCalledWith({
      where: { id: "ws1" },
      data: { mcpEnabled: false },
    });

    expect(auditCreate).toHaveBeenCalledTimes(1);
    const auditArgs = auditCreate.mock.calls[0]![0] as { data: Record<string, unknown> };
    expect(auditArgs.data.workspaceId).toBe("ws1");
    expect(auditArgs.data.actorId).toBe("u1");
    expect(auditArgs.data.action).toBe("UPDATE");
    expect(auditArgs.data.roleAction).toBe("workspace_mcp_policy_changed");
    expect(auditArgs.data.before).toEqual({ enabled: true });
    expect(auditArgs.data.after).toEqual({ enabled: false });
  });
});
