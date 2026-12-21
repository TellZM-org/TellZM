/**
 * Proof-of-harness tests for `authz-harness.ts` (spec 078, T019).
 *
 * The harness is the shape every later cross-workspace family test will
 * import, so this file pins its behaviour with one tiny probe route:
 *   - seedTwoWorkspaces seeds exactly what it says (roles via the built-in
 *     WorkspaceRoles, isDemoUser, distinct companies, the limited member
 *     really lacks the named capability — verified with hasCapability);
 *   - expectRefused passes on the standard 404 envelope and fails on 200/403/500;
 *   - expectForbidden passes on 403 FORBIDDEN, fails otherwise;
 *   - expectNoLeak fails when the marker or a victim id appears in the body;
 *   - expectUnchanged fails after a row changed, passes while untouched;
 *   - runControls fires the same request as A's owner and plain member and
 *     demands 2xx from both, switching the acting user itself.
 */
import { describe, it, expect, afterAll } from "vitest";
import type { FastifyPluginAsync, FastifyInstance } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import { error } from "../../lib/response.js";
import { hasCapability } from "../../services/permission-resolver.service.js";
import {
  seedTwoWorkspaces,
  buildAuthzApp,
  setActingUser,
  expectRefused,
  expectForbidden,
  expectNoLeak,
  snapshotRows,
  expectUnchanged,
  runControls,
  teardownAuthzHarness,
} from "./authz-harness.js";

// ─── Probe routes (mutated per test via these module vars) ───────────────────

let probeSecret = "";
let leakIds: string[] = [];
let ownerOnlyId = "";

const probeRoutes: FastifyPluginAsync = async (app) => {
  app.get("/probe/ok", async (_req, reply) => reply.send({ success: true, data: { ok: true } }));
  app.get("/probe/not-found", async (_req, reply) =>
    reply.status(404).send(error("NOT_FOUND", "Probe not found")),
  );
  app.get("/probe/forbidden", async (_req, reply) =>
    reply.status(403).send(error("FORBIDDEN", "Probe forbidden")),
  );
  app.get("/probe/server-error", async (_req, reply) =>
    reply.status(500).send(error("INTERNAL", "Probe boom")),
  );
  app.get("/probe/leaky", async (_req, reply) =>
    reply.send({ success: true, data: { note: `marker ${probeSecret}` } }),
  );
  app.get("/probe/id-leaky", async (_req, reply) =>
    reply.send({ success: true, data: { ids: leakIds } }),
  );
  app.get("/probe/whoami", async (req, reply) => {
    if (!req.user) return reply.status(401).send(error("UNAUTHORIZED", "no acting user"));
    return reply.send({ success: true, data: { userId: req.user.id, isDemoUser: req.user.isDemoUser } });
  });
  app.get("/probe/decorations", async (_req, reply) =>
    reply.send({
      success: true,
      data: { hasPrisma: Boolean(app.prisma), hasRedis: Boolean(app.redis) },
    }),
  );
  app.get("/probe/owner-only", async (req, reply) => {
    if (req.user?.id !== ownerOnlyId) {
      return reply.status(403).send(error("FORBIDDEN", "owner only"));
    }
    return reply.send({ success: true, data: { ok: true } });
  });
};

afterAll(async () => {
  await teardownAuthzHarness();
});

// ─── Helpers ─────────────────────────────────────────────────────────────────

async function membershipOf(workspaceId: string, userId: string) {
  return prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
    include: { workspaceRole: true },
  });
}

async function injectGet(app: FastifyInstance, url: string) {
  return app.inject({ method: "GET", url });
}

// ─── seedTwoWorkspaces ───────────────────────────────────────────────────────

