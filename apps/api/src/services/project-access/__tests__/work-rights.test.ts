/** Spec 088, group 6: who may change tasks, projects and sections (contracts/task-rights.md). */
import { beforeEach, describe, expect, it } from "vitest";
import { WORK_RIGHTS, mayWork, refusalText, workScopesOf, type WorkPerson } from "@axon/shared-types";
import { prisma } from "../../../__tests__/setup.js";
import { getWorkPerson, openProject, openTask, openTasks, type ProjectPurpose, type TaskPurpose } from "../access.js";
import { accessWorld, type AccessWorld, type Rights } from "./world.js";

const person = (over: Partial<WorkPerson>): WorkPerson => ({
  userId: "me",
  isWorkspaceOwner: false,
  scopes: workScopesOf(null),
  teammates: new Set(["mate"]),
  ...over,
});

describe("the rule", () => {
  const editing = (scope: string, belongsTo: (string | null)[]) => mayWork(person({ scopes: workScopesOf({ edit_tasks: scope }) }), "edit_tasks", belongsTo);

  it.each([
    ["none", [false, false, false]],
    ["own", [true, false, false]],
    ["team", [true, true, false]],
    ["workspace", [true, true, true]],
  ])("%s", (scope, [mine, mates, others]) => {
    expect([editing(scope, ["me"]), editing(scope, ["mate"]), editing(scope, ["other"])]).toEqual([mine, mates, others]);
  });

  it("is enough when one of several people counts, and nobody is nobody", () => {
    expect(editing("own", ["other", "me"])).toBe(true);
    expect(editing("team", [null])).toBe(false);
    expect(editing("own", [])).toBe(false);
  });

  it("reads yes and no, and takes an unknown value for no right", () => {
    expect(workScopesOf({ create_tasks: true, edit_tasks: false, delete_tasks: "all", manage_sections: null })).toEqual({
      create_tasks: "workspace", edit_tasks: "none", delete_tasks: "none", edit_projects: "none", delete_projects: "none", manage_sections: "none",
    });
  });

  it("always lets the owner of the workspace", () => {
    for (const right of WORK_RIGHTS) expect(mayWork(person({ isWorkspaceOwner: true }), right, [])).toBe(true);
  });

  it("says why in plain words", () => {
    for (const right of WORK_RIGHTS) for (const scope of ["none", "own", "team"] as const) expect(refusalText(right, scope)).toMatch(/^Your role .*\.$/);
  });
});

let w: AccessWorld;
beforeEach(async () => {
  w = await accessWorld();
});

const member = (name: string, rights: Rights = {}) => w.person(name, { view: "workspace", rights });
const mayTask = async (userId: string, taskId: string, purpose: TaskPurpose) => {
  const one = await openTask(prisma, taskId, userId, purpose);
  // Many at once say the same.
  const many = (await openTasks(prisma, [taskId], userId, purpose)).get(taskId)!;
  expect("error" in many ? many : "yes").toEqual("error" in one ? one : "yes");
  return "error" in one ? (one.missing ?? one.error) : "yes";
};
const mayProject = async (userId: string, projectId: string, purpose: ProjectPurpose) => {
  const opened = await openProject(prisma, projectId, userId, purpose);
  return "error" in opened ? (opened.missing ?? opened.error) : "yes";
};

