import { describe, it, expect } from "vitest";
import Fastify from "fastify";
import type { FastifyRequest, FastifyInstance } from "fastify";
import type { Prisma, PrismaClient } from "@prisma/client";
import type { User } from "@axon/db";
import { prisma } from "../../__tests__/setup.js";
import {
  workspaceGuard,
  isActiveWorkspaceMember,
  resolveBaseTable,
  resolveBaseTableAnyState,
  resolveBaseField,
  resolveBaseFieldAnyState,
  resolveBaseTableRule,
  resolveBaseView,
  resolveProjectView,
  resolveForm,
  resolveFormSubmission,
  resolvePageAutomation,
  resolveFormAutomation,
  resolveTemplate,
  resolvePageTemplate,
  resolveFormProcessTemplate,
  resolveProcessTemplate,
  resolveTemplateInstance,
  resolveFormProcessInstance,
  resolveWiki,
  resolveGuestPortal,
  resolvePage,
  resolvePageSchedule,
  resolveIntegrationMapping,
  resolveReport,
  resolvePublicDomain,
  resolvePublishedPage,
  type WorkspaceGuardOptions,
  type WorkspaceResolver,
} from "../workspace-guard.js";

/**
 * Unit tests for lib/workspace-guard.ts (spec 078 access control §2/§2a):
 * active-membership semantics, the guard's numbered behaviour (401 / uniform
 * 404 / belongs / 403 rights), body ids never authorising, demo-user
 * sandboxing, the two-query budget, and one positive + one missing case for
 * every exported resolver.
 */

const sfx = () => Math.random().toString(36).slice(2, 9);

const json = (v: unknown) => v as Prisma.InputJsonValue;

// ─── seeding helpers ─────────────────────────────────────────────────────────

const usersById = new Map<string, User>();
let actingUserId: string | null = null;

async function seedUser(label: string, opts: { isDemoUser?: boolean; deletedAt?: Date } = {}): Promise<User> {
  const s = sfx();
  const user = await prisma.user.create({
    data: {
      clerkId: `c_${s}`,
      email: `${label}${s}@local`,
      name: label,
      isDemoUser: opts.isDemoUser ?? false,
      deletedAt: opts.deletedAt ?? null,
      updatedAt: new Date(),
    },
  });
  usersById.set(user.id, user);
  return user;
}

async function seedWorkspace(
  label: string,
  opts: { deletedAt?: Date; isDemoSandbox?: boolean } = {},
): Promise<{ workspaceId: string }> {
  const s = sfx();
  const company = await prisma.company.create({ data: { name: `Co ${label} ${s}`, slug: `co-${s}` } });
  const ws = await prisma.workspace.create({
    data: {
      name: `WS ${label}`,
      slug: `ws-${s}`,
      companyId: company.id,
      isDemoSandbox: opts.isDemoSandbox ?? false,
      deletedAt: opts.deletedAt ?? null,
      updatedAt: new Date(),
    },
  });
  return { workspaceId: ws.id };
}

async function addMember(
  workspaceId: string,
  userId: string,
  role: "OWNER" | "ADMIN" | "MEMBER" | "GUEST" = "MEMBER",
  isActive = true,
  roleId?: string,
): Promise<void> {
  await prisma.workspaceMember.create({ data: { workspaceId, userId, role, isActive, roleId } });
}

async function seedRoot(label: string): Promise<{ userId: string; workspaceId: string }> {
  const user = await seedUser(label);
  const { workspaceId } = await seedWorkspace(label);
  await addMember(workspaceId, user.id, "OWNER");
  return { userId: user.id, workspaceId };
}

async function seedTable(workspaceId: string, userId: string): Promise<string> {
  const table = await prisma.baseTable.create({
    data: { workspaceId, name: "Table", createdById: userId, updatedAt: new Date() },
  });
  return table.id;
}

async function seedProject(workspaceId: string): Promise<string> {
  const project = await prisma.project.create({
    data: { workspaceId, name: "Project", slug: `pr-${sfx()}`, updatedAt: new Date() },
  });
  return project.id;
}

async function seedPage(workspaceId: string, userId: string): Promise<string> {
  const page = await prisma.page.create({ data: { workspaceId, ownerId: userId, title: "Page" } });
  return page.id;
}

async function seedForm(workspaceId: string, userId: string): Promise<{ formId: string; tableId: string }> {
  const tableId = await seedTable(workspaceId, userId);
  const form = await prisma.form.create({
    data: {
      workspaceId,
      slug: `form-${sfx()}`,
      name: "Form",
      tableId,
      fields: json([]),
      fieldMappings: json({}),
      createdById: userId,
    },
  });
  return { formId: form.id, tableId };
}