describe("seedTwoWorkspaces", () => {
  it("seeds A and B in distinct companies, each workspace owned by an active OWNER with Owner capabilities", async () => {
    const w = await seedTwoWorkspaces();
    expect(w.a.company.id).not.toBe(w.b.company.id);
    expect(w.a.workspace.id).not.toBe(w.b.workspace.id);
    expect(w.a.workspace.companyId).toBe(w.a.company.id);
    expect(w.b.workspace.companyId).toBe(w.b.company.id);

    const ownerA = await membershipOf(w.a.workspace.id, w.a.owner.id);
    expect(ownerA?.role).toBe("OWNER");
    expect(ownerA?.isActive).toBe(true);
    expect(ownerA?.workspaceRole?.name).toBe("Owner");
    expect(ownerA?.workspaceRole?.isBuiltIn).toBe(true);

    const ownerB = await membershipOf(w.b.workspace.id, w.b.owner.id);
    expect(ownerB?.role).toBe("OWNER");
    expect(ownerB?.isActive).toBe(true);
    expect(await hasCapability(prisma, w.b.owner.id, w.b.workspace.id, "access_settings")).toBe(true);
    expect(await hasCapability(prisma, w.a.owner.id, w.a.workspace.id, "access_settings")).toBe(true);
  });

  it("seeds a plain active MEMBER of A on the built-in Member role", async () => {
    const w = await seedTwoWorkspaces();
    const m = await membershipOf(w.a.workspace.id, w.a.member.id);
    expect(m?.role).toBe("MEMBER");
    expect(m?.isActive).toBe(true);
    expect(m?.workspaceRole?.name).toBe("Member");
    expect(m?.workspaceRole?.isBuiltIn).toBe(true);
    // Member capabilities really resolve (distinguishes the built-in role from no role at all)
    expect(await hasCapability(prisma, w.a.member.id, w.a.workspace.id, "edit_forms")).toBe(true);
    expect(await hasCapability(prisma, w.a.member.id, w.a.workspace.id, "manage_members")).toBe(false);
  });

  it("seeds a GUEST-role member of A with the Guest role: no forms list, no edits", async () => {
    const w = await seedTwoWorkspaces();
    const g = await membershipOf(w.a.workspace.id, w.a.guest.id);
    expect(g?.role).toBe("GUEST");
    expect(g?.isActive).toBe(true);
    expect(g?.workspaceRole?.name).toBe("Guest");
    expect(g?.workspaceRole?.isBuiltIn).toBe(true);
    // Owner decision, 2026-12-20: a guest sees none of the workspace's forms, reports, routines or formulas.
    expect(await hasCapability(prisma, w.a.guest.id, w.a.workspace.id, "view_forms")).toBe(false);
    expect(await hasCapability(prisma, w.a.guest.id, w.a.workspace.id, "edit_forms")).toBe(false);
    expect(await hasCapability(prisma, w.a.guest.id, w.a.workspace.id, "submit_forms")).toBe(true);
  });

  it("seeds a limited member whose custom role lacks the named capability (and keeps the rest)", async () => {
    const w = await seedTwoWorkspaces({ lacksCapability: "edit_forms" });
    const l = await membershipOf(w.a.workspace.id, w.a.limited.id);
    expect(l?.role).toBe("MEMBER");
    expect(l?.isActive).toBe(true);
    expect(l?.roleId).toBe(w.a.limitedRoleId);
    expect(l?.workspaceRole?.isBuiltIn).toBe(false);
    expect(l?.workspaceRole?.name).not.toBe("Member");
    // The named capability is gone for the limited member only.
    expect(await hasCapability(prisma, w.a.limited.id, w.a.workspace.id, "edit_forms")).toBe(false);
    expect(await hasCapability(prisma, w.a.owner.id, w.a.workspace.id, "edit_forms")).toBe(true);
    expect(await hasCapability(prisma, w.a.member.id, w.a.workspace.id, "edit_forms")).toBe(true);
    // The rest of the Member capabilities survived.
    expect(await hasCapability(prisma, w.a.limited.id, w.a.workspace.id, "view_forms")).toBe(true);
  });

  it("without an option, the limited member is a second plain built-in Member", async () => {
    const w = await seedTwoWorkspaces();
    const l = await membershipOf(w.a.workspace.id, w.a.limited.id);
    expect(l?.role).toBe("MEMBER");
    expect(l?.isActive).toBe(true);
    expect(l?.workspaceRole?.name).toBe("Member");
    expect(l?.workspaceRole?.isBuiltIn).toBe(true);
    expect(w.a.limitedRoleId).toBe(l?.roleId);
    expect(await hasCapability(prisma, w.a.limited.id, w.a.workspace.id, "edit_forms")).toBe(true);
  });

  it("seeds a demo-session attacker: isDemoUser, OWNER of an isDemoSandbox in their own company", async () => {
    const w = await seedTwoWorkspaces();
    expect(w.demo.user.isDemoUser).toBe(true);
    const m = await membershipOf(w.demo.workspace.id, w.demo.user.id);
    expect(m?.role).toBe("OWNER");
    expect(m?.isActive).toBe(true);
    expect(w.demo.workspace.isDemoSandbox).toBe(true);
    expect(w.demo.workspace.companyId).toBe(w.demo.company.id);
    expect(w.demo.company.id).not.toBe(w.a.company.id);
    expect(w.demo.company.id).not.toBe(w.b.company.id);
  });

  it("returns a unique SECRET- marker per seed", async () => {
    const w1 = await seedTwoWorkspaces();
    const w2 = await seedTwoWorkspaces();
    expect(w1.secret).toMatch(/^SECRET-/);
    expect(w2.secret).toMatch(/^SECRET-/);
    expect(w2.secret).not.toBe(w1.secret);
  });
});

// ─── expectRefused / expectForbidden ─────────────────────────────────────────

