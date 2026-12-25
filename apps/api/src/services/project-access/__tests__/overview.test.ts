/** Spec 086, SC-003: the overview before a change is what the change really does, for every kind of change. */
import type { Prisma } from "@prisma/client";
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { changeAccess, getProjectAccess, openProjectIds } from "../index.js";
import { accessWorld, type AccessWorld } from "./world.js";

let w: AccessWorld;
beforeEach(async () => {
  w = await accessWorld();
});

type Tx = Prisma.TransactionClient;
type Scene = {
  people: Record<string, string>;
  change: (tx: Tx) => Promise<unknown>;
};

/** What each person can open now: ids of projects, and of assigned tasks in closed ones. */
async function seen(people: Record<string, string>): Promise<Record<string, { projects: string[]; tasks: string[] }>> {
  const result: Record<string, { projects: string[]; tasks: string[] }> = {};
  for (const [name, userId] of Object.entries(people)) {
    const access = await getProjectAccess(prisma, userId, w.workspaceId);
    result[name] = { projects: await openProjectIds(prisma, access), tasks: access.all ? [] : access.taskIds };
  }
  return result;
}

const setView = (tx: Tx, roleId: string, view: string) =>
  tx.workspaceRole.update({ where: { id: roleId }, data: { capabilities: { view_projects: view } } });
const roleOf = async (userId: string): Promise<string> =>
  (await prisma.workspaceMember.findFirstOrThrow({ where: { userId, workspaceId: w.workspaceId } })).roleId!;

/** Each kind of change of contracts/api.md, in a workspace where it closes something to somebody. */
const SCENES: Record<string, () => Promise<Scene>> = {
  "the setting of a role": async () => {
    const lena = await w.person("Lena", { view: "workspace" });
    const mine = await w.project([lena]);
    await w.task(await w.project(), { assigneeId: lena });
    await w.project([], { name: "Third" });
    void mine;
    const roleId = await roleOf(lena);
    return { people: { lena }, change: (tx) => setView(tx, roleId, "own") };
  },
  "a role to None, which closes assigned tasks, too": async () => {
    const lena = await w.person("Lena", { view: "own" });
    await w.task(await w.project(), { assigneeId: lena });
    const roleId = await roleOf(lena);
    return { people: { lena }, change: (tx) => setView(tx, roleId, "none") };
  },
  "a deleted role: its people and teams get another one": async () => {
    const [lena, tarek] = [await w.person("Lena", { view: "workspace" }), await w.person("Tarek", { view: "none" })];
    await w.project([tarek]);
    const [gone, small] = [await roleOf(lena), await w.role("own")];
    const team = await w.team([tarek]);
    await prisma.team.update({ where: { id: team }, data: { roleId: gone } });
    return {
      people: { lena, tarek },
      change: async (tx) => {
        await tx.workspaceMember.updateMany({ where: { roleId: gone }, data: { roleId: small } });
        await tx.team.updateMany({ where: { roleId: gone }, data: { roleId: small } });
        await tx.workspaceRole.delete({ where: { id: gone } });
      },
    };
  },
  "the role of a person who has a second one through a team": async () => {
    const lena = await w.person("Lena", { view: "workspace" });
    const mate = await w.person("Mate", { view: "none" });
    await w.team([lena, mate], "team");
    await w.project([mate]);
    await w.project();
    const small = await w.role("own");
    return { people: { lena, mate }, change: (tx) => tx.workspaceMember.updateMany({ where: { userId: lena }, data: { roleId: small } }) };
  },
  "the role of a team": async () => {
    const lena = await w.person("Lena", { view: "own" });
    const team = await w.team([lena], "workspace");
    await w.project();
    return { people: { lena }, change: (tx) => tx.team.update({ where: { id: team }, data: { roleId: null } }) };
  },
  "somebody leaves a team": async () => {
    const [lena, mate] = [await w.person("Lena", { view: "team" }), await w.person("Mate", { view: "team" })];
    const team = await w.team([lena, mate]);
    await w.project([lena]);
    await w.project([mate]);
    return { people: { lena, mate }, change: (tx) => tx.teamMember.deleteMany({ where: { teamId: team, userId: mate } }) };
  },
  "a deleted team, with its grants": async () => {
    const lena = await w.person("Lena", { view: "own" });
    const team = await w.team([lena]);
    await w.grant({ team }, await w.project());
    return { people: { lena }, change: (tx) => tx.team.delete({ where: { id: team } }) };
  },
  "a member of a project, whose teammates saw it through them": async () => {
    const [lena, mate] = [await w.person("Lena", { view: "team" }), await w.person("Mate", { view: "own" })];
    await w.team([lena, mate]);
    const project = await w.project([mate]);
    return { people: { lena, mate }, change: (tx) => tx.projectMember.deleteMany({ where: { projectId: project } }) };
  },
  "a grant for all projects": async () => {
    const lena = await w.person("Lena", { view: "none" });
    await w.project();
    const grant = await w.grant({ user: lena }, null);
    return { people: { lena }, change: (tx) => tx.permission.delete({ where: { id: grant } }) };
  },
  "the access of a partner agency": async () => {
    const lena = await w.person("Lena", { view: "own" });
    const { grantId } = await w.agencyRole(lena, "workspace");
    await w.project();
    return { people: { lena }, change: (tx) => tx.companyAccessGrant.update({ where: { id: grantId }, data: { revokedAt: new Date() } }) };
  },
};