async function seedPageTemplate(workspaceId: string | null, userId: string): Promise<string> {
  const tpl = await prisma.pageTemplate.create({
    data: { workspaceId, name: "Page template", authorId: userId },
  });
  return tpl.id;
}

async function seedFormProcessTemplate(workspaceId: string, userId: string): Promise<string> {
  const tableId = await seedTable(workspaceId, userId);
  const { formId } = await seedForm(workspaceId, userId);
  const tpl = await prisma.formProcessTemplate.create({
    data: {
      workspaceId,
      name: "Process",
      triggerFormId: formId,
      triggerFormRef: "n1",
      masterTableId: tableId,
      nodes: json([]),
      edges: json([]),
      createdById: userId,
    },
  });
  return tpl.id;
}

// ─── app builder ─────────────────────────────────────────────────────────────

type GuardOptions = WorkspaceGuardOptions;

async function buildApp(
  options: GuardOptions,
  prismaClient: FastifyInstance["prisma"] = prisma,
): Promise<FastifyInstance> {
  const app = Fastify();
  app.decorate("prisma", prismaClient);
  app.decorateRequest("user", null);
  // Auth stub: serves the seeded user object directly — no DB query, so the
  // query-budget test measures ONLY the guard.
  app.addHook("onRequest", async (request: FastifyRequest) => {
    request.user = (actingUserId ? usersById.get(actingUserId) : undefined) ?? null;
  });
  app.addHook("preHandler", workspaceGuard(options));

  app.get("/tables/:tableId", async (request) => ({
    ok: true,
    guardedWorkspaceId: request.guardedWorkspaceId ?? null,
  }));
  app.patch("/tables/:tableId", async () => ({ ok: true }));
  app.get("/tables/:tableId/fields/:fieldId", async () => ({ ok: true }));
  app.post("/tables/:tableId/notes", async () => ({ ok: true }));
  app.get("/tables/:tableId/open", async () => ({ ok: true }));
  app.get("/workspaces/:workspaceId/widgets", async (request) => ({
    ok: true,
    guardedWorkspaceId: request.guardedWorkspaceId ?? null,
  }));
  app.get("/workspaces/:workspaceId/tables/:tableId", async (request) => ({
    ok: true,
    guardedWorkspaceId: request.guardedWorkspaceId ?? null,
  }));
  app.get("/orphan", async () => ({ ok: true }));

  await app.ready();
  return app;
}

const TABLE_RESOLVERS: GuardOptions["resolvers"] = { tableId: resolveBaseTable };

// ─── isActiveWorkspaceMember ─────────────────────────────────────────────────

describe("isActiveWorkspaceMember", () => {
  it("true for an active member of a live workspace", async () => {
    const { userId, workspaceId } = await seedRoot("act");
    expect(await isActiveWorkspaceMember(prisma, workspaceId, userId)).toBe(true);
  });

  it("false when the member row is inactive", async () => {
    const { userId, workspaceId } = await seedRoot("deact");
    await prisma.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId, userId } },
      data: { isActive: false },
    });
    expect(await isActiveWorkspaceMember(prisma, workspaceId, userId)).toBe(false);
  });

  it("false when the workspace is soft-deleted", async () => {
    const user = await seedUser("wsdel");
    const { workspaceId } = await seedWorkspace("wsdel", { deletedAt: new Date() });
    await addMember(workspaceId, user.id, "OWNER");
    expect(await isActiveWorkspaceMember(prisma, workspaceId, user.id)).toBe(false);
  });

  it("false when the user is soft-deleted", async () => {
    const user = await seedUser("udel", { deletedAt: new Date() });
    const { workspaceId } = await seedWorkspace("udel");
    await addMember(workspaceId, user.id, "OWNER");
    expect(await isActiveWorkspaceMember(prisma, workspaceId, user.id)).toBe(false);
  });

  it("false when there is no membership row", async () => {
    const stranger = await seedUser("stranger");
    const { workspaceId } = await seedWorkspace("nomember");
    expect(await isActiveWorkspaceMember(prisma, workspaceId, stranger.id)).toBe(false);
  });
});

// ─── workspaceGuard behaviour ────────────────────────────────────────────────

