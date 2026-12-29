/**
 * What each space role may do, for every way into a space: the space routes and
 * the table routes that reach the same rows (an entry is a record).
 *
 * One row per write with the lowest role it needs. Every lower role must be
 * refused with 403 and leave the data as it was; the role itself must pass.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../__tests__/setup.js";
import { buildAuthzApp, expectRefused, grantCapability, seedTwoWorkspaces, setActingUser, teardownAuthzHarness } from "./authz-harness.js";
import type { TwoWorkspaceWorld } from "./authz-harness.js";
import spacesRoute from "../spaces.route.js";
import baseRecordsRoute from "../base-records.route.js";
import baseFieldsRoute from "../base-fields.route.js";
import baseTablesRoute from "../base-tables.route.js";
import crossEntityRoute from "../cross-entity.route.js";
import { createProject } from "../../services/project.service.js";
import { removeWorkspaceMember } from "../../services/workspace.service.js";

type Standing = "none" | "viewer" | "contributor" | "manager";
const STANDINGS: Standing[] = ["none", "viewer", "contributor", "manager"];

type Seed = {
  spaceId: string;
  tableId: string;
  nameFieldId: string;
  assigneeFieldId: string;
  entryId: string;
  otherEntryId: string;
  tagId: string;
  linkId: string;
  pinId: string;
  roleId: string;
  contentTypeId: string;
  projectId: string;
  linkedProjectId: string;
  workspaceId: string;
};

let world: TwoWorkspaceWorld;
let app: FastifyInstance;
let seed: Seed;

async function seedSpace(): Promise<Seed> {
  const workspaceId = world.a.workspace.id;
  const ownerId = world.a.owner.id;
  const table = await prisma.baseTable.create({ data: { workspaceId, name: "Ideas", createdById: ownerId } });
  const name = await prisma.baseField.create({
    data: { tableId: table.id, name: "Name", type: "text", config: { type: "text" }, position: 0, isPrimary: true },
  });
  const assignee = await prisma.baseField.create({
    data: { tableId: table.id, name: "Assignee", type: "user", config: { type: "user" }, position: 1 },
  });
  await prisma.baseTable.update({ where: { id: table.id }, data: { primaryFieldId: name.id } });
  const space = await prisma.space.create({
    data: { workspaceId, tableId: table.id, name: "Ideas", slug: `ideas-${table.id}`, createdById: ownerId },
  });
  const entryData = { tableId: table.id, createdById: ownerId, values: { [name.id]: "First" } as Prisma.InputJsonValue };
  const entry = await prisma.baseRecord.create({ data: entryData });
  const other = await prisma.baseRecord.create({ data: entryData });
  const tag = await prisma.spaceTag.create({ data: { spaceId: space.id, name: "Later" } });
  const link = await prisma.spaceEntryLink.create({ data: { entryId: entry.id, targetType: "task", targetId: "t1" } });
  const pin = await prisma.spacePin.create({
    data: { spaceId: space.id, entryId: other.id, pinnedById: ownerId, sortOrder: 0 },
  });
  const role = await prisma.spaceRole.create({
    data: { spaceId: space.id, subjectType: "user", subjectId: ownerId, role: "manager" },
  });
  const contentType = await prisma.spaceContentType.create({ data: { spaceId: space.id, name: "Idea" } });
  const project = await prisma.project.create({ data: { workspaceId, name: "Free", slug: `free-${table.id}` } });
  const linked = await prisma.project.create({
    data: { workspaceId, name: "Linked", slug: `linked-${table.id}`, spaceId: space.id },
  });
  return {
    workspaceId,
    spaceId: space.id,
    tableId: table.id,
    nameFieldId: name.id,
    assigneeFieldId: assignee.id,
    entryId: entry.id,
    otherEntryId: other.id,
    tagId: tag.id,
    linkId: link.id,
    pinId: pin.id,
    roleId: role.id,
    contentTypeId: contentType.id,
    projectId: project.id,
    linkedProjectId: linked.id,
  };
}

/** The plain member of A with this standing in the space. */
async function actAs(standing: Standing): Promise<string> {
  const userId = world.a.member.id;
  await prisma.spaceRole.deleteMany({ where: { spaceId: seed.spaceId, subjectId: userId } });
  if (standing !== "none") {
    await prisma.spaceRole.create({
      data: { spaceId: seed.spaceId, subjectType: "user", subjectId: userId, role: standing },
    });
  }
  setActingUser(world.a.member);
  return userId;
}

