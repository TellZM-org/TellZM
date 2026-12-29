/**
 * Spec 078 T221(a) — project creator becomes the project's OWNER-role member
 * on creation, and the backfill assigns an OWNER-role ProjectMember to
 * existing projects that lack one.
 */
import { describe, it, expect, beforeEach, afterAll } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import * as projectService from "../project.service.js";
import * as instantiationService from "../template-instantiation.service.js";
import { backfillProjectOwners } from "../project-owner-backfill.service.js";
import { BUILT_IN_ROLE_DEFAULTS, type Capabilities } from "@axon/shared-types";
import {
  seedTwoWorkspaces,
  buildAuthzApp,
  setActingUser,
  teardownAuthzHarness,
} from "../../routes/__tests__/authz-harness.js";
import projectsRoute from "../../routes/projects.route.js";
import { accessWorld } from "../project-access/__tests__/world.js";
import permissionPlugin from "../../plugins/permission.plugin.js";

const sfx = (): string => Math.random().toString(36).slice(2, 9);

afterAll(async () => {
  await teardownAuthzHarness();
});

describe("T221(a) — project creator becomes OWNER project member", () => {
  it("createProject adds the creator as a ProjectMember with role OWNER and allows them to manage members", async () => {
    const world = await seedTwoWorkspaces();
    const wsId = world.a.workspace.id;

    // Give a plain workspace MEMBER `create_projects` (still no `manage_members`,
    // and workspace role is MEMBER, not OWNER/ADMIN).
    const caps: Capabilities = {
      ...BUILT_IN_ROLE_DEFAULTS.MEMBER.capabilities,
      create_projects: true,
      manage_members: false,
    };
    const role = await prisma.workspaceRole.create({
      data: {
        workspaceId: wsId,
        name: `Creator ${sfx()}`,
        isBuiltIn: false,
        capabilities: caps,
      },
    });
    const creator = await prisma.user.create({
      data: {
        clerkId: `t221_creator_${sfx()}`,
        email: `t221-creator-${sfx()}@local`,
        name: "Creator Member",
      },
    });
    await prisma.workspaceMember.create({
      data: { workspaceId: wsId, userId: creator.id, role: "MEMBER", isActive: true, roleId: role.id },
    });

    const created = await projectService.createProject(prisma, wsId, creator.id, {
      name: `Creator Project ${sfx()}`,
      defaultView: "BOARD",
    });
    expect("data" in created).toBe(true);
    if (!("data" in created)) return;

    const membership = await prisma.projectMember.findUnique({
      where: { projectId_userId: { projectId: created.data.id, userId: creator.id } },
    });
    expect(membership).not.toBeNull();
    expect(membership?.role).toBe("OWNER");

    // Because the creator is now a project OWNER, they can manage this project's
    // members even without workspace ADMIN or `manage_members`.
    expect(await projectService.canManageProjectMembers(prisma, created.data.id, creator.id)).toBe(true);

    // End-to-end route check: the creator can add another workspace member.
    const app = await buildAuthzApp([permissionPlugin, projectsRoute]);
    try {
      setActingUser(creator);
      const addRes = await app.inject({
        method: "POST",
        url: `/projects/${created.data.id}/members`,
        payload: { userId: world.a.member.id, role: "MEMBER" },
      });
      expect(addRes.statusCode, addRes.body).toBe(201);
    } finally {
      await app.close();
    }
  });

  it("duplicateProject adds the duplicating user as a ProjectMember with role OWNER", async () => {
    const world = await seedTwoWorkspaces();
    const wsId = world.a.workspace.id;
    const orig = await prisma.project.create({
      data: { workspaceId: wsId, name: "Original", slug: `orig-${sfx()}` },
    });

    const dup = await projectService.duplicateProject(prisma, orig.id, world.a.owner.id);
    expect("data" in dup).toBe(true);
    if (!("data" in dup) || !dup.data) return;

    const membership = await prisma.projectMember.findUnique({
      where: { projectId_userId: { projectId: dup.data.id, userId: world.a.owner.id } },
    });
    expect(membership?.role).toBe("OWNER");
  });

  it("instantiateTemplate adds the creator as a ProjectMember with role OWNER", async () => {
    const world = await seedTwoWorkspaces();
    const wsId = world.a.workspace.id;
    const tpl = await prisma.template.create({
      data: {
        workspaceId: wsId,
        name: `Tpl ${sfx()}`,
        structure: { sections: [{ name: "Todo", tasks: [] }] },
        variables: [],
      },
    });

    const res = await instantiationService.instantiateTemplate(prisma, tpl.id, world.a.owner.id, {
      workspaceId: wsId,
      name: `From Tpl ${sfx()}`,
      variables: {},
      componentChoices: {},
      assignRandomly: false,
    });
    expect("data" in res).toBe(true);
    if (!("data" in res)) return;

    const projectId = res.data.rootProject?.id;
    expect(projectId).toBeTruthy();
    if (!projectId) return;

    const membership = await prisma.projectMember.findUnique({
      where: { projectId_userId: { projectId, userId: world.a.owner.id } },
    });
    expect(membership?.role).toBe("OWNER");
  });
});