describe("workspaceGuard", () => {
  it("401 without request.user", async () => {
    const app = await buildApp({ resolvers: TABLE_RESOLVERS });
    actingUserId = null;
    const res = await app.inject({ method: "GET", url: "/tables/nope" });
    expect(res.statusCode).toBe(401);
    expect(res.json()).toEqual({ success: false, error: { code: "UNAUTHORIZED", message: "Not authenticated" } });
  });

  it("404 when the id is missing", async () => {
    const app = await buildApp({ resolvers: TABLE_RESOLVERS });
    const { userId } = await seedRoot("ok");
    actingUserId = userId;
    const res = await app.inject({ method: "GET", url: "/tables/does-not-exist" });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ success: false, error: { code: "NOT_FOUND", message: "Not found" } });
  });

  it("404 when no URL param has a resolver", async () => {
    const app = await buildApp({ resolvers: TABLE_RESOLVERS });
    const { userId } = await seedRoot("ok2");
    actingUserId = userId;
    const res = await app.inject({ method: "GET", url: "/orphan" });
    expect(res.statusCode).toBe(404);
  });

  it("outsider gets the 404 body BYTE-IDENTICAL to the missing-id body", async () => {
    const app = await buildApp({ resolvers: TABLE_RESOLVERS });
    const outsider = await seedUser("outsider");
    const { userId: owner, workspaceId } = await seedRoot("victim");
    const tableId = await seedTable(workspaceId, owner);
    actingUserId = outsider.id;

    const missing = await app.inject({ method: "GET", url: "/tables/does-not-exist" });
    const refused = await app.inject({ method: "GET", url: `/tables/${tableId}` });
    expect(missing.statusCode).toBe(404);
    expect(refused.statusCode).toBe(404);
    expect(JSON.stringify(refused.json())).toBe(JSON.stringify(missing.json()));
  });

  it("404 for an inactive member, same body as missing", async () => {
    const app = await buildApp({ resolvers: TABLE_RESOLVERS });
    const { userId, workspaceId } = await seedRoot("inactive");
    const tableId = await seedTable(workspaceId, userId);
    await prisma.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId, userId } },
      data: { isActive: false },
    });
    actingUserId = userId;
    const res = await app.inject({ method: "GET", url: `/tables/${tableId}` });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ success: false, error: { code: "NOT_FOUND", message: "Not found" } });
  });

  it("404 for a member of a soft-deleted workspace", async () => {
    const user = await seedUser("gone");
    const { workspaceId } = await seedWorkspace("gone", { deletedAt: new Date() });
    await addMember(workspaceId, user.id, "OWNER");
    const tableId = await seedTable(workspaceId, user.id);
    const app = await buildApp({ resolvers: TABLE_RESOLVERS });
    actingUserId = user.id;
    const res = await app.inject({ method: "GET", url: `/tables/${tableId}` });
    expect(res.statusCode).toBe(404);
  });

  it("active member with no right required: handler runs and sees guardedWorkspaceId", async () => {
    const app = await buildApp({ resolvers: TABLE_RESOLVERS });
    const { userId, workspaceId } = await seedRoot("plain");
    const tableId = await seedTable(workspaceId, userId);
    actingUserId = userId;
    const res = await app.inject({ method: "GET", url: `/tables/${tableId}` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, guardedWorkspaceId: workspaceId });
  });

  it("a workspaceId-only URL resolves the workspace from the param itself", async () => {
    const app = await buildApp({ resolvers: {} });
    const { userId, workspaceId } = await seedRoot("wsonly");
    actingUserId = userId;
    const res = await app.inject({ method: "GET", url: `/workspaces/${workspaceId}/widgets` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, guardedWorkspaceId: workspaceId });
  });

  it("control: a workspaceId-only URL refuses an outsider with the uniform 404", async () => {
    const app = await buildApp({ resolvers: {} });
    const outsider = await seedUser("wso");
    const { workspaceId } = await seedWorkspace("wso-ws");
    actingUserId = outsider.id;
    const res = await app.inject({ method: "GET", url: `/workspaces/${workspaceId}/widgets` });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ success: false, error: { code: "NOT_FOUND", message: "Not found" } });
  });

  it("404 when a resolver param names a MISSING id even though the URL workspace is the caller's own", async () => {
    const app = await buildApp({ resolvers: TABLE_RESOLVERS });
    const { userId, workspaceId } = await seedRoot("hole1");
    actingUserId = userId;
    const res = await app.inject({ method: "GET", url: `/workspaces/${workspaceId}/tables/does-not-exist` });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ success: false, error: { code: "NOT_FOUND", message: "Not found" } });
  });

  it("404 when a resolver param names a SOFT-DELETED row of another workspace — no identity fallback", async () => {
    const app = await buildApp({ resolvers: TABLE_RESOLVERS });
    const { userId: victimId, workspaceId: victimWs } = await seedRoot("hole1v");
    const deletedTableId = await seedTable(victimWs, victimId);
    await prisma.baseTable.update({ where: { id: deletedTableId }, data: { deletedAt: new Date() } });
    const member = await seedUser("hole1m");
    const { workspaceId: memberWs } = await seedWorkspace("hole1m");
    await addMember(memberWs, member.id, "OWNER");
    actingUserId = member.id;
    const res = await app.inject({ method: "GET", url: `/workspaces/${memberWs}/tables/${deletedTableId}` });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ success: false, error: { code: "NOT_FOUND", message: "Not found" } });
  });

  it("404 when the URL :workspaceId disagrees with the workspace resolved from the resource id", async () => {
    const app = await buildApp({ resolvers: TABLE_RESOLVERS });
    const { userId: bUserId, workspaceId: wsB } = await seedRoot("hole2b");
    const tableInB = await seedTable(wsB, bUserId);
    const { workspaceId: wsA } = await seedWorkspace("hole2a");
    actingUserId = bUserId;
    const res = await app.inject({ method: "GET", url: `/workspaces/${wsA}/tables/${tableInB}` });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ success: false, error: { code: "NOT_FOUND", message: "Not found" } });
  });

  it("control: :workspaceId equal to the resolved workspace → 200 with guardedWorkspaceId", async () => {
    const app = await buildApp({ resolvers: TABLE_RESOLVERS });
    const { userId, workspaceId } = await seedRoot("ctlagree");
    const tableId = await seedTable(workspaceId, userId);
    actingUserId = userId;
    const res = await app.inject({ method: "GET", url: `/workspaces/${workspaceId}/tables/${tableId}` });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, guardedWorkspaceId: workspaceId });
  });

  it("belongs returning false → 404; true → 200", async () => {
    const belongs: GuardOptions = {
      resolvers: { tableId: resolveBaseTable, fieldId: resolveBaseField },
      belongs: async (p, _scope, params) => {
        const fieldId = params["fieldId"];
        if (!fieldId) return true;
        const field = await p.baseField.findUnique({
          where: { id: fieldId },
          select: { tableId: true, deletedAt: true },
        });
        return field !== null && field.deletedAt === null && field.tableId === params["tableId"];
      },
    };
    const app = await buildApp(belongs);
    const { userId, workspaceId } = await seedRoot("belongs");
    const tableId = await seedTable(workspaceId, userId);
    const otherTableId = await seedTable(workspaceId, userId);
    const goodField = await prisma.baseField.create({
      data: { tableId, name: "Good", type: "text", config: json({}), position: 0 },
    });
    const foreignField = await prisma.baseField.create({
      data: { tableId: otherTableId, name: "Foreign", type: "text", config: json({}), position: 0 },
    });
    actingUserId = userId;

    const ok = await app.inject({ method: "GET", url: `/tables/${tableId}/fields/${goodField.id}` });
    expect(ok.statusCode).toBe(200);

    const bad = await app.inject({ method: "GET", url: `/tables/${tableId}/fields/${foreignField.id}` });
    expect(bad.statusCode).toBe(404);
    expect(bad.json()).toEqual({ success: false, error: { code: "NOT_FOUND", message: "Not found" } });
  });

  it("capability right held → 200; lacked → 403", async () => {
    const rights: GuardOptions = {
      resolvers: TABLE_RESOLVERS,
      rights: { "PATCH /tables/:tableId": { capability: "edit_forms", anyReach: "test" } },
    };
    const app = await buildApp(rights);
    const { userId, workspaceId } = await seedRoot("caps");
    const tableId = await seedTable(workspaceId, userId);

    const role = await prisma.workspaceRole.create({
      data: { workspaceId, name: "Form editor", isBuiltIn: false, capabilities: json({ edit_forms: "workspace" }) },
    });

    const withCap = await seedUser("withcap");
    await addMember(workspaceId, withCap.id, "MEMBER", true, role.id);
    const plainMember = await seedUser("plainmem");
    const without = await prisma.workspaceRole.create({
      data: { workspaceId, name: "No forms", isBuiltIn: false, capabilities: json({ edit_forms: "none" }) },
    });
    await addMember(workspaceId, plainMember.id, "MEMBER", true, without.id);

    actingUserId = withCap.id;
    const allowed = await app.inject({ method: "PATCH", url: `/tables/${tableId}` });
    expect(allowed.statusCode).toBe(200);

    actingUserId = plainMember.id;
    const denied = await app.inject({ method: "PATCH", url: `/tables/${tableId}` });
    expect(denied.statusCode).toBe(403);
    expect(denied.json()).toEqual({
      success: false,
      error: { code: "FORBIDDEN", message: "You do not have permission to do this" },
    });
  });

  it("administrator: MEMBER → 403, ADMIN → 200, ADMIN with another role → 403", async () => {
    const rights: GuardOptions = {
      resolvers: TABLE_RESOLVERS,
      rights: { "PATCH /tables/:tableId": { administrator: true } },
    };
    const app = await buildApp(rights);
    const { userId, workspaceId } = await seedRoot("roles");
    const tableId = await seedTable(workspaceId, userId);
    const member = await seedUser("memberrole");
    await addMember(workspaceId, member.id, "MEMBER");
    const admin = await seedUser("adminrole");
    await addMember(workspaceId, admin.id, "ADMIN");
    actingUserId = member.id;
    expect((await app.inject({ method: "PATCH", url: `/tables/${tableId}` })).statusCode).toBe(403);
    actingUserId = admin.id;
    expect((await app.inject({ method: "PATCH", url: `/tables/${tableId}` })).statusCode).toBe(200);
    const role = await prisma.workspaceRole.create({ data: { workspaceId, name: "Lead", isBuiltIn: false, capabilities: {} } });
    await prisma.workspaceMember.updateMany({ where: { workspaceId, userId: admin.id }, data: { roleId: role.id } });
    expect((await app.inject({ method: "PATCH", url: `/tables/${tableId}` })).statusCode).toBe(403);
  });

  it("guest is refused with minRole MEMBER", async () => {
    const rights: GuardOptions = {
      resolvers: TABLE_RESOLVERS,
      rights: { "PATCH /tables/:tableId": { minRole: "MEMBER" } },
    };
    const app = await buildApp(rights);
    const { userId, workspaceId } = await seedRoot("guestws");
    const tableId = await seedTable(workspaceId, userId);
    const guest = await seedUser("guestrole");
    await addMember(workspaceId, guest.id, "GUEST");
    actingUserId = guest.id;
    const res = await app.inject({ method: "PATCH", url: `/tables/${tableId}` });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({
      success: false,
      error: { code: "FORBIDDEN", message: "You do not have permission to do this" },
    });
  });

  it("a route in `except` is not guarded — not even the 401", async () => {
    const app = await buildApp({ resolvers: TABLE_RESOLVERS, except: ["GET /tables/:tableId/open"] });
    actingUserId = null;
    const res = await app.inject({ method: "GET", url: "/tables/anything/open" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true });
  });

  it("a workspace id in the BODY is never used to authorise", async () => {
    const app = await buildApp({ resolvers: TABLE_RESOLVERS });
    const { userId: victimId, workspaceId: victimWs } = await seedRoot("victim2");
    const victimTableId = await seedTable(victimWs, victimId);
    const attacker = await seedUser("attacker");
    const { workspaceId: attackerWs } = await seedWorkspace("attacker");
    await addMember(attackerWs, attacker.id, "OWNER");
    const attackerTableId = await seedTable(attackerWs, attacker.id);
    actingUserId = attacker.id;

    // Targeting the victim's table while claiming another workspace's id in the
    // body changes nothing: still refused with the uniform 404.
    const refused = await app.inject({
      method: "POST",
      url: `/tables/${victimTableId}/notes`,
      payload: { workspaceId: attackerWs },
    });
    expect(refused.statusCode).toBe(404);

    // And targeting their own table with a foreign workspace id in the body
    // still succeeds — the body id grants nothing and takes nothing away.
    const allowed = await app.inject({
      method: "POST",
      url: `/tables/${attackerTableId}/notes`,
      payload: { workspaceId: victimWs },
    });
    expect(allowed.statusCode).toBe(200);
  });

  it("demo user: member of their own sandbox only — refused elsewhere", async () => {
    const app = await buildApp({ resolvers: TABLE_RESOLVERS });
    const demo = await seedUser("demo", { isDemoUser: true });
    const { workspaceId: sandboxWs } = await seedWorkspace("sandbox", { isDemoSandbox: true });
    await addMember(sandboxWs, demo.id, "OWNER");
    const sandboxTableId = await seedTable(sandboxWs, demo.id);
    const { userId: victimId, workspaceId: victimWs } = await seedRoot("victim3");
    const victimTableId = await seedTable(victimWs, victimId);
    actingUserId = demo.id;

    const own = await app.inject({ method: "GET", url: `/tables/${sandboxTableId}` });
    expect(own.statusCode).toBe(200);
    expect(own.json()).toEqual({ ok: true, guardedWorkspaceId: sandboxWs });

    const elsewhere = await app.inject({ method: "GET", url: `/tables/${victimTableId}` });
    expect(elsewhere.statusCode).toBe(404);
  });

  it("runs at most TWO queries when no belongs and no capability right is involved", async () => {
    let queries = 0;
    const counting = prisma.$extends({
      query: {
        $allModels: {
          async $allOperations({ args, query }) {
            queries += 1;
            return query(args);
          },
        },
      },
    });
    const app = await buildApp({ resolvers: TABLE_RESOLVERS }, counting as PrismaClient);
    const { userId, workspaceId } = await seedRoot("budget");
    const tableId = await seedTable(workspaceId, userId);
    actingUserId = userId;

    const res = await app.inject({ method: "GET", url: `/tables/${tableId}` });
    expect(res.statusCode).toBe(200);
    expect(queries).toBe(2);
  });
});

