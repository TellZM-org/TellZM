import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { getEffectiveCapabilities } from "../../permission-resolver.service.js";
import { decideOpenProjects } from "../decide.js";
import { factsOf, loadAccessSnapshot } from "../facts.js";
import { accessWorld, type AccessWorld } from "./world.js";

let w: AccessWorld;
beforeEach(async () => { w = await accessWorld(); });

/** Asked alone and asked with everybody: both ways must give the same decision. */
async function decision(userId: string) {
  const alone = factsOf(await loadAccessSnapshot(prisma, w.workspaceId, { userIds: [userId] }), userId);
  const everybody = factsOf(await loadAccessSnapshot(prisma, w.workspaceId, { complete: true }), userId);
  const [a, b] = [alone, everybody].map((facts) => (facts === null ? null : decideOpenProjects(facts)));
  expect(b).toEqual(a);
  return a;
}
const open = (...ids: string[]) => ({ all: false, projectIds: [...ids].sort() });

describe("the setting", () => {
  it("own: projects of the person, not of the workspace", async () => {
    const lena = await w.person("Lena", { view: "own" });
    const mine = await w.project([lena]);
    await w.project([w.owner]);
    expect(await decision(lena)).toEqual(open(mine));
  });

  it("none: also not the projects in which the person is a member", async () => {
    const nils = await w.person("Nils", { view: "none" });
    await w.project([nils]);
    expect(await decision(nils)).toEqual(open());
  });

  it("workspace, also for an owner whose role says none", async () => {
    const tarek = await w.person("Tarek", { view: "workspace" });
    const second = await w.person("Second owner", { type: "OWNER", view: "none" });
    expect([await decision(tarek), await decision(second)]).toEqual([{ all: true }, { all: true }]);
  });

  it("an admin follows the role too", async () => {
    const admin = await w.person("Admin", { type: "ADMIN", view: "own" });
    const mine = await w.project([admin]);
    await w.project([w.owner]);
    expect(await decision(admin)).toEqual(open(mine));
  });

  it("a role without a value opens nothing", async () => {
    const person = await w.person("Empty", { view: null });
    await w.project([person]);
    expect(await decision(person)).toEqual(open());
  });
});

describe("a membership without a role record", () => {
  it("has the built-in role of its type", async () => {
    const [member, guest] = [await w.person("M"), await w.person("G", { type: "GUEST" })];
    const shared = await w.project([guest]);
    expect(await decision(member)).toEqual({ all: true });
    expect(await decision(guest)).toEqual(open(shared));
  });

  it("with the value that this workspace gave to it", async () => {
    await w.role("own", { name: "Member", isBuiltIn: true });
    const member = await w.person("M");
    const mine = await w.project([member]);
    await w.project([w.owner]);
    expect(await decision(member)).toEqual(open(mine));
  });
});

describe("teams", () => {
  it("team: projects of active teammates, not of people of other teams", async () => {
    const [lena, mate, gone, other] = [
      await w.person("Lena", { view: "team" }),
      await w.person("Mate", { view: "own" }),
      await w.person("Gone", { view: "own", isActive: false }),
      await w.person("Other", { view: "own" }),
    ];
    const outsider = await w.user("Never a member");
    await w.team([lena, mate, gone, outsider]);
    await w.team([other]);
    const [mine, theirs] = [await w.project([lena]), await w.project([mate])];
    for (const userId of [gone, outsider, other]) await w.project([userId]);
    expect(await decision(lena)).toEqual(open(mine, theirs));
  });

  it("the role of a team counts when it is wider, and does not narrow", async () => {
    const [lena, tarek] = [await w.person("Lena", { view: "own" }), await w.person("Tarek", { view: "workspace" })];
    await w.team([lena], "workspace");
    await w.team([tarek], "none");
    expect([await decision(lena), await decision(tarek)]).toEqual([{ all: true }, { all: true }]);
  });

  it("the project's own team field opens nothing", async () => {
    const lena = await w.person("Lena", { view: "team" });
    const teamId = await w.team([lena]);
    const id = await w.project();
    await prisma.project.update({ where: { id }, data: { teamId } });
    expect(await decision(lena)).toEqual(open());
  });
});

describe("grants", () => {
  it("count under every setting, for the person and for the team", async () => {
    const nils = await w.person("Nils", { view: "none" });
    const teamId = await w.team([nils]);
    const [a, b, c] = [await w.project(), await w.project(), await w.project()];
    await w.grant({ user: nils }, a);
    await w.grant({ team: teamId }, b);
    await w.grant({ user: w.owner }, c);
    expect(await decision(nils)).toEqual(open(a, b));
  });

  it("a grant of nothing opens nothing, a grant for all projects opens all", async () => {
    const [nils, lena] = [await w.person("Nils", { view: "none" }), await w.person("Lena", { view: "own" })];
    await w.grant({ user: nils }, await w.project(), "NONE");
    await w.grant({ user: lena }, null);
    expect([await decision(nils), await decision(lena)]).toEqual([open(), { all: true }]);
  });
});

it("the role that a partner agency gives counts, until the grant ends", async () => {
  const lena = await w.person("Lena", { view: "none" });
  const mine = await w.project([lena]);
  const { grantId } = await w.agencyRole(lena, "own");
  expect(await decision(lena)).toEqual(open(mine));
  await prisma.companyAccessGrant.update({ where: { id: grantId }, data: { revokedAt: new Date() } });
  expect(await decision(lena)).toEqual(open());
});

it("the people of a deleted partner company keep nothing", async () => {
  const lena = await w.person("Lena", { view: "none" });
  await w.project([lena]);
  const { grantId } = await w.agencyRole(lena, "workspace");
  expect(await decision(lena)).toEqual({ all: true });
  const { agencyCompanyId } = await prisma.companyAccessGrant.findUniqueOrThrow({ where: { id: grantId } });
  await prisma.company.update({ where: { id: agencyCompanyId }, data: { deletedAt: new Date() } });
  expect(await decision(lena)).toEqual(open());
  expect((await getEffectiveCapabilities(prisma, lena, w.workspaceId)).capabilities["view_projects"]).toBe("none");
});

it("deleted projects and other workspaces are not in it", async () => {
  const lena = await w.person("Lena", { view: "own" });
  const other = await accessWorld();
  await w.project([lena], { deletedAt: new Date() });
  await other.project([lena]);
  await w.grant({ user: lena }, await w.project([], { deletedAt: new Date() }));
  await w.grant({ user: lena }, await other.project());
  expect(await decision(lena)).toEqual(open());
});

it("nobody outside is in it: no member, deactivated, closed account, deleted workspace", async () => {
  const stranger = await w.user("Stranger");
  const inactive = await w.person("Inactive", { view: "workspace", isActive: false });
  const closed = await w.person("Closed", { view: "workspace" });
  await prisma.user.update({ where: { id: closed }, data: { deletedAt: new Date() } });
  expect([await decision(stranger), await decision(inactive), await decision(closed)]).toEqual([null, null, null]);
  await prisma.workspace.update({ where: { id: w.workspaceId }, data: { deletedAt: new Date() } });
  expect(await decision(w.owner)).toBeNull();
});
