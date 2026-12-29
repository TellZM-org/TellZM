/** Spec 086, T023: the bin shows and restores what lies in projects open to the person, and changes nothing for guests. */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import deletedItemsRoute from "../deleted-items.route.js";
import { buildAuthzApp, setActingUser, teardownAuthzHarness } from "./authz-harness.js";
import { closedProjectWorld, type ClosedProjectWorld, type ProjectThings } from "./closed-project-world.js";

let w: ClosedProjectWorld;
let app: FastifyInstance;
type Person = ClosedProjectWorld["lena"];

beforeEach(async () => {
  w = await closedProjectWorld();
  app = await buildAuthzApp([deletedItemsRoute]);
  return () => app.close();
});
afterAll(teardownAuthzHarness);

/** Everything of a project that can lie in the bin, by the name the restore route wants. */
const PARTS: Record<string, (things: ProjectThings) => string> = {
  Task: (t) => t.deletedTaskId,
  Section: (t) => t.sectionId,
  Comment: (t) => t.commentId,
  ChecklistItem: (t) => t.itemId,
  Attachment: (t) => t.fileId,
  Page: (t) => t.pageId,
};

/** `by` has deleted the parts of the project, and could open it at that time. */
async function throwAway(things: ProjectThings, by: Person): Promise<void> {
  const data = { deletedAt: new Date(), deletedById: by.id };
  await prisma.task.update({ where: { id: things.deletedTaskId }, data });
  await prisma.section.update({ where: { id: things.sectionId }, data });
  await prisma.comment.update({ where: { id: things.commentId }, data });
  await prisma.checklistItem.update({ where: { id: things.itemId }, data });
  await prisma.attachment.update({ where: { id: things.fileId }, data });
  await prisma.page.updateMany({ where: { id: { in: [things.pageId, things.subPageId] } }, data });
}

async function restore(person: Person, entityType: string, id: string) {
  setActingUser(person);
  const res = await app.inject({ method: "POST", url: `/deleted-items/${id}/restore`, payload: { entityType } });
  return [res.statusCode, res.json<unknown>()] as const;
}

async function list(person: Person, url: string) {
  setActingUser(person);
  const res = await app.inject({ method: "GET", url });
  expect(res.statusCode, res.body).toBe(200);
  const { items, total } = res.json<{ data: { items: { title: string; parentInfo?: { title: string } }[]; total: number } }>().data;
  return { titles: items.map((item) => item.title).sort(), parents: items.flatMap((item) => item.parentInfo?.title ?? []), total };
}

describe("the lists", () => {
  it("hold open projects, also deleted ones, and the tasks and pages in them", async () => {
    for (const things of [w.a, w.b, w.c]) await throwAway(things, w.lena);
    await prisma.project.updateMany({ where: { id: { in: [w.a.projectId, w.b.projectId] } }, data: { deletedAt: new Date(), deletedById: w.lena.id } });
    const open = { titles: ["ZZOPEN", "ZZOPEN deleted task", "ZZOPEN page"], parents: ["ZZOPEN"], total: 3 };
    expect(await list(w.lena, "/deleted-items")).toEqual(open);

    // Admin, but with a role that shows own projects only.
    await prisma.workspaceMember.updateMany({ where: { userId: w.lena.id }, data: { role: "ADMIN" } });
    const ofWorkspace = `/workspaces/${w.workspaceId}/deleted-items`;
    expect(await list(w.lena, ofWorkspace)).toEqual(open);
    expect((await list(w.olaf, ofWorkspace)).total).toBe(9);
  });
});

describe("restoring", () => {
  it("something of a closed project answers like an invented id, also for the person who deleted it", async () => {
    await throwAway(w.b, w.lena);
    await prisma.project.update({ where: { id: w.deletedProjectId }, data: { deletedById: w.lena.id } });
    for (const [type, id] of Object.entries(PARTS)) {
      const invented = await restore(w.lena, type, "clinvented0000");
      expect(invented[0], type).toBe(404);
      expect(await restore(w.lena, type, id(w.b)), type).toEqual(invented);
    }
    expect((await restore(w.lena, "Project", w.deletedProjectId))[0]).toBe(404);
    // Assigned, but its project is closed: the bin does not show it either.
    await prisma.task.update({ where: { id: w.assignedId }, data: { deletedAt: new Date(), deletedById: w.lena.id } });
    expect((await restore(w.lena, "Task", w.assignedId))[0]).toBe(404);
    expect(await prisma.checklistItem.count({ where: { id: w.b.itemId, deletedAt: null } })).toBe(0);

    for (const [type, id] of Object.entries(PARTS)) expect((await restore(w.olaf, type, id(w.b)))[0], type).toBe(200);
    expect((await restore(w.olaf, "Project", w.deletedProjectId))[0]).toBe(200);
  });

  it("is for the person who deleted it and for whoever looks after the bin, and never for guests", async () => {
    const { capabilities } = await prisma.workspaceRole.findUniqueOrThrow({ where: { id: w.lena.roleId } });
    await prisma.workspaceRole.update({ where: { id: w.lena.roleId }, data: { capabilities: { ...(capabilities as object), manage_deleted_items: "none" } } });
    await throwAway(w.a, w.gina);
    for (const [type, id] of Object.entries(PARTS)) {
      expect((await restore(w.gina, type, id(w.a)))[0], type).toBe(403);
      expect((await restore(w.lena, type, id(w.a)))[0], type).toBe(403);
    }
    await throwAway(w.a, w.lena);
    // Whoever deletes a page may edit it.
    await prisma.pagePermission.create({ data: { pageId: w.a.pageId, subjectType: "user", subjectId: w.lena.id, level: "edit", grantedById: w.olaf.id } });
    for (const [type, id] of Object.entries(PARTS)) expect((await restore(w.lena, type, id(w.a)))[0], type).toBe(200);
    // Not in the bin any more.
    for (const [type, id] of Object.entries(PARTS)) expect((await restore(w.lena, type, id(w.a)))[0], type).toBe(404);
  });

  it("a section brings back the tasks deleted with it", async () => {
    const data = { deletedAt: new Date(Date.now() - 60_000), deletedById: w.lena.id };
    await prisma.task.update({ where: { id: w.a.taskId }, data: { ...data, sectionId: w.a.sectionId } });
    await prisma.section.update({ where: { id: w.a.sectionId }, data });
    expect((await restore(w.lena, "Section", w.a.sectionId))[0]).toBe(200);
    expect(await prisma.task.count({ where: { id: w.a.taskId, deletedAt: null } })).toBe(1);
  });
});
