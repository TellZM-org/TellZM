import { beforeEach, describe, expect, it } from "vitest";
import { BUILT_IN_ROLE_DEFAULTS } from "@axon/shared-types";
import type { MemberRole, Prisma } from "@prisma/client";
import { prisma } from "../../__tests__/setup.js";
import { administratorWhere, hasFullRights, isAdministrator, refuseNotMaker, refuseWithoutRight } from "../administrators.js";
import { reachesAnyOf } from "../permission-resolver.service.js";
import { accessWorld, type AccessWorld } from "../project-access/__tests__/world.js";

// Spec 088, group 9: the owner and the built-in role Admin administer what has no right of its own; everything else asks a right.

let w: AccessWorld;
const at = (userId: string) => ({ workspaceId: w.workspaceId, userId });
beforeEach(async () => {
  w = await accessWorld();
});

/** A member with a built-in role, with rights changed in it. */
async function holder(type: MemberRole, role: "ADMIN" | "MEMBER" | "GUEST", over: Prisma.InputJsonObject = {}): Promise<string> {
  const { name, capabilities } = BUILT_IN_ROLE_DEFAULTS[role];
  const { id } = await prisma.workspaceRole.upsert({
    where: { workspaceId_name: { workspaceId: w.workspaceId, name } },
    create: { workspaceId: w.workspaceId, name, isBuiltIn: true, capabilities: { ...capabilities, ...over } },
    update: { capabilities: { ...capabilities, ...over } },
  });
  const userId = await w.person("Holder", { type });
  await prisma.workspaceMember.updateMany({ where: { workspaceId: w.workspaceId, userId }, data: { roleId: id } });
  return userId;
}

describe("administrators", () => {
  it("are the owner and whoever holds the built-in role Admin; the filter finds the same people", async () => {
    const yes = [w.owner, await holder("ADMIN", "ADMIN"), await holder("MEMBER", "ADMIN"), await w.person("Old", { type: "ADMIN" })];
    const no = [
      await holder("ADMIN", "MEMBER"),
      await holder("MEMBER", "MEMBER"),
      await holder("GUEST", "ADMIN"),
      await w.person("Lead", { type: "ADMIN", view: "workspace" }),
      await w.person("Gone", { type: "ADMIN", isActive: false }),
    ];
    for (const id of yes) expect(await isAdministrator(prisma, at(id)), id).toBe(true);
    for (const id of no) expect(await isAdministrator(prisma, at(id)), id).toBe(false);
    const found = await prisma.workspaceMember.findMany({ where: administratorWhere(w.workspaceId), select: { userId: true } });
    expect(found.map((member) => member.userId).sort()).toEqual([...yes].sort());
  });

  it("a team with the role Admin makes nobody one", async () => {
    const lena = await holder("MEMBER", "MEMBER");
    await holder("ADMIN", "ADMIN");
    const team = await w.team([lena]);
    const role = await prisma.workspaceRole.findFirstOrThrow({ where: { workspaceId: w.workspaceId, name: "Admin" } });
    await prisma.team.update({ where: { id: team }, data: { roleId: role.id } });
    expect(await isAdministrator(prisma, at(lena))).toBe(false);
  });

  it("of a deleted workspace administer nothing", async () => {
    await prisma.workspace.update({ where: { id: w.workspaceId }, data: { deletedAt: new Date() } });
    expect(await isAdministrator(prisma, at(w.owner))).toBe(false);
  });
});

describe("full rights", () => {
  it("end with the first right taken from the role Admin; a right that an old role does not name is no limit", async () => {
    expect(await hasFullRights(prisma, at(w.owner))).toBe(true);
    const admin = await holder("ADMIN", "ADMIN");
    expect(await hasFullRights(prisma, at(admin))).toBe(true);
    await holder("ADMIN", "ADMIN", { delete_projects: "team" });
    expect(await hasFullRights(prisma, at(admin))).toBe(false);
    expect(await isAdministrator(prisma, at(admin))).toBe(true);
    await prisma.workspaceRole.updateMany({ where: { workspaceId: w.workspaceId, name: "Admin" }, data: { capabilities: { view_projects: "workspace" } } });
    expect(await hasFullRights(prisma, at(admin))).toBe(true);
  });
});

describe("a right", () => {
  it("is asked of members and never held by guests or people who left", async () => {
    const no = { error: "FORBIDDEN", message: 'Your role does not include "Manage Teams".' };
    expect(await refuseWithoutRight(prisma, at(w.owner), "manage_teams")).toBeNull();
    expect(await refuseWithoutRight(prisma, at(await holder("ADMIN", "ADMIN")), "manage_teams")).toBeNull();
    expect(await refuseWithoutRight(prisma, at(await holder("MEMBER", "MEMBER")), "manage_teams")).toEqual(no);
    expect(await refuseWithoutRight(prisma, at(await holder("GUEST", "ADMIN")), "manage_teams")).toEqual(no);
    expect(await refuseWithoutRight(prisma, at(await w.person("Gone", { type: "ADMIN", isActive: false })), "manage_teams")).toEqual(no);
    expect(await refuseWithoutRight(prisma, at("nobody"), "manage_teams")).toEqual(no);
  });

  it("with a reach covers a thing of several people when one of them is reached", async () => {
    const [lena, tarek, mona] = [await w.person("Lena", { view: "own" }), await w.person("Tarek"), await w.person("Mona")];
    const set = (manage_processes: string) =>
      prisma.workspaceRole.updateMany({ where: { members: { some: { userId: lena } } }, data: { capabilities: { manage_processes } } });
    const reaches = (...people: (string | null)[]) => reachesAnyOf(prisma, lena, w.workspaceId, "manage_processes", people);
    await set("own");
    expect([await reaches(tarek, lena), await reaches(tarek, null), await reaches()]).toEqual([true, false, false]);
    await w.team([lena, mona]);
    await set("team");
    expect([await reaches(tarek, mona), await reaches(tarek)]).toEqual([true, false]);
    await set("workspace");
    expect([await reaches(tarek), await reaches()]).toEqual([true, true]);
    await set("none");
    expect(await reaches(lena)).toBe(false);
  });
});

describe("things without a right of their own", () => {
  it("are changed by their maker, the owner and admins", async () => {
    const [maker, other, guest] = [await holder("MEMBER", "MEMBER"), await holder("MEMBER", "MEMBER"), await holder("GUEST", "GUEST")];
    const ask = (userId: string, makerId: string | null = maker) => refuseNotMaker(prisma, { ...at(userId), makerId, what: "template" });
    expect([await ask(maker), await ask(w.owner), await ask(await holder("ADMIN", "ADMIN"), null)]).toEqual([null, null, null]);
    expect(await ask(other)).toEqual({ error: "FORBIDDEN", message: "Only the person who made this template, an owner or an admin can change it." });
    expect(await ask(guest, guest)).toMatchObject({ error: "FORBIDDEN" });
  });
});