describe("the overview", () => {
  for (const [name, scene] of Object.entries(SCENES)) {
    it(name, async () => {
      const { people, change } = await scene();
      const request = { workspaceId: w.workspaceId, actorId: w.owner };
      const before = await seen(people);

      const refused = await changeAccess(prisma, request, change);
      if (!("error" in refused)) throw new Error("expected an overview");
      expect(await seen(people), "nothing has changed without the confirmation").toEqual(before);

      const saved = await changeAccess(prisma, { ...request, confirmed: refused.details.fingerprint }, change);
      expect("closed" in saved && saved.closed.people).toBe(refused.details.people.length);
      const after = await seen(people);

      const real = Object.entries(people).flatMap(([who, userId]) => {
        const closes = before[who]!.projects.filter((id) => !after[who]!.projects.includes(id)).sort();
        const lostTasks = before[who]!.tasks.filter((id) => !after[who]!.tasks.includes(id) && after[who]!.projects.length === 0);
        if (closes.length === 0 && lostTasks.length === 0) return [];
        return [{ userId, keeps: after[who]!.projects.length, closes, assignedTasksKept: after[who]!.tasks.length - before[who]!.tasks.length + lostTasks.length, assignedTasksClosed: lostTasks.length }];
      });
      expect(real.length).toBeGreaterThan(0);
      const shown = refused.details.people.map(({ name: _name, closesHidden: _hidden, ...entry }) => entry);
      expect(shown.sort((a, b) => a.userId.localeCompare(b.userId))).toEqual(real.sort((a, b) => a.userId.localeCompare(b.userId)));
    });
  }

  it("is not needed when nobody loses anything", async () => {
    const lena = await w.person("Lena", { view: "own" });
    const roleId = await roleOf(lena);
    await w.project();
    const saved = await changeAccess(prisma, { workspaceId: w.workspaceId, actorId: w.owner }, (tx) => setView(tx, roleId, "workspace"));
    expect(saved).toMatchObject({ closed: { people: 0, projects: 0 } });
  });

  it("leaves out an invited person who has no account yet", async () => {
    const lena = await w.person("Lena", { view: "workspace" });
    const roleId = await roleOf(lena);
    await w.project();
    await prisma.user.update({ where: { id: lena }, data: { clerkId: `placeholder_${lena}` } });
    const saved = await changeAccess(prisma, { workspaceId: w.workspaceId, actorId: w.owner }, (tx) => setView(tx, roleId, "own"));
    expect(saved).toMatchObject({ closed: { people: 0, projects: 0 } });
  });

  it("shows somebody who does not see every project a number instead of names", async () => {
    const lena = await w.person("Lena", { view: "workspace" });
    const admin = await w.person("Ada", { type: "ADMIN", view: "own" });
    const known = await w.project([admin], { name: "Known" });
    await w.project([], { name: "Secret" });
    const roleId = await roleOf(lena);
    const refused = await changeAccess(prisma, { workspaceId: w.workspaceId, actorId: admin }, (tx) => setView(tx, roleId, "own"));
    if (!("error" in refused)) throw new Error("expected an overview");
    expect(refused.details).toMatchObject({ projects: [{ id: known, name: "Known" }], hiddenProjects: 1, people: [{ closes: [known], closesHidden: 1 }] });
    expect(JSON.stringify(refused)).not.toContain("Secret");
  });

  it("two changes at once, each harmless alone, close nothing without a question", async () => {
    const lena = await w.person("Lena", { view: "workspace" });
    const teamId = await w.team([lena], "workspace");
    await w.project();
    const [own, ofTeam] = [await roleOf(lena), (await prisma.team.findUniqueOrThrow({ where: { id: teamId } })).roleId!];
    const slowly = (roleId: string) => async (tx: Tx) => {
      await setView(tx, roleId, "own");
      await new Promise((resolve) => setTimeout(resolve, 300));
    };
    const request = { workspaceId: w.workspaceId, actorId: w.owner };
    const results = await Promise.all([changeAccess(prisma, request, slowly(own)), changeAccess(prisma, request, slowly(ofTeam))]);
    expect(results.filter((result) => "error" in result)).toMatchObject([{ error: "ACCESS_LOSS", details: { people: [{ userId: lena }] } }]);
    expect(await getProjectAccess(prisma, lena, w.workspaceId)).toMatchObject({ all: true });
  });

  it("several changes at once wait for each other and all are saved", async () => {
    const roleIds = await Promise.all(Array.from({ length: 6 }, () => w.role("own")));
    const request = { workspaceId: w.workspaceId, actorId: w.owner };
    const results = await Promise.all(roleIds.map((roleId) => changeAccess(prisma, request, (tx) => setView(tx, roleId, "team"))));
    expect(results.filter((result) => "error" in result)).toEqual([]);
  });

  it("is shown again when something changed after it was shown", async () => {
    const lena = await w.person("Lena", { view: "workspace" });
    await w.project();
    const roleId = await roleOf(lena);
    const request = { workspaceId: w.workspaceId, actorId: w.owner };
    const first = await changeAccess(prisma, request, (tx) => setView(tx, roleId, "own"));
    if (!("error" in first)) throw new Error("expected an overview");
    await w.project();
    const second = await changeAccess(prisma, { ...request, confirmed: first.details.fingerprint }, (tx) => setView(tx, roleId, "own"));
    expect(second).toMatchObject({ error: "ACCESS_LOSS", details: { people: [{ userId: lena, keeps: 0 }] } });
    expect(await getProjectAccess(prisma, lena, w.workspaceId)).toMatchObject({ all: true });
  });
});
