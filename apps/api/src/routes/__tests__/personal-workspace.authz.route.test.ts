/**
 * Spec 081 T064: a personal workspace is closed to everybody else of the company, whatever their role.
 * Every list route of a workspace is asked, so a new one is covered without a line here.
 */
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PAGE_FORMAT, PAGE_FORMAT_HEADER } from "@axon/shared-types";
import { prisma } from "../../__tests__/setup.js";
import { resetEditionForTests } from "../../edition/registry.js";
import { ACCESS_MANIFEST } from "../../lib/access-manifest.js";
import adminAuthPlugin from "../../plugins/admin-auth.plugin.js";
import permissionPlugin from "../../plugins/permission.plugin.js";
import { getOrCreatePersonalCompany } from "../../services/company-defaults.service.js";
import { insertCompany } from "../../services/company-insert.service.js";
import { isWorkspaceAllowedForConnection } from "../../services/oauth-workspace-policy.js";
import { ensurePersonalWorkspace } from "../../services/personal-workspace.service.js";
import { createWorkspace, inviteWorkspaceMember, listUserWorkspaces } from "../../services/workspace.service.js";
import { registerRoutes } from "../register-routes.js";

const SECRET = "only-for-the-owner-7f3a";
const ROLES = ["owner of the company", "admin of the company", "administrator", "admin of another workspace"] as const;

let app: FastifyInstance;
let actingUserId = "";
let personalId = "";
let personId = "";
let projectId = "";
const others = new Map<string, string>();

const LISTS = Object.keys(ACCESS_MANIFEST)
  .map((key) => /^GET (\/workspaces\/:(?:workspaceId|id)(?:\/[^:]*)?)$/.exec(key)?.[1])
  .filter((path): path is string => path !== undefined);

beforeAll(async () => {
  process.env["BILLING_ENFORCEMENT"] = "report";
  app = Fastify();
  app.decorate("prisma", prisma);
  app.decorate("redis", { get: async () => null, set: async () => "OK", del: async () => 0 } as never);
  app.decorateRequest("user", null);
  app.decorateRequest("authKind", null);
  app.decorateRequest("authClaims", null);
  await app.register(adminAuthPlugin);
  await app.register(permissionPlugin);
  app.addHook("onRequest", async (request) => {
    request.user = await prisma.user.findUnique({ where: { id: actingUserId } });
    request.authKind = "clerk";
    request.headers[PAGE_FORMAT_HEADER] = PAGE_FORMAT;
  });
  await registerRoutes(app);
  await app.ready();
});

afterAll(() => app.close());

beforeEach(async () => {
  resetEditionForTests();
  const people: Array<{ id: string }> = [];
  for (const name of [...ROLES, "the person"]) {
    people.push(await prisma.user.create({ data: { clerkId: `local_${name}`, email: `${people.length}@example.test`, name } }));
  }
  const [owner, admin, administrator, workspaceAdmin, person] = people.map((p) => p.id) as [string, string, string, string, string];
  personId = person;
  ROLES.forEach((role, i) => others.set(role, people[i]!.id));

  await prisma.$transaction((tx) => insertCompany(tx, { name: "Acme", slug: "acme" }, owner));
  for (const id of [admin, administrator, workspaceAdmin, person]) await getOrCreatePersonalCompany(prisma, id);
  await prisma.companyMember.updateMany({ where: { userId: admin }, data: { role: "ADMIN" } });
  await prisma.user.update({ where: { id: administrator }, data: { isSystemAdmin: true } });
  const shared = await createWorkspace(prisma, workspaceAdmin, { name: "Shared", slug: "shared" });
  if ("error" in shared) throw new Error(shared.error);
  for (const id of [owner, admin, administrator, person]) {
    await prisma.workspaceMember.create({ data: { workspaceId: shared.data.id, userId: id, role: "ADMIN", isActive: true } });
  }

  const personal = await ensurePersonalWorkspace(prisma, person);
  if (!personal) throw new Error("no personal workspace");
  personalId = personal.id;
  const project = await prisma.project.create({ data: { workspaceId: personalId, name: SECRET, slug: "secret" } });
  projectId = project.id;
  const section = await prisma.section.create({ data: { projectId, name: "S", sortOrder: 1 } });
  await prisma.task.create({
    data: { workspaceId: personalId, projectId, sectionId: section.id, title: SECRET, sortOrder: 1, status: "todo", creatorId: person },
  });
  await prisma.page.create({ data: { workspaceId: personalId, title: SECRET, ownerId: person } });
});

const get = async (userId: string, path: string) => {
  actingUserId = userId;
  return app.inject({ method: "GET", url: path.replace(/:(workspaceId|id)/, personalId) });
};

describe("another person's personal workspace", () => {
  it("the person sees what is in it (or the rest of this file proves nothing)", async () => {
    expect(LISTS.length).toBeGreaterThan(50);
    for (const path of ["/workspaces/:workspaceId/projects", "/workspaces/:workspaceId/pages", "/workspaces/:workspaceId/tasks"]) {
      expect((await get(personId, path)).body).toContain(SECRET);
    }
  });

  it.each(ROLES)("the %s gets nothing from any list", async (role) => {
    const userId = others.get(role)!;
    const open: string[] = [];
    for (const path of LISTS) {
      const res = await get(userId, path);
      // Two answer a stranger like an empty workspace: the caller's own rights, and tasks of visible projects.
      if (path.endsWith("/my-capabilities")) {
        expect(Object.values(res.json().data.capabilities ?? res.json().data).some((v) => v === true)).toBe(false);
      } else if (path.endsWith("/tasks")) {
        expect(res.json().data).toEqual([]);
      } else if (res.statusCode < 400 || res.statusCode >= 500) open.push(`${path} ${res.statusCode}`);
      expect(res.body).not.toContain(SECRET);
    }
    expect(open).toEqual([]);
    expect((await get(userId, `/workspaces/:id/tasks?projectId=${projectId}`)).json().data).toEqual([]);
    expect((await get(userId, `/projects/${projectId}`)).statusCode).toBeGreaterThanOrEqual(400);
  });

  it.each(ROLES)("the %s does not find it in their list, nor may an assistant of theirs use it", async (role) => {
    const userId = others.get(role)!;
    expect((await listUserWorkspaces(prisma, userId)).map((w) => w.id)).not.toContain(personalId);
    const connection = { userId, workspaceId: "other", workspacePolicyMode: "include", workspacePolicyIds: [personalId] };
    expect(await isWorkspaceAllowedForConnection(prisma, connection, personalId)).toBe(false);
  });

  it("nobody can be invited into it, not even by the person", async () => {
    const invited = await inviteWorkspaceMember(prisma, personalId, { email: "0@example.test", role: "ADMIN" }, personId);
    expect(invited).toMatchObject({ error: "FORBIDDEN" });
  });

  it("being let into somebody else's does not make it one's own", async () => {
    const userId = others.get("admin of the company")!;
    await prisma.workspaceMember.create({ data: { workspaceId: personalId, userId, role: "MEMBER", isActive: true } });
    const own = await ensurePersonalWorkspace(prisma, userId);
    expect(own?.id).not.toBe(personalId);
    expect((await ensurePersonalWorkspace(prisma, userId))?.id).toBe(own?.id);
  });
});