describe("the owner of a project is changed by an owner or by somebody who manages members (spec 088)", () => {
  it("an admin of the project gives, takes and removes no owner; an owner does, and the audit log says so", async () => {
    const w = await accessWorld();
    const right = async (manage: boolean) =>
      (await prisma.workspaceRole.create({ data: { workspaceId: w.workspaceId, name: `R ${sfx()}`, capabilities: { view_projects: "workspace", manage_members: manage } } })).id;
    const person = async (name: string, manage: boolean) => {
      const userId = await w.person(name);
      await prisma.workspaceMember.updateMany({ where: { userId }, data: { roleId: await right(manage) } });
      return userId;
    };
    const [boss, admin, helper, manager, other] = [await person("Boss", false), await person("Ada", false), await person("Hal", false), await person("Mona", true), await person("Otto", false)];
    const projectId = await w.project([admin, helper], { ownerId: boss });
    const row = (userId: string) => prisma.projectMember.findUniqueOrThrow({ where: { projectId_userId: { projectId, userId } } });
    await prisma.projectMember.update({ where: { id: (await row(admin)).id }, data: { role: "ADMIN" } });

    const app = await buildAuthzApp([permissionPlugin, projectsRoute]);
    try {
      const as = async (userId: string, method: "POST" | "PATCH" | "DELETE", target: string | null, payload?: object) => {
        setActingUser(await prisma.user.findUniqueOrThrow({ where: { id: userId } }));
        const url = `/projects/${projectId}/members${target === null ? "" : `/${(await row(target)).id}`}`;
        return (await app.inject({ method, url, ...(payload ? { payload } : {}) })).statusCode;
      };
      expect(await as(admin, "POST", null, { userId: other, role: "OWNER" })).toBe(403);
      expect(await as(admin, "PATCH", admin, { role: "OWNER" })).toBe(403);
      expect(await as(admin, "PATCH", boss, { role: "MEMBER" })).toBe(403);
      expect(await as(admin, "DELETE", boss)).toBe(403);
      expect((await row(boss)).role).toBe("OWNER");
      expect(await as(admin, "PATCH", helper, { role: "ADMIN" })).toBe(200);

      expect(await as(boss, "PATCH", helper, { role: "OWNER" })).toBe(200);
      expect(await as(manager, "PATCH", helper, { role: "MEMBER" })).toBe(200);
    } finally {
      await app.close();
    }
    const audit = await prisma.permissionAuditLog.findMany({
      where: { workspaceId: w.workspaceId, roleAction: "project_member_role_changed" },
      orderBy: { createdAt: "asc" },
    });
    expect(audit.map(({ actorId, targetId, before, after }) => ({ actorId, targetId, before, after }))).toEqual([
      { actorId: admin, targetId: projectId, before: { userId: helper, role: "MEMBER" }, after: { userId: helper, role: "ADMIN" } },
      { actorId: boss, targetId: projectId, before: { userId: helper, role: "ADMIN" }, after: { userId: helper, role: "OWNER" } },
      { actorId: manager, targetId: projectId, before: { userId: helper, role: "OWNER" }, after: { userId: helper, role: "MEMBER" } },
    ]);
  });
});