// ─── resolvers ───────────────────────────────────────────────────────────────

type ResolverCase = {
  name: string;
  resolver: WorkspaceResolver;
  seed: () => Promise<{ id: string; workspaceId: string; parentId?: string }>;
};

const RESOLVER_CASES: ResolverCase[] = [
  {
    name: "resolveBaseTable",
    resolver: resolveBaseTable,
    seed: async () => {
      const { userId, workspaceId } = await seedRoot("rt");
      return { id: await seedTable(workspaceId, userId), workspaceId };
    },
  },
  {
    name: "resolveBaseField",
    resolver: resolveBaseField,
    seed: async () => {
      const { userId, workspaceId } = await seedRoot("rf");
      const tableId = await seedTable(workspaceId, userId);
      const field = await prisma.baseField.create({
        data: { tableId, name: "F", type: "text", config: json({}), position: 0 },
      });
      return { id: field.id, workspaceId, parentId: tableId };
    },
  },
  {
    name: "resolveBaseTableRule",
    resolver: resolveBaseTableRule,
    seed: async () => {
      const { userId, workspaceId } = await seedRoot("rr");
      const tableId = await seedTable(workspaceId, userId);
      const rule = await prisma.baseTableRule.create({
        data: {
          tableId,
          workspaceId,
          name: "Rule",
          trigger: "created",
          conditions: json([]),
          actions: json([]),
          createdById: userId,
        },
      });
      return { id: rule.id, workspaceId, parentId: tableId };
    },
  },
  {
    name: "resolveBaseView",
    resolver: resolveBaseView,
    seed: async () => {
      const { userId, workspaceId } = await seedRoot("rv");
      const tableId = await seedTable(workspaceId, userId);
      const view = await prisma.baseView.create({
        data: {
          workspaceId,
          sourceKind: "base_table",
          sourceId: tableId,
          name: "Grid",
          type: "grid",
          config: json({}),
          createdById: userId,
        },
      });
      return { id: view.id, workspaceId };
    },
  },
  {
    name: "resolveProjectView",
    resolver: resolveProjectView,
    seed: async () => {
      const { userId, workspaceId } = await seedRoot("rpv");
      const projectId = await seedProject(workspaceId);
      const view = await prisma.projectView.create({
        data: { projectId, name: "Board", type: "BOARD", config: json({}) },
      });
      return { id: view.id, workspaceId, parentId: projectId };
    },
  },
  {
    name: "resolveForm",
    resolver: resolveForm,
    seed: async () => {
      const { userId, workspaceId } = await seedRoot("rform");
      const { formId } = await seedForm(workspaceId, userId);
      return { id: formId, workspaceId };
    },
  },
  {
    name: "resolveFormSubmission",
    resolver: resolveFormSubmission,
    seed: async () => {
      const { userId, workspaceId } = await seedRoot("rsub");
      const { formId } = await seedForm(workspaceId, userId);
      const sub = await prisma.formSubmission.create({
        data: { formId, values: json({}), targetType: "record", targetId: "r1" },
      });
      return { id: sub.id, workspaceId, parentId: formId };
    },
  },
  {
    name: "resolvePageAutomation",
    resolver: resolvePageAutomation,
    seed: async () => {
      const { userId, workspaceId } = await seedRoot("rpa");
      const pageId = await seedPage(workspaceId, userId);
      const auto = await prisma.pageAutomation.create({
        data: { pageId, name: "Auto", triggerType: "created", actions: json([]), createdById: userId },
      });
      return { id: auto.id, workspaceId, parentId: pageId };
    },
  },
  {
    name: "resolveFormAutomation",
    resolver: resolveFormAutomation,
    seed: async () => {
      const { userId, workspaceId } = await seedRoot("rfa");
      const { formId } = await seedForm(workspaceId, userId);
      const auto = await prisma.formAutomation.create({
        data: { formId, name: "Auto", triggerType: "submission_created", createdById: userId },
      });
      return { id: auto.id, workspaceId, parentId: formId };
    },
  },
  {
    name: "resolveTemplate",
    resolver: resolveTemplate,
    seed: async () => {
      const { userId, workspaceId } = await seedRoot("rtpl");
      const tpl = await prisma.template.create({
        data: { workspaceId, name: "Template", structure: json({ sections: [] }) },
      });
      return { id: tpl.id, workspaceId };
    },
  },
  {
    name: "resolvePageTemplate",
    resolver: resolvePageTemplate,
    seed: async () => {
      const { userId, workspaceId } = await seedRoot("rpt");
      const tplId = await seedPageTemplate(workspaceId, userId);
      return { id: tplId, workspaceId };
    },
  },
  {
    name: "resolveFormProcessTemplate",
    resolver: resolveFormProcessTemplate,
    seed: async () => {
      const { userId, workspaceId } = await seedRoot("rfpt");
      const tplId = await seedFormProcessTemplate(workspaceId, userId);
      return { id: tplId, workspaceId };
    },
  },
  {
    name: "resolveProcessTemplate",
    resolver: resolveProcessTemplate,
    seed: async () => {
      const { userId, workspaceId } = await seedRoot("rproc");
      const projectId = await seedProject(workspaceId);
      const team = await prisma.team.create({ data: { workspaceId, name: "Team" } });
      const tpl = await prisma.processTemplate.create({
        data: { workspaceId, projectId, ownerTeamId: team.id, responsibleUserId: userId },
      });
      return { id: tpl.id, workspaceId };
    },
  },
  {
    name: "resolveTemplateInstance",
    resolver: resolveTemplateInstance,
    seed: async () => {
      const { userId, workspaceId } = await seedRoot("rti");
      const tplId = await seedPageTemplate(workspaceId, userId);
      const version = await prisma.pageTemplateVersion.create({
        data: {
          templateId: tplId,
          version: 1,
          blocks: json([]),
          variables: json({}),
          actions: json([]),
          conditions: json([]),
        },
      });
      const pageId = await seedPage(workspaceId, userId);
      const inst = await prisma.templateInstance.create({
        data: { pageId, templateId: tplId, versionId: version.id, variableValues: json({}) },
      });
      return { id: inst.id, workspaceId, parentId: tplId };
    },
  },
  {
    name: "resolveFormProcessInstance",
    resolver: resolveFormProcessInstance,
    seed: async () => {
      const { userId, workspaceId } = await seedRoot("rfpi");
      const tplId = await seedFormProcessTemplate(workspaceId, userId);
      const tableId = await seedTable(workspaceId, userId);
      const record = await prisma.baseRecord.create({
        data: { tableId, createdById: userId, values: json({}) },
      });
      const inst = await prisma.formProcessInstance.create({
        data: {
          templateId: tplId,
          workspaceId,
          masterRecordId: record.id,
          triggeredById: userId,
        },
      });
      return { id: inst.id, workspaceId, parentId: tplId };
    },
  },
  {
    name: "resolveWiki",
    resolver: resolveWiki,
    seed: async () => {
      const { userId, workspaceId } = await seedRoot("rwiki");
      const homePageId = await seedPage(workspaceId, userId);
      const wiki = await prisma.wiki.create({
        data: { workspaceId, name: "Wiki", homePageId, createdById: userId },
      });
      return { id: wiki.id, workspaceId };
    },
  },
  {
    name: "resolveGuestPortal",
    resolver: resolveGuestPortal,
    seed: async () => {
      const { userId, workspaceId } = await seedRoot("rportal");
      const rootPageId = await seedPage(workspaceId, userId);
      const portal = await prisma.guestPortal.create({
        data: { workspaceId, name: "Portal", rootPageId, createdById: userId },
      });
      return { id: portal.id, workspaceId };
    },
  },
  {
    name: "resolvePage",
    resolver: resolvePage,
    seed: async () => {
      const { userId, workspaceId } = await seedRoot("rpage");
      return { id: await seedPage(workspaceId, userId), workspaceId };
    },
  },
  {
    name: "resolvePageSchedule",
    resolver: resolvePageSchedule,
    seed: async () => {
      const { userId, workspaceId } = await seedRoot("rsched");
      const tplId = await seedPageTemplate(workspaceId, userId);
      const sched = await prisma.pageSchedule.create({
        data: {
          workspaceId,
          templateId: tplId,
          name: "Weekly",
          cronExpression: "0 9 * * 1",
          timezone: "UTC",
          variableExpressions: json({}),
          createdById: userId,
        },
      });
      return { id: sched.id, workspaceId, parentId: tplId };
    },
  },
  {
    name: "resolveIntegrationMapping",
    resolver: resolveIntegrationMapping,
    seed: async () => {
      const { userId, workspaceId } = await seedRoot("rmap");
      const { id: integrationId } = await prisma.integration.create({
        data: {
          workspaceId,
          provider: "GITHUB",
          name: "Sync",
          config: json({}),
          credentials: json({}),
          createdById: userId,
        },
      });
      const mapping = await prisma.integrationMapping.create({
        data: {
          integrationId,
          direction: "INBOUND",
          sourceEntity: "issue",
          targetEntity: "task",
          fieldMap: json({}),
        },
      });
      return { id: mapping.id, workspaceId, parentId: integrationId };
    },
  },
  {
    name: "resolveReport",
    resolver: resolveReport,
    seed: async () => {
      const { userId, workspaceId } = await seedRoot("rreport");
      const report = await prisma.report.create({
        data: { workspaceId, name: "Report", createdById: userId },
      });
      return { id: report.id, workspaceId };
    },
  },
  {
    name: "resolvePublicDomain",
    resolver: resolvePublicDomain,
    seed: async () => {
      const { workspaceId } = await seedRoot("rdomain");
      const domain = await prisma.publicDomain.create({
        data: { workspaceId, domain: `${sfx()}.example.com`, verificationToken: "tok" },
      });
      return { id: domain.id, workspaceId };
    },
  },
  {
    name: "resolvePublishedPage",
    resolver: resolvePublishedPage,
    seed: async () => {
      const { userId, workspaceId } = await seedRoot("rpublish");
      const pageId = await seedPage(workspaceId, userId);
      const pub = await prisma.publishedPage.create({
        data: { pageId, workspaceId, slug: `pub-${sfx()}`, publishedById: userId },
      });
      return { id: pub.id, workspaceId, parentId: pageId };
    },
  },
];