describe("tasks", () => {
  it("edits with 'own' what one made, is assigned to, or lies below that", async () => {
    const mia = await member("Mia", { edit_tasks: "own" });
    const p = await w.project();
    const assigned = await w.task(p, { assigneeId: mia });
    const step = await w.task(p, { parentTaskId: await w.task(p, { parentTaskId: assigned }) });
    expect(await mayTask(mia, await w.task(p, { creatorId: mia }), "edit_tasks")).toBe("yes");
    expect(await mayTask(mia, assigned, "edit_tasks")).toBe("yes");
    expect(await mayTask(mia, step, "edit_tasks")).toBe("yes");
    expect(await mayTask(mia, await w.task(p), "edit_tasks")).toBe("edit_tasks");
  });

  it("deletes by the creator only, not by the assignment", async () => {
    const mia = await member("Mia", { delete_tasks: "own" });
    const p = await w.project();
    expect(await mayTask(mia, await w.task(p, { assigneeId: mia }), "delete_tasks")).toBe("delete_tasks");
    expect(await mayTask(mia, await w.task(p, { creatorId: mia }), "delete_tasks")).toBe("yes");
  });

  it("adds teammates with 'team', and only active ones", async () => {
    const [mia, tom, gone, other] = [
      await member("Mia", { edit_tasks: "team" }), await member("Tom"), await w.person("Gone", { view: "workspace", isActive: false }), await member("Other"),
    ];
    await w.team([mia, tom, gone]);
    const p = await w.project();
    expect(await mayTask(mia, await w.task(p, { creatorId: tom }), "edit_tasks")).toBe("yes");
    expect(await mayTask(mia, await w.task(p, { assigneeId: tom }), "edit_tasks")).toBe("yes");
    expect(await mayTask(mia, await w.task(p, { creatorId: gone }), "edit_tasks")).toBe("edit_tasks");
    expect(await mayTask(mia, await w.task(p, { creatorId: other }), "edit_tasks")).toBe("edit_tasks");
  });

  it("counts the role of a team, although the own role sees everything", async () => {
    const mia = await member("Mia", { edit_tasks: "none" });
    const task = await w.task(await w.project());
    expect(await mayTask(mia, task, "edit_tasks")).toBe("edit_tasks");
    await w.team([mia], "none", { edit_tasks: "workspace" });
    expect(await mayTask(mia, task, "edit_tasks")).toBe("yes");
    expect((await getWorkPerson(prisma, mia, w.workspaceId, "edit_tasks"))?.scopes.edit_tasks).toBe("workspace");
  });

  it("lets everybody read and take part, whatever the rights are", async () => {
    const mia = await member("Mia");
    const task = await w.task(await w.project());
    expect(await mayTask(mia, task, "read")).toBe("yes");
    expect(await mayTask(mia, task, "take_part")).toBe("yes");
    for (const right of ["create_tasks", "edit_tasks", "delete_tasks"] as const) expect(await mayTask(mia, task, right)).toBe(right);
  });

  it("never opens a closed project, and never tells that a right is missing there", async () => {
    const lena = await w.person("Lena", { view: "own", rights: { edit_tasks: "workspace", delete_tasks: "workspace" } });
    const task = await w.task(await w.project());
    expect(await mayTask(lena, task, "edit_tasks")).toBe("NOT_FOUND");
    const nils = await w.person("Nils", { view: "own", rights: { edit_tasks: "none" } });
    expect(await mayTask(nils, task, "edit_tasks")).toBe("NOT_FOUND");
  });

  it("lets an assigned task of a closed project be edited, with everything below it", async () => {
    const lena = await w.person("Lena", { view: "own", rights: { edit_tasks: "own" } });
    const p = await w.project();
    const mine = await w.task(p, { assigneeId: lena });
    expect(await mayTask(lena, mine, "edit_tasks")).toBe("yes");
    expect(await mayTask(lena, await w.task(p, { parentTaskId: mine }), "edit_tasks")).toBe("yes");
  });

  it("refuses guests, also when a team gives them the right", async () => {
    const gina = await w.person("Gina", { type: "GUEST", view: "own", rights: { edit_tasks: "workspace" } });
    const p = await w.project([gina]);
    await w.team([gina], "workspace", { edit_tasks: "workspace" });
    expect(await mayTask(gina, await w.task(p, { assigneeId: gina }), "edit_tasks")).toBe("FORBIDDEN");
    expect(await mayTask(gina, await w.task(p), "take_part")).toBe("FORBIDDEN");
    expect(await getWorkPerson(prisma, gina, w.workspaceId, "edit_tasks")).toBeNull();
  });

  it("gives the owner of the workspace every right, whatever is stored", async () => {
    const task = await w.task(await w.project(), { creatorId: await member("Mia") });
    expect(await mayTask(w.owner, task, "delete_tasks")).toBe("yes");
  });
});

describe("projects and sections", () => {
  it.each(["edit_projects", "delete_projects", "manage_sections"] as const)("%s reaches own projects and those of the team", async (right) => {
    const own = await member("Own", { [right]: "own" });
    const team = await member("Team", { [right]: "team" });
    const mate = await member("Mate");
    await w.team([team, mate]);
    const [mine, mates, others] = [await w.project([], { ownerId: own }), await w.project([], { ownerId: mate }), await w.project([own, team])];
    expect([await mayProject(own, mine, right), await mayProject(own, others, right)]).toEqual(["yes", right]);
    expect([await mayProject(team, mates, right), await mayProject(team, others, right)]).toEqual(["yes", right]);
    expect(await mayProject(mate, mates, right)).toBe(right);
  });

  it("adds a task with the right to do so", async () => {
    const p = await w.project();
    expect(await mayProject(await member("Mia", { create_tasks: true }), p, "create_tasks")).toBe("yes");
    expect(await mayProject(await member("Max", { create_tasks: false }), p, "create_tasks")).toBe("create_tasks");
  });

  it("uses the standard role of the type for a member without a role record", async () => {
    const mia = await w.person("Mia");
    expect(await mayProject(mia, await w.project([mia]), "create_tasks")).toBe("yes");
  });
});