/** Everything a write below could have changed. */
async function contents(): Promise<string> {
  const { spaceId, tableId, workspaceId } = seed;
  const entry = { entry: { tableId } };
  return JSON.stringify(
    await Promise.all([
      prisma.space.findUnique({ where: { id: spaceId } }),
      prisma.baseTable.findUnique({ where: { id: tableId } }),
      prisma.baseRecord.findMany({ where: { tableId }, orderBy: { id: "asc" } }),
      prisma.baseField.findMany({ where: { tableId }, orderBy: { id: "asc" } }),
      prisma.spaceTag.findMany({ where: { spaceId } }),
      prisma.spaceEntryTag.findMany({ where: entry }),
      prisma.spaceEntryLink.findMany({ where: entry }),
      prisma.spaceComment.findMany({ where: entry }),
      prisma.spacePin.findMany({ where: { spaceId } }),
      prisma.spaceContentType.findMany({ where: { spaceId } }),
      prisma.baseRecordLink.count(),
      prisma.spaceRole.count({ where: { spaceId, subjectId: { not: world.a.member.id } } }),
      prisma.project.findMany({ where: { workspaceId }, orderBy: { id: "asc" } }),
      prisma.task.count({ where: { workspaceId } }),
    ]),
  );
}

type Write = {
  what: string;
  needs: "contributor" | "manager";
  method: "POST" | "PATCH" | "PUT" | "DELETE";
  url: (s: Seed) => string;
  payload?: (s: Seed) => Record<string, unknown>;
};

