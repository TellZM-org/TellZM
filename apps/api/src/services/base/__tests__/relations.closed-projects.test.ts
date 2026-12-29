import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { closedProjectWorld, type ClosedProjectWorld } from "../../../routes/__tests__/closed-project-world.js";
import { createCrossEntityLink, listLinksByEntity, listLinksByRecord } from "../cross-entity.service.js";
import { linkEntry, listEntryLinks } from "../../space/space-entry-link.service.js";

// Relations of a record and links of a space entry: a closed end keeps its place in the list and shows nothing.
let w: ClosedProjectWorld;
beforeEach(async () => {
  w = await closedProjectWorld();
});

describe("relations between records and projects", () => {
  it("hides closed and deleted ends and keeps the relation in the list", async () => {
    for (const [entityType, entityId] of [["project", w.deletedProjectId], ["task", w.assignedId]] as const) {
      await prisma.crossEntityLink.create({ data: { recordId: w.recordId, fieldId: w.linkFieldId, entityType, entityId, metadata: { note: "ZZTASK" } } });
    }
    const forLena = await listLinksByRecord(prisma, w.lena.id, w.recordId, w.linkFieldId);
    if ("error" in forLena) throw new Error(forLena.message);

    // Three projects with a relation to the project and one to a task, the deleted project, the assigned task.
    expect(forLena.data).toHaveLength(8);
    const open = forLena.data.flatMap(({ entity }) => ("name" in entity ? [entity.name] : [])).sort();
    expect(open).toEqual(["ZZOPEN", "ZZOPEN task", "ZZTASK"]);
    const closed = forLena.data.filter(({ entity }) => "closed" in entity);
    expect(closed).toHaveLength(5);
    expect(closed.every(({ link }) => link.entityId === null && link.metadata === null)).toBe(true);
    expect(JSON.stringify(closed)).not.toMatch(/ZZ/);

    const forOlaf = await listLinksByRecord(prisma, w.olaf.id, w.recordId, w.linkFieldId);
    if ("error" in forOlaf) throw new Error(forOlaf.message);
    expect(forOlaf.data.filter(({ entity }) => "closed" in entity).map(({ link }) => link.entityType)).toEqual(["project"]);
  });

  it("answers for a closed project as for a missing one", async () => {
    const ask = (entityId: string) => listLinksByEntity(prisma, w.lena.id, "project", entityId, w.workspaceId);
    expect(await ask(w.a.projectId)).toMatchObject({ data: [{ record: { displayName: "Entry" } }] });
    expect(await ask(w.b.projectId)).toEqual({ error: "NOT_FOUND", message: "Not found" });
    expect(await ask(w.b.projectId)).toEqual(await ask("no-such-project"));
  });

  it("makes a relation to open things only", async () => {
    const field = await prisma.baseField.create({ data: { tableId: w.tableId, name: "Project", type: "relation", config: {}, position: 2 } });
    const { id: spaceId } = await prisma.space.findFirstOrThrow({ where: { tableId: w.tableId } });
    await prisma.spaceRole.create({ data: { spaceId, subjectType: "user", subjectId: w.lena.id, role: "manager" } });
    const link = (entityType: string, entityId: string) =>
      createCrossEntityLink(prisma, w.lena.id, { recordId: w.recordId, fieldId: field.id, entityType, entityId });
    const missing = { error: "NOT_FOUND", message: "Not found" };
    expect(await link("project", w.b.projectId)).toEqual(missing);
    expect(await link("section", w.b.sectionId)).toEqual(missing);
    expect(await link("task", w.b.taskId)).toEqual(missing);
    expect(await link("task", "no-such-task")).toEqual(missing);
    expect(await prisma.crossEntityLink.count({ where: { fieldId: field.id } })).toBe(0);

    expect(await link("section", w.a.sectionId)).toHaveProperty("data");
    expect(await link("task", w.assignedId)).toHaveProperty("data");
  });
});

describe("links of a space entry", () => {
  it("hides closed targets, and links to open ones only", async () => {
    const links = await listEntryLinks(prisma, w.lena.id, w.workspaceId, w.recordId);
    expect(links.map((link) => link.targetId).filter((id) => id !== null)).toEqual([w.a.taskId]);
    expect(links.filter((link) => "closed" in link)).toHaveLength(2);

    const link = (type: string, id: string) => linkEntry(prisma, w.lena.id, w.workspaceId, w.recordId, { type, id });
    expect(await link("page", w.b.pageId)).toEqual({ error: "NOT_FOUND", message: "Not found" });
    expect(await link("page", w.a.pageId)).toMatchObject({ data: { targetId: w.a.pageId } });
    expect(await link("entry", w.recordId)).toMatchObject({ data: { targetId: w.recordId } });
  });
});
