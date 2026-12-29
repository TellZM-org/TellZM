import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { accessWorld, type AccessWorld } from "../project-access/__tests__/world.js";
import { createSection, listSections, updateSection } from "../section.service.js";
import { createProject, updateProject } from "../project.service.js";
import { createTimeEntry, deleteTimeEntry, getTaskTimeEntries } from "../time-tracking.service.js";
import { getColumns, saveUserColumns } from "../view-config.service.js";
import { createView, listViews, updateView } from "../project-view.service.js";

// The parts of a project ask the one rule (spec 086, T013): a closed project's parts answer like missing ones.

let w: AccessWorld;
let lena: string;
let gina: string;
let mine: string;
let closed: string;
beforeEach(async () => {
  w = await accessWorld();
  lena = await w.person("Lena", { view: "own", rights: { manage_sections: "workspace", edit_projects: "workspace" } });
  gina = await w.person("Gina", { type: "GUEST", view: "own" });
  mine = await w.project([lena, gina]);
  closed = await w.project([w.owner]);
});
const missing = (thing: string) => ({ error: "NOT_FOUND", message: `${thing} not found` });

describe("a team of another workspace", () => {
  it("gets no project and no section, and nothing is written", async () => {
    const other = await accessWorld();
    const teamId = await other.team([other.owner]);
    const projects = await prisma.project.count();

    expect(await createProject(prisma, w.workspaceId, w.owner, { name: "New", teamId })).toEqual(missing("Team"));
    expect(await prisma.project.count()).toBe(projects);
    expect(await updateProject(prisma, mine, w.owner, { teamId })).toEqual(missing("Team"));
    expect(await createSection(prisma, mine, w.owner, { name: "New", teamId })).toEqual(missing("Team"));
    const section = await prisma.section.create({ data: { projectId: mine, name: "S", sortOrder: 0 } });
    expect(await updateSection(prisma, section.id, w.owner, { teamId })).toEqual(missing("Team"));
    expect(await prisma.section.count({ where: { teamId } })).toBe(0);
  });
});

describe("sections", () => {
  const section = (projectId: string) => prisma.section.create({ data: { projectId, name: "S", sortOrder: 0 } });

  it("of a closed project are missing", async () => {
    const there = await section(closed);
    expect(await listSections(prisma, closed, lena)).toEqual(missing("Project"));
    expect(await createSection(prisma, closed, lena, { name: "New" })).toEqual(missing("Project"));
    expect(await updateSection(prisma, there.id, lena, { name: "New" })).toEqual(missing("Section"));
    expect(await updateSection(prisma, "invented", lena, { name: "New" })).toEqual(missing("Section"));
  });

  it("have their parent in the same project", async () => {
    const [here, there] = [await section(mine), await section(closed)];
    expect(await createSection(prisma, mine, lena, { name: "New", parentSectionId: there.id })).toEqual(missing("Section"));
    expect(await updateSection(prisma, here.id, lena, { parentSectionId: there.id })).toEqual(missing("Section"));
    expect(await updateSection(prisma, here.id, lena, { parentSectionId: here.id })).toEqual(missing("Section"));
    const child = await createSection(prisma, mine, lena, { name: "New", parentSectionId: here.id });
    expect(child).toMatchObject({ data: { parentSectionId: here.id } });
  });

  it("a guest reads and does not change", async () => {
    expect(await listSections(prisma, mine, gina)).toMatchObject({ data: [] });
    expect(await createSection(prisma, mine, gina, { name: "New" })).toMatchObject({ error: "FORBIDDEN" });
  });
});

describe("time entries", () => {
  it("follow the task, also when one's own is deleted", async () => {
    const taskId = await w.task(closed, { assigneeId: lena });
    const entry = await createTimeEntry(prisma, taskId, lena, { duration: 5 });
    if (!("data" in entry)) throw new Error("no entry");
    await prisma.task.update({ where: { id: taskId }, data: { assigneeId: null } });
    expect(await getTaskTimeEntries(prisma, taskId, lena)).toEqual(missing("Task"));
    expect(await deleteTimeEntry(prisma, entry.data.id, lena)).toEqual(missing("Time entry"));
    await prisma.task.update({ where: { id: taskId }, data: { assigneeId: lena } });
    await prisma.workspaceMember.updateMany({ where: { userId: lena }, data: { isActive: false } });
    expect(await deleteTimeEntry(prisma, entry.data.id, lena)).toEqual(missing("Time entry"));
    expect(await prisma.timeEntry.count()).toBe(1);
  });
});

describe("views", () => {
  it("of a closed project are missing, with their columns", async () => {
    const made = await createView(prisma, closed, w.owner, { name: "Board", type: "BOARD", config: {}, isDefault: false, sortOrder: 0 });
    if (!made.data) throw new Error("no view");
    expect(await listViews(prisma, closed, lena)).toEqual(missing("Project"));
    expect(await updateView(prisma, made.data.id, lena, { name: "New" })).toEqual(missing("View"));
    expect(await getColumns(prisma, made.data.id, lena)).toEqual(missing("View"));
    expect(await saveUserColumns(prisma, made.data.id, lena, { columns: [] })).toEqual(missing("View"));
  });
});