const WRITES: Write[] = [
  { what: "create an entry", needs: "contributor", method: "POST", url: (s) => `/spaces/${s.spaceId}/entries`, payload: (s) => ({ values: { [s.nameFieldId]: "New" } }) },
  { what: "comment", needs: "contributor", method: "POST", url: (s) => `/spaces/${s.spaceId}/entries/${s.entryId}/comments`, payload: () => ({ content: "Hello" }) },
  { what: "tag an entry", needs: "contributor", method: "POST", url: (s) => `/spaces/${s.spaceId}/entries/${s.entryId}/tags/${s.tagId}` },
  { what: "link an entry", needs: "contributor", method: "POST", url: (s) => `/spaces/${s.spaceId}/entries/${s.entryId}/links`, payload: (s) => ({ targetType: "project", targetId: s.projectId }) },
  { what: "remove a link", needs: "contributor", method: "DELETE", url: (s) => `/spaces/${s.spaceId}/entries/${s.entryId}/links/${s.linkId}` },
  { what: "turn an entry into a task", needs: "contributor", method: "POST", url: (s) => `/spaces/${s.spaceId}/entries/${s.entryId}/convert-to-task`, payload: (s) => ({ projectId: s.projectId }) },
  { what: "create an entry as a record", needs: "contributor", method: "POST", url: (s) => `/base-tables/${s.tableId}/records`, payload: (s) => ({ values: { [s.nameFieldId]: "New" } }) },
  { what: "import entries as records", needs: "contributor", method: "POST", url: () => "/base-records/bulk", payload: (s) => ({ sourceKind: "custom", sourceId: s.tableId, operations: [{ op: "create", values: { [s.nameFieldId]: "New" } }] }) },
  { what: "link two records", needs: "contributor", method: "POST", url: (s) => `/base-records/${s.entryId}/links`, payload: (s) => ({ fieldId: s.nameFieldId, targetRecordId: s.otherEntryId }) },

  { what: "change somebody else's entry", needs: "manager", method: "PATCH", url: (s) => `/spaces/${s.spaceId}/entries/${s.entryId}`, payload: (s) => ({ values: { [s.nameFieldId]: "Changed" } }) },
  { what: "delete somebody else's entry", needs: "manager", method: "DELETE", url: (s) => `/spaces/${s.spaceId}/entries/${s.entryId}` },
  { what: "change somebody else's entry as a record", needs: "manager", method: "PATCH", url: (s) => `/base-records/${s.entryId}`, payload: (s) => ({ values: { [s.nameFieldId]: "Changed" } }) },
  { what: "delete somebody else's entry as a record", needs: "manager", method: "DELETE", url: (s) => `/base-records/${s.entryId}` },
  { what: "change somebody else's entry in bulk", needs: "manager", method: "POST", url: () => "/base-records/bulk", payload: (s) => ({ sourceKind: "custom", sourceId: s.tableId, operations: [{ op: "update", id: s.entryId, values: { [s.nameFieldId]: "Changed" } }] }) },
  { what: "delete somebody else's entry in bulk", needs: "manager", method: "POST", url: () => "/base-records/bulk", payload: (s) => ({ sourceKind: "custom", sourceId: s.tableId, operations: [{ op: "delete", id: s.entryId }] }) },
  { what: "rename the space", needs: "manager", method: "PATCH", url: (s) => `/spaces/${s.spaceId}`, payload: () => ({ name: "Renamed" }) },
  { what: "delete the space", needs: "manager", method: "DELETE", url: (s) => `/spaces/${s.spaceId}` },
  { what: "add a tag to the space", needs: "manager", method: "POST", url: (s) => `/spaces/${s.spaceId}/tags`, payload: () => ({ name: "Now" }) },
  { what: "delete a tag of the space", needs: "manager", method: "DELETE", url: (s) => `/spaces/${s.spaceId}/tags/${s.tagId}` },
  { what: "give a role", needs: "manager", method: "PUT", url: (s) => `/spaces/${s.spaceId}/roles`, payload: () => ({ subjectType: "user", subjectId: world.a.limited.id, role: "manager" }) },
  { what: "take a role away", needs: "manager", method: "DELETE", url: (s) => `/spaces/${s.spaceId}/roles/${s.roleId}` },
  { what: "add a content type", needs: "manager", method: "POST", url: (s) => `/spaces/${s.spaceId}/content-types`, payload: () => ({ name: "Bug" }) },
  { what: "change a content type", needs: "manager", method: "PATCH", url: (s) => `/space-content-types/${s.contentTypeId}`, payload: () => ({ name: "Bug" }) },
  { what: "delete a content type", needs: "manager", method: "DELETE", url: (s) => `/space-content-types/${s.contentTypeId}` },
  { what: "pin an entry", needs: "manager", method: "POST", url: (s) => `/spaces/${s.spaceId}/pins`, payload: (s) => ({ entryId: s.entryId }) },
  { what: "unpin an entry", needs: "manager", method: "DELETE", url: (s) => `/spaces/${s.spaceId}/pins/${s.pinId}` },
  { what: "link a project", needs: "manager", method: "POST", url: (s) => `/spaces/${s.spaceId}/projects`, payload: (s) => ({ projectId: s.projectId }) },
  { what: "unlink a project", needs: "manager", method: "DELETE", url: (s) => `/spaces/${s.spaceId}/projects/${s.linkedProjectId}` },
  { what: "add a field", needs: "manager", method: "POST", url: (s) => `/base-tables/${s.tableId}/fields`, payload: () => ({ name: "Size", type: "text", config: { type: "text" } }) },
  { what: "rename a field", needs: "manager", method: "PATCH", url: (s) => `/base-fields/${s.nameFieldId}`, payload: () => ({ name: "Title" }) },
  { what: "delete a field", needs: "manager", method: "DELETE", url: (s) => `/base-fields/${s.assigneeFieldId}` },
  { what: "rename the table behind the space", needs: "manager", method: "PATCH", url: (s) => `/base-tables/${s.tableId}`, payload: () => ({ name: "Renamed" }) },
];

