/** Spec 086 FR-019: who sees a project and why agrees with the rule itself, and says no more than the asker may know. */
import { describe, expect, it } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { closedProjectWorld } from "../../../routes/__tests__/closed-project-world.js";
import { canOpen, getProjectAccess } from "../index.js";
import { listProjectPeople } from "../people.js";

async function peopleOf(projectId: string, viewerId: string) {
  const result = await listProjectPeople(prisma, projectId, viewerId);
  if ("error" in result) throw new Error(result.error);
  return result.data;
}
const brief = (people: Awaited<ReturnType<typeof peopleOf>>) =>
  Object.fromEntries(people.map((person) => [person.name, [person.sees, person.because.join("+"), person.canBeAssigned]]));

describe("the people of a project", () => {
  it("says what each person sees and why", async () => {
    const w = await closedProjectWorld();
    await prisma.permission.create({
      data: { workspaceId: w.workspaceId, subjectType: "USER", subjectId: w.nils.id, resourceType: "PROJECT", resourceId: w.b.projectId, level: "VIEW", grantedBy: w.olaf.id },
    });
    expect(brief(await peopleOf(w.a.projectId, w.olaf.id))).toEqual({
      Olaf: ["project", "owner+member+role+grant", true],
      Lena: ["project", "member", true],
      Tarek: ["project", "role", true],
      Gina: ["project", "member", true],
      Nils: ["nothing", "", false],
    });
    expect(brief(await peopleOf(w.b.projectId, w.olaf.id))).toEqual({
      Olaf: ["project", "owner+member+role+grant", true],
      Lena: ["assigned_tasks_only", "", true],
      Tarek: ["project", "role", true],
      Gina: ["assigned_tasks_only", "", true],
      Nils: ["project", "grant", false],
    });
    await prisma.workspaceRole.update({ where: { id: w.lena.roleId }, data: { capabilities: { view_projects: "team" } } });
    expect(brief(await peopleOf(w.c.projectId, w.olaf.id))["Lena"]).toEqual(["project", "team", true]);
  });

  it("agrees with the daily rule for everybody and every project", async () => {
    const w = await closedProjectWorld();
    for (const projectId of [w.a.projectId, w.b.projectId, w.c.projectId]) {
      for (const person of await peopleOf(projectId, w.olaf.id)) {
        const access = await getProjectAccess(prisma, person.userId, w.workspaceId);
        expect([person.name, person.sees === "project"]).toEqual([person.name, canOpen(access, { projectId })]);
      }
    }
  });

  it("shows a guest the people of their projects and whom they can ask, without addresses", async () => {
    const w = await closedProjectWorld();
    const role = { id: (await prisma.workspaceMember.findFirstOrThrow({ where: { userId: w.gina.id, workspaceId: w.workspaceId } })).roleId! };
    await prisma.workspaceRole.update({ where: role, data: { capabilities: { view_projects: "own", view_members: true } } });
    const people = await peopleOf(w.a.projectId, w.gina.id);
    expect(people.map((person) => [person.name, person.email])).toEqual([
      ["Gina", w.gina.email],
      ["Lena", ""],
      ["Nils", ""],
      ["Olaf", ""],
    ]);
  });

  it("answers a closed project like a missing one, and emails only with the right to see members", async () => {
    const w = await closedProjectWorld();
    const missing = await listProjectPeople(prisma, "no-such-project", w.lena.id);
    expect(await listProjectPeople(prisma, w.b.projectId, w.lena.id)).toEqual(missing);
    expect(missing).toMatchObject({ error: "NOT_FOUND" });

    const role = { where: { id: w.lena.roleId } };
    await prisma.workspaceRole.update({ ...role, data: { capabilities: { view_projects: "own", view_members: true } } });
    expect((await peopleOf(w.a.projectId, w.lena.id)).every((person) => person.email !== undefined)).toBe(true);
    await prisma.workspaceRole.update({ ...role, data: { capabilities: { view_projects: "own", view_members: false } } });
    expect(JSON.stringify(await peopleOf(w.a.projectId, w.lena.id))).not.toContain("@");
  });
});