describe("T221(a) — backfillProjectOwners", () => {
  beforeEach(async () => {
    // Clean slate for deterministic backfill counts.
    await prisma.projectMember.deleteMany({});
    await prisma.project.deleteMany({});
  });

  it("reports without writing in --dry-run, backfills missing owners on real run, and is idempotent", async () => {
    const world = await seedTwoWorkspaces();
    const wsId = world.a.workspace.id;

    // 1. Legacy project with no project members at all → needs backfill
    const legacyNoMembers = await prisma.project.create({
      data: { workspaceId: wsId, name: "Legacy Empty", slug: `leg-empty-${sfx()}` },
    });
    // 2. Legacy project with a MEMBER-only row (and no OWNER) → needs backfill
    const legacyMemberOnly = await prisma.project.create({
      data: {
        workspaceId: wsId,
        name: "Legacy Member Only",
        slug: `leg-mem-${sfx()}`,
        members: { create: { userId: world.a.owner.id, role: "MEMBER" } },
      },
    });
    // 3. Project that already has an OWNER member → untouched
    const alreadyOwned = await prisma.project.create({
      data: {
        workspaceId: wsId,
        name: "Already Owned",
        slug: `owned-${sfx()}`,
        members: { create: { userId: world.a.member.id, role: "OWNER" } },
      },
    });
    // 4. Soft-deleted project → skipped
    const deletedProject = await prisma.project.create({
      data: {
        workspaceId: wsId,
        name: "Deleted",
        slug: `del-${sfx()}`,
        deletedAt: new Date(),
      },
    });

    // Dry run: reports the 2 legacy projects, writes nothing
    const dry = await backfillProjectOwners(prisma, { dryRun: true });
    expect(dry.dryRun).toBe(true);
    expect(dry.updated.map((u) => u.projectId).sort()).toEqual(
      [legacyNoMembers.id, legacyMemberOnly.id].sort(),
    );
    expect(
      await prisma.projectMember.findUnique({
        where: { projectId_userId: { projectId: legacyNoMembers.id, userId: world.a.owner.id } },
      }),
    ).toBeNull();

    // Real run: writes OWNER for the 2 legacy projects, leaves alreadyOwned & deletedProject alone
    const live = await backfillProjectOwners(prisma, { dryRun: false });
    expect(live.dryRun).toBe(false);
    expect(live.updated.map((u) => u.projectId).sort()).toEqual(
      [legacyNoMembers.id, legacyMemberOnly.id].sort(),
    );

    const m1 = await prisma.projectMember.findUnique({
      where: { projectId_userId: { projectId: legacyNoMembers.id, userId: world.a.owner.id } },
    });
    expect(m1?.role).toBe("OWNER");

    const m2 = await prisma.projectMember.findUnique({
      where: { projectId_userId: { projectId: legacyMemberOnly.id, userId: world.a.owner.id } },
    });
    expect(m2?.role).toBe("OWNER");

    // alreadyOwned keeps its original owner and did NOT gain a second OWNER row
    const m3 = await prisma.projectMember.findMany({ where: { projectId: alreadyOwned.id } });
    expect(m3).toHaveLength(1);
    expect(m3[0]?.userId).toBe(world.a.member.id);

    // deletedProject was not touched
    const m4 = await prisma.projectMember.findMany({ where: { projectId: deletedProject.id } });
    expect(m4).toHaveLength(0);

    // Idempotent second run: 0 updates
    const second = await backfillProjectOwners(prisma, { dryRun: false });
    expect(second.updated).toHaveLength(0);
  });
});