const send = (write: Write, s: Seed) =>
  app.inject({ method: write.method, url: write.url(s), ...(write.payload ? { payload: write.payload(s) } : {}) });

describe("space roles", () => {
  beforeEach(async () => {
    world = await seedTwoWorkspaces();
    app = await buildAuthzApp([
      spacesRoute,
      baseRecordsRoute,
      baseFieldsRoute,
      baseTablesRoute,
      crossEntityRoute,
    ]);
    seed = await seedSpace();
    return async () => app.close();
  });
  afterAll(teardownAuthzHarness);

  it.each(WRITES)("$what: needs $needs", async (write) => {
    const before = await contents();
    for (const standing of STANDINGS.slice(0, STANDINGS.indexOf(write.needs))) {
      await actAs(standing);
      const res = await send(write, seed);
      expect(res.statusCode, `${standing}: ${res.body}`).toBe(403);
      expect(await contents(), `${standing} changed something`).toBe(before);
    }
    // Someone of another workspace learns nothing, not even that it exists.
    setActingUser(world.b.owner);
    expectRefused(await send(write, seed));
    expect(await contents()).toBe(before);

    await actAs(write.needs);
    const allowed = await send(write, seed);
    expect(allowed.statusCode, allowed.body).toBeLessThan(300);
    expect(await contents()).not.toBe(before);
  });

  it.each(["none", "viewer"] as const)("a member with standing %s reads, reacts, votes and follows", async (standing) => {
    await actAs(standing);
    const at = `/spaces/${seed.spaceId}`;
    const answers = [
      await app.inject({ method: "GET", url: at }),
      await app.inject({ method: "GET", url: `${at}/entries` }),
      await app.inject({ method: "POST", url: `${at}/entries/${seed.entryId}/reactions`, payload: { reactionType: "heart" } }),
      await app.inject({ method: "POST", url: `${at}/entries/${seed.entryId}/vote`, payload: { direction: "up" } }),
      await app.inject({ method: "POST", url: `${at}/entries/${seed.entryId}/follow` }),
    ];
    expect(answers.map((a) => a.statusCode)).toEqual([200, 200, 200, 200, 200]);
    expect(answers[0]!.json().data.viewerAccess).toEqual({
      role: standing === "none" ? null : standing,
      canContribute: false,
      canManage: false,
    });
  });

  it.each(["/spaces", "/base-records"] as const)("a contributor changes and deletes their own entry through %s", async (way) => {
    const userId = await actAs("contributor");
    const own = await prisma.baseRecord.create({
      data: { tableId: seed.tableId, createdById: userId, values: { [seed.nameFieldId]: "Mine" } },
    });
    const url = way === "/spaces" ? `/spaces/${seed.spaceId}/entries/${own.id}` : `/base-records/${own.id}`;
    const changed = await app.inject({ method: "PATCH", url, payload: { values: { [seed.nameFieldId]: "Better" } } });
    const deleted = await app.inject({ method: "DELETE", url });
    expect([changed.statusCode, deleted.statusCode]).toEqual([200, 204]);
  });

  it("a contributor changes an entry assigned to them, and may not delete it", async () => {
    const userId = await actAs("contributor");
    await prisma.baseRecord.update({
      where: { id: seed.entryId },
      data: { values: { [seed.nameFieldId]: "First", [seed.assigneeFieldId]: { userId } } },
    });
    const url = `/spaces/${seed.spaceId}/entries/${seed.entryId}`;
    const changed = await app.inject({ method: "PATCH", url, payload: { values: { [seed.nameFieldId]: "Done" } } });
    const deleted = await app.inject({ method: "DELETE", url });
    expect([changed.statusCode, deleted.statusCode]).toEqual([200, 403]);
  });

  it("a person who was assigned but has no role in the space still may not write", async () => {
    const userId = await actAs("viewer");
    await prisma.baseRecord.update({
      where: { id: seed.entryId },
      data: { values: { [seed.assigneeFieldId]: { userId } } },
    });
    const res = await app.inject({
      method: "PATCH",
      url: `/spaces/${seed.spaceId}/entries/${seed.entryId}`,
      payload: { values: { [seed.nameFieldId]: "Done" } },
    });
    expect(res.statusCode).toBe(403);
  });

  it("an id of another space is missing here, also for the manager of both", async () => {
    const first = seed;
    const second = await seedSpace();
    setActingUser(world.a.owner);
    for (const write of WRITES.filter((w) => w.url(first).startsWith("/spaces/") && w.url(first).split("/").length > 4)) {
      const mixed = write.url(second).replace(second.spaceId, first.spaceId);
      const res = await app.inject({ method: write.method, url: mixed, ...(write.payload ? { payload: write.payload(second) } : {}) });
      expect(res.statusCode, `${write.method} ${write.what}`).toBe(404);
    }
  });

  it("only a manager creates a project inside the space", async () => {
    await grantCapability(seed.workspaceId, world.a.member.id, "create_projects");
    const create = async (standing: Standing) =>
      createProject(prisma, seed.workspaceId, await actAs(standing), { name: "Inside", spaceId: seed.spaceId });
    expect(await create("contributor")).toMatchObject({ error: "FORBIDDEN" });
    expect(await create("manager")).toMatchObject({ data: { spaceId: seed.spaceId } });
  });

  it("a plain data table keeps its own rule: any member writes", async () => {
    await actAs("none");
    const table = await prisma.baseTable.create({
      data: { workspaceId: seed.workspaceId, name: "Plain", createdById: world.a.owner.id },
    });
    const field = await app.inject({
      method: "POST",
      url: `/base-tables/${table.id}/fields`,
      payload: { name: "Size", type: "text", config: { type: "text" } },
    });
    const record = await app.inject({ method: "POST", url: `/base-tables/${table.id}/records`, payload: { values: {} } });
    expect([field.statusCode, record.statusCode]).toEqual([201, 201]);
  });

  it("somebody who was removed keeps no space, their own one neither; a helper from outside keeps theirs", async () => {
    const { workspaceId, spaceId } = seed;
    const space = () => app.inject({ method: "GET", url: `/spaces/${spaceId}` });
    const remove = async (userId: string) => {
      const { id } = await prisma.workspaceMember.findUniqueOrThrow({ where: { workspaceId_userId: { workspaceId, userId } } });
      await removeWorkspaceMember(prisma, { workspaceId, memberId: id, userId, actorId: world.a.owner.id });
    };
    const contributor = await actAs("contributor");
    expect((await space()).statusCode).toBe(200);
    await remove(contributor);
    expect((await space()).statusCode).toBe(404);

    const { id: creator } = await prisma.user.create({ data: { clerkId: "c_space_maker", email: "maker@spaces.test" } });
    await prisma.workspaceMember.create({ data: { workspaceId, userId: creator, role: "MEMBER" } });
    await prisma.space.update({ where: { id: spaceId }, data: { createdById: creator } });
    setActingUser(await prisma.user.findUniqueOrThrow({ where: { id: creator } }));
    expect((await space()).statusCode).toBe(200);
    await remove(creator);
    expect((await space()).statusCode).toBe(404);

    // World B's owner has never been in this workspace.
    await prisma.spaceRole.create({ data: { spaceId, subjectType: "user", subjectId: world.b.owner.id, role: "viewer" } });
    setActingUser(world.b.owner);
    expect((await space()).statusCode).toBe(200);
  });
});