describe("expectRefused and expectForbidden", () => {
  let app: FastifyInstance;

  afterAll(async () => {
    if (app) await app.close();
  });

  it("expectRefused passes on the standard 404 envelope", async () => {
    app = await buildAuthzApp([probeRoutes]);
    expectRefused(await injectGet(app, "/probe/not-found"));
  });

  it("expectRefused fails on a 200", async () => {
    const res = await injectGet(app, "/probe/ok");
    expect(() => expectRefused(res)).toThrow();
  });

  it("expectRefused fails on a 403", async () => {
    const res = await injectGet(app, "/probe/forbidden");
    expect(() => expectRefused(res)).toThrow();
  });

  it("expectRefused fails on a 500", async () => {
    const res = await injectGet(app, "/probe/server-error");
    expect(() => expectRefused(res)).toThrow();
  });

  it("expectForbidden passes on 403 FORBIDDEN and fails on the 404", async () => {
    expectForbidden(await injectGet(app, "/probe/forbidden"));
    const notFound = await injectGet(app, "/probe/not-found");
    expect(() => expectForbidden(notFound)).toThrow();
  });
});

// ─── expectNoLeak ────────────────────────────────────────────────────────────

describe("expectNoLeak", () => {
  it("passes when the secret is absent and fails when the body carries it", async () => {
    const w = await seedTwoWorkspaces();
    probeSecret = w.secret;
    const app = await buildAuthzApp([probeRoutes]);
    try {
      const leaky = await injectGet(app, "/probe/leaky");
      expect(() => expectNoLeak(leaky, w.secret)).toThrow();
      expectNoLeak(await injectGet(app, "/probe/ok"), w.secret);
    } finally {
      await app.close();
    }
  });

  it("fails when a victim id appears, even without the marker", async () => {
    const w = await seedTwoWorkspaces();
    leakIds = [w.a.owner.id];
    const app = await buildAuthzApp([probeRoutes]);
    try {
      const idLeaky = await injectGet(app, "/probe/id-leaky");
      expect(() => expectNoLeak(idLeaky, w.secret, [w.a.owner.id])).toThrow();
      // Without the id list the id passes silently — the list is what arms the check.
      expectNoLeak(await injectGet(app, "/probe/id-leaky"), w.secret);
      expectNoLeak(await injectGet(app, "/probe/ok"), w.secret, [w.a.owner.id]);
    } finally {
      await app.close();
    }
  });
});

// ─── snapshotRows / expectUnchanged ──────────────────────────────────────────

describe("snapshotRows and expectUnchanged", () => {
  it("passes while rows are untouched and throws after one changed", async () => {
    const w = await seedTwoWorkspaces();
    const snap = await snapshotRows({
      owner: () => prisma.user.findUniqueOrThrow({ where: { id: w.a.owner.id } }),
      workspace: () => prisma.workspace.findUniqueOrThrow({ where: { id: w.a.workspace.id } }),
      tableCount: () => prisma.workspaceMember.count({ where: { workspaceId: w.a.workspace.id } }),
    });
    await expectUnchanged(snap); // unchanged → passes

    await prisma.user.update({ where: { id: w.a.owner.id }, data: { name: "defaced" } });
    await expect(expectUnchanged(snap)).rejects.toThrow();
  });
});

// ─── runControls / acting-user plumbing ──────────────────────────────────────

describe("runControls and the acting-user hook", () => {
  it("fires the same request as A's owner and as A's plain member, demanding 2xx from both", async () => {
    const w = await seedTwoWorkspaces();
    const app = await buildAuthzApp([probeRoutes]);
    try {
      const { owner, member } = await runControls("whoami control", w, () =>
        injectGet(app, "/probe/whoami"),
      );
      // The hook really switched users between the two fires.
      expect(owner.body).toContain(w.a.owner.id);
      expect(owner.body).not.toContain(w.a.member.id);
      expect(member.body).toContain(w.a.member.id);
      expect(member.body).not.toContain(w.a.owner.id);
    } finally {
      await app.close();
    }
  });

  it("fails (CONTROL FAILED) when the plain member is refused", async () => {
    const w = await seedTwoWorkspaces();
    ownerOnlyId = w.a.owner.id;
    const app = await buildAuthzApp([probeRoutes]);
    try {
      await expect(
        runControls("owner-only control", w, () => injectGet(app, "/probe/owner-only")),
      ).rejects.toThrow(/CONTROL FAILED/);
    } finally {
      await app.close();
    }
  });

  it("setActingUser(null) makes the request anonymous; setActingUser(user) resolves that user", async () => {
    const w = await seedTwoWorkspaces();
    const app = await buildAuthzApp([probeRoutes]);
    try {
      setActingUser(null);
      expect((await injectGet(app, "/probe/whoami")).statusCode).toBe(401);

      setActingUser(w.demo.user);
      const demoRes = await injectGet(app, "/probe/whoami");
      expect(demoRes.statusCode).toBe(200);
      expect(demoRes.body).toContain(w.demo.user.id);
    } finally {
      await app.close();
    }
  });

  it("buildAuthzApp decorates prisma and redis", async () => {
    const app = await buildAuthzApp([probeRoutes]);
    try {
      const res = await injectGet(app, "/probe/decorations");
      expect(res.statusCode).toBe(200);
      expect(res.body).toContain('"hasPrisma":true');
      expect(res.body).toContain('"hasRedis":true');
    } finally {
      await app.close();
    }
  });
});