describe("AnyState resolvers (restore routes)", () => {
  it("resolveBaseTableAnyState: a soft-deleted row resolves; a missing row returns null", async () => {
    const { userId, workspaceId } = await seedRoot("any1");
    const tableId = await seedTable(workspaceId, userId);
    await prisma.baseTable.update({ where: { id: tableId }, data: { deletedAt: new Date() } });
    expect(await resolveBaseTableAnyState(prisma, tableId)).toEqual({ workspaceId });
    expect(await resolveBaseTableAnyState(prisma, "nonexistent-id")).toBeNull();
  });

  it("resolveBaseFieldAnyState: a soft-deleted field resolves with parentId; missing returns null", async () => {
    const { userId, workspaceId } = await seedRoot("any2");
    const tableId = await seedTable(workspaceId, userId);
    const field = await prisma.baseField.create({
      data: { tableId, name: "F", type: "text", config: json({}), position: 0 },
    });
    await prisma.baseField.update({ where: { id: field.id }, data: { deletedAt: new Date() } });
    expect(await resolveBaseFieldAnyState(prisma, field.id)).toEqual({ workspaceId, parentId: tableId });
    expect(await resolveBaseFieldAnyState(prisma, "nonexistent-id")).toBeNull();
  });

  it("a guard built with the AnyState resolver lets a member reach a deleted row and refuses an outsider", async () => {
    const app = await buildApp({ resolvers: { tableId: resolveBaseTableAnyState } });
    const { userId, workspaceId } = await seedRoot("any3");
    const tableId = await seedTable(workspaceId, userId);
    await prisma.baseTable.update({ where: { id: tableId }, data: { deletedAt: new Date() } });
    actingUserId = userId;
    expect((await app.inject({ method: "GET", url: `/tables/${tableId}` })).statusCode).toBe(200);
    const outsider = await seedUser("any3o");
    actingUserId = outsider.id;
    const res = await app.inject({ method: "GET", url: `/tables/${tableId}` });
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ success: false, error: { code: "NOT_FOUND", message: "Not found" } });
  });
});

