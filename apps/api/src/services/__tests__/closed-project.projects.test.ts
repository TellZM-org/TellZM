import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_PMO_SECTIONS } from "@axon/shared-types";
import { prisma } from "../../__tests__/setup.js";
import { closedProjectWorld, type ClosedProjectWorld } from "../../routes/__tests__/closed-project-world.js";
import { getProjectDocument, replaceProjectDocument, setProjectDocumentSection } from "../project-document.service.js";
import { getChildLinks } from "../project-link.service.js";
import { listProjectMembers, listProjects, listSpaceProjects, setProjectSpace } from "../project.service.js";
import { listSections } from "../section.service.js";
import { instantiateTemplate } from "../template-instantiation.service.js";

// Lists of projects, and the parts of a project that stand in its own row (spec 086).

vi.mock("../workflow/events.js", () => ({ publishWorkflowEvents: vi.fn(async () => ({ enqueued: 0, chainStopped: [] })) }));

let w: ClosedProjectWorld;
let lena: string;
beforeEach(async () => {
  w = await closedProjectWorld();
  lena = w.lena.id;
});
const missing = { error: "NOT_FOUND", message: "Project not found" };
const namesOf = (result: Awaited<ReturnType<typeof listProjects>>) => ("error" in result ? result : result.data.map((project) => project.name).sort());

describe("lists of projects", () => {
  it("have the open ones only, whatever is asked for", async () => {
    const names = async (userId: string, options = {}) => namesOf(await listProjects(prisma, w.workspaceId, userId, options));
    expect(await names(lena)).toEqual(["ZZOPEN"]);
    expect(await names(lena, { memberId: w.olaf.id })).toEqual(["ZZOPEN"]);
    expect(await names(lena, { search: "zzb" })).toEqual([]);
    expect(await names(w.nils.id, { memberId: w.nils.id })).toEqual([]);
    expect(await names(w.tarek.id)).toEqual(["ZZBUDGET", "ZZCLOSED team", "ZZOPEN"]);
  });

  it("the projects of a space and those below a project, too", async () => {
    expect((await listSpaceProjects(prisma, w.spaceId, w.workspaceId, lena)).data.map((project) => project.name)).toEqual(["ZZOPEN"]);
    expect((await listSpaceProjects(prisma, w.spaceId, w.workspaceId, w.olaf.id)).data).toHaveLength(3);
    const a = { id: w.a.projectId, workspaceId: w.workspaceId };
    expect((await getChildLinks(prisma, a, lena)).data).toEqual([]);
    expect((await getChildLinks(prisma, a, w.tarek.id)).data).toMatchObject([{ child: { name: "ZZCLOSED team" } }]);
  });

  it("a closed project is not put into a space or taken out of one", async () => {
    const answer = { error: "NOT_FOUND", message: "Project not found in this workspace" };
    expect(await setProjectSpace(prisma, w.c.projectId, w.workspaceId, null, lena)).toEqual(answer);
    expect(await setProjectSpace(prisma, "invented", w.workspaceId, null, lena)).toEqual(answer);
    expect(await setProjectSpace(prisma, w.a.projectId, w.workspaceId, null, lena)).toMatchObject({ data: { spaceId: null } });
  });
});

describe("the document of a project", () => {
  const text = [{ key: "scope", title: "Scope", content: "ZZOPEN scope" }];

  it("has the standard sections until somebody writes it", async () => {
    expect(await getProjectDocument(prisma, w.a.projectId, lena)).toMatchObject({ data: { projectName: "ZZOPEN", sections: DEFAULT_PMO_SECTIONS } });
    const one = await setProjectDocumentSection(prisma, w.a.projectId, lena, { key: "scope", content: "ZZOPEN scope" });
    expect(one).toMatchObject({ data: { created: false } });
    const more = await setProjectDocumentSection(prisma, w.a.projectId, lena, { key: "legal", content: "None" });
    expect(more).toMatchObject({ data: { created: true } });
    const saved = await getProjectDocument(prisma, w.a.projectId, lena);
    if ("error" in saved) throw new Error(saved.message);
    expect(saved.data.sections).toHaveLength(DEFAULT_PMO_SECTIONS.length + 1);
    expect(saved.data.sections.find((section) => section.key === "scope")).toEqual({ ...DEFAULT_PMO_SECTIONS[2], content: "ZZOPEN scope" });
  });

  it("of a closed, deleted or invented project is missing; a guest reads and does not write", async () => {
    for (const [projectId, userId] of [[w.b.projectId, lena], [w.deletedProjectId, w.olaf.id], ["invented", w.olaf.id]] as const) {
      expect(await getProjectDocument(prisma, projectId, userId)).toEqual(missing);
      expect(await replaceProjectDocument(prisma, projectId, userId, text)).toEqual(missing);
      expect(await setProjectDocumentSection(prisma, projectId, userId, { key: "scope", content: "" })).toEqual(missing);
    }
    expect(await getProjectDocument(prisma, w.a.projectId, w.gina.id)).toHaveProperty("data");
    expect(await replaceProjectDocument(prisma, w.a.projectId, w.gina.id, text)).toMatchObject({ error: "FORBIDDEN" });
  });
});

it("the members of a closed project are not listed", async () => {
  expect(await listProjectMembers(prisma, w.c.projectId, lena)).toEqual(missing);
  const listed = await listProjectMembers(prisma, w.a.projectId, lena);
  if ("error" in listed) throw new Error(listed.message);
  expect(listed.data.map((member) => member.user.name).sort()).toEqual(["Gina", "Lena", "Nils", "Olaf"]);
});

it("sections in the bin are not in the list", async () => {
  await prisma.section.create({ data: { projectId: w.a.projectId, name: "ZZOPEN old", deletedAt: new Date() } });
  expect(await listSections(prisma, w.a.projectId, lena)).toMatchObject({ data: [{ name: "ZZOPEN section" }] });
});

it("a template that hands out its tasks leaves out people whose role shows no projects", async () => {
  const tasks = Array.from({ length: 60 }, (_, n) => ({ key: `t${n}`, title: `Task ${n}`, sortOrder: n }));
  const template = await prisma.template.create({
    data: { workspaceId: w.workspaceId, name: "Plan", structure: { sections: [{ key: "s", name: "Work", sortOrder: 0, tasks }] }, variables: [] },
  });
  const made = await instantiateTemplate(prisma, template.id, w.olaf.id, {
    workspaceId: w.workspaceId, variables: {}, componentChoices: {}, assignRandomly: true,
  });
  if ("error" in made) throw new Error(made.message);
  const people = await prisma.task.groupBy({ by: ["assigneeId"], where: { projectId: made.data.rootProject.id } });
  const assignees = people.map((row) => row.assigneeId);
  expect(assignees).toContain(w.lena.id);
  expect(assignees).not.toContain(w.nils.id);
});