describe("resolvers", () => {
  for (const c of RESOLVER_CASES) {
    it(`${c.name}: resolves the owning workspace in one row lookup`, async () => {
      const seeded = await c.seed();
      const out = await c.resolver(prisma, seeded.id);
      expect(out).not.toBeNull();
      expect(out?.workspaceId).toBe(seeded.workspaceId);
      if (seeded.parentId !== undefined) expect(out?.parentId).toBe(seeded.parentId);
    });

    it(`${c.name}: missing id returns null`, async () => {
      expect(await c.resolver(prisma, "nonexistent-id")).toBeNull();
    });
  }

  it("resolveBaseTable: soft-deleted row returns null", async () => {
    const { userId, workspaceId } = await seedRoot("del");
    const tableId = await seedTable(workspaceId, userId);
    await prisma.baseTable.update({ where: { id: tableId }, data: { deletedAt: new Date() } });
    expect(await resolveBaseTable(prisma, tableId)).toBeNull();
  });

  it("resolveForm: soft-deleted row returns null", async () => {
    const { userId, workspaceId } = await seedRoot("delf");
    const { formId } = await seedForm(workspaceId, userId);
    await prisma.form.update({ where: { id: formId }, data: { deletedAt: new Date() } });
    expect(await resolveForm(prisma, formId)).toBeNull();
  });

  it("resolvePageTemplate: a global template with no workspace returns null", async () => {
    const user = await seedUser("library");
    const tplId = await seedPageTemplate(null, user.id);
    expect(await resolvePageTemplate(prisma, tplId)).toBeNull();
  });
});
