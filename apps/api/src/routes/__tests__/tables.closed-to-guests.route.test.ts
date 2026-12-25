/**
 * Data tables are closed to guests (owner decision, 2026-12-24); the rule is services/base/table-access.ts. Every way to the content
 * of a table is asked here once by a guest and once by a member. The table of a space follows the role in the space.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import type { WidgetConfig } from "@axon/shared-types";
import { prisma } from "../../__tests__/setup.js";
import { buildAuthzApp, expectRefused, seedTwoWorkspaces, setActingUser, teardownAuthzHarness } from "./authz-harness.js";
import type { TwoWorkspaceWorld, UserRow } from "./authz-harness.js";
import baseRecordsRoute from "../base-records.route.js";
import baseTablesRoute from "../base-tables.route.js";
import baseViewsRoute from "../base-views.route.js";
import crossEntityRoute from "../cross-entity.route.js";
import spacesRoute from "../spaces.route.js";
import { listActivity } from "../../services/base/base-record-activity.service.js";
import { listLinksByEntity } from "../../services/base/cross-entity.service.js";
import { openTableIds, tableOpens, tableWhere } from "../../services/base/table-access.js";
import { getDataTableApi, listDataTableApisForTable } from "../../services/data-table-api/data-table-api.service.js";
import { getEmbedData } from "../../services/page/page-embed.service.js";
import { executeActions } from "../../services/page/page-button.service.js";
import { queryDataTableMetric } from "../../services/reports/data-sources/data-tables.source.js";
import { visibleTiles } from "../../services/reports/snapshots/visible.js";

const json = (value: unknown): Prisma.InputJsonValue => value as Prisma.InputJsonValue;

type Table = { id: string; nameId: string; relationId: string; recordId: string };

let app: FastifyInstance;
let world: TwoWorkspaceWorld;
let closed: Table;
let ofSpace: Table;
let spaceId: string;

beforeAll(async () => {
  app = await buildAuthzApp([baseTablesRoute, baseRecordsRoute, baseViewsRoute, crossEntityRoute, spacesRoute]);
});
afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});

async function makeTable(name: string, value: string): Promise<Table> {
  const createdById = world.a.owner.id;
  const table = await prisma.baseTable.create({ data: { workspaceId: world.a.workspace.id, name, createdById } });
  const primary = await prisma.baseField.create({
    data: { tableId: table.id, name: "Name", type: "text", config: json({ type: "text" }), position: 0, isPrimary: true },
  });
  const relation = await prisma.baseField.create({
    data: { tableId: table.id, name: "Rel", type: "relation", config: json({ type: "relation", targetTableId: table.id }), position: 1 },
  });
  await prisma.baseTable.update({ where: { id: table.id }, data: { primaryFieldId: primary.id } });
  const record = await prisma.baseRecord.create({ data: { tableId: table.id, createdById, values: json({ [primary.id]: value }) } });
  return { id: table.id, nameId: primary.id, relationId: relation.id, recordId: record.id };
}

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  closed = await makeTable("Closed table", world.secret);
  ofSpace = await makeTable("Ideas", "First idea");
  const workspaceId = world.a.workspace.id;
  const space = await prisma.space.create({
    data: { workspaceId, tableId: ofSpace.id, name: "Ideas", slug: `ideas-${ofSpace.id}`, createdById: world.a.owner.id },
  });
  spaceId = space.id;
  // The closed table points to the entry, and the entry to the closed table.
  await prisma.baseField.update({
    where: { id: closed.relationId },
    data: { config: json({ type: "relation", targetTableId: ofSpace.id }) },
  });
  await prisma.baseRecordLink.create({
    data: { fieldId: closed.relationId, sourceRecordId: closed.recordId, targetRecordId: ofSpace.recordId },
  });
  await prisma.baseRecord.update({
    where: { id: closed.recordId },
    data: { values: json({ [closed.nameId]: world.secret, [closed.relationId]: [ofSpace.recordId] }) },
  });
  await prisma.baseRecordLink.create({
    data: { fieldId: ofSpace.relationId, sourceRecordId: ofSpace.recordId, targetRecordId: closed.recordId },
  });
});

/** The same question from a guest and from a member: the secret of the closed table is only for the member. */
async function onlyForMembers(ask: (user: UserRow) => Promise<unknown>): Promise<void> {
  expect(JSON.stringify(await ask(world.a.member)), "CONTROL: the member sees it").toContain(world.secret);
  expect(JSON.stringify(await ask(world.a.guest))).not.toContain(world.secret);
}

const get = async (user: UserRow, url: string) => {
  setActingUser(user);
  return app.inject({ method: "GET", url });
};

describe("a table outside a space", () => {
  it("is not in the lists of tables and views, and gets no view because a guest asked", async () => {
    const lists = [`/workspaces/${world.a.workspace.id}/base-tables`, `/workspaces/${world.a.workspace.id}/base-views?sourceKind=custom&sourceId=${closed.id}`];
    for (const url of lists) {
      const asGuest = await get(world.a.guest, url);
      expect(asGuest.statusCode).toBe(200);
      expect(asGuest.body).not.toContain(closed.id);
    }
    expect(await prisma.baseView.count({ where: { sourceId: closed.id } })).toBe(0);
    for (const url of lists) expect((await get(world.a.member, url)).body, "CONTROL").toContain(closed.id);
  });

  it("does not show itself by a link from an entry that the guest may read", async () => {
    await onlyForMembers(async (user) => (await get(user, `/base-records/${ofSpace.recordId}/links`)).json());
    await onlyForMembers(async (user) => (await get(user, `/base-records/${ofSpace.recordId}/inverse-links`)).json());
  });

  it("does not show its records on a project they are linked to and the guest may see", async () => {
    const workspaceId = world.a.workspace.id;
    const project = await prisma.project.create({ data: { workspaceId, name: "P", slug: `p-${closed.id}` } });
    await prisma.projectMember.create({ data: { projectId: project.id, userId: world.a.guest.id, role: "GUEST" } });
    await prisma.crossEntityLink.create({
      data: { fieldId: closed.relationId, recordId: closed.recordId, entityType: "project", entityId: project.id },
    });
    await onlyForMembers((user) => listLinksByEntity(prisma, user.id, "project", project.id, workspaceId));
  });

  it("hides the history of a record", async () => {
    expect(await listActivity(prisma, closed.recordId, world.a.workspace.id, world.a.guest.id)).toMatchObject({ error: "NOT_FOUND" });
    expect(await listActivity(prisma, closed.recordId, world.a.workspace.id, world.a.member.id)).toHaveProperty("data");
  });

  it("is closed in a block of a page, and a button of a page cannot change it", async () => {
    const page = await prisma.page.create({ data: { workspaceId: world.a.workspace.id, title: "Page", ownerId: world.a.guest.id } });
    const embed = await prisma.pageBlock.create({
      data: { pageId: page.id, type: "embed", position: 0, createdById: world.a.guest.id, content: json({}), props: json({ sourceType: "base_table", sourceId: closed.id }) },
    });
    await onlyForMembers((user) => getEmbedData(prisma, page.id, embed.id, user.id));

    const press = {
      type: "update_record" as const,
      config: { recordId: closed.recordId, tableId: closed.id, values: { [closed.nameId]: "changed" } },
    };
    const button = await prisma.pageBlock.create({
      data: { pageId: page.id, type: "button", position: 1, createdById: world.a.guest.id, content: json({}), props: json({ actions: [press] }) },
    });
    await expect(executeActions(prisma, button.id, world.a.guest.id)).rejects.toThrow("Record not found");
    expect(JSON.stringify(await prisma.baseRecord.findUniqueOrThrow({ where: { id: closed.recordId } }))).toContain(world.secret);
  });

  it("is closed for the figures of reports, live and saved, and members keep figures of a table that is gone", async () => {
    const workspaceId = world.a.workspace.id;
    const config = { sourceKind: "data_tables", metric: "count", dataTableId: closed.id } as unknown as WidgetConfig;
    await expect(queryDataTableMetric(prisma, workspaceId, world.a.guest.id, config)).rejects.toThrow("Data table not found");

    const tile = { status: "ok", config: json(config) as Prisma.JsonValue, value: 7, data: null, scopeId: null };
    const status = async (viewer: UserRow) => (await visibleTiles(prisma, { viewerId: viewer.id, workspaceId }, [tile]))[0]!.status;
    expect(await status(world.a.guest)).toBe("hidden");
    expect(await status(world.a.member)).toBe("ok");
    await prisma.baseTable.delete({ where: { id: closed.id } });
    expect(await status(world.a.member)).toBe("ok");
  });

  it("is closed as a data API", async () => {
    const api = await prisma.dataTableApi.create({
      data: {
        workspaceId: world.a.workspace.id, tableId: closed.id, name: "Api", token: `t-${closed.id}`,
        accessMode: "authenticated", exposedFieldIds: [closed.nameId], queryableFieldIds: [], createdById: world.a.owner.id,
      },
    });
    expect(await getDataTableApi(prisma, world.a.guest.id, api.id)).toMatchObject({ error: "NOT_FOUND" });
    expect(await listDataTableApisForTable(prisma, world.a.guest.id, closed.id)).toHaveProperty("error");
    expect(await getDataTableApi(prisma, world.a.member.id, api.id)).toHaveProperty("data");
  });
});

describe("the table of a space", () => {
  it("stays open to a guest, who writes what their role in the space allows", async () => {
    const { guest } = world.a;
    const url = `/base-tables/${ofSpace.id}/records`;
    expect((await get(guest, url)).body).toContain("First idea");
    expect((await get(guest, `/spaces/${spaceId}/entries`)).body).toContain("First idea");

    const create = () => app.inject({ method: "POST", url: `/spaces/${spaceId}/entries`, payload: { values: { [ofSpace.nameId]: "Mine" } } });
    expect((await create()).statusCode).toBe(403);
    await prisma.spaceRole.create({ data: { spaceId, subjectType: "user", subjectId: guest.id, role: "contributor" } });
    const created = await create();
    expect(created.statusCode, created.body).toBe(201);
  });

  it("closes to a guest when the space is deleted", async () => {
    await prisma.space.update({ where: { id: spaceId }, data: { deletedAt: new Date() } });
    expectRefused(await get(world.a.guest, `/base-tables/${ofSpace.id}/records`));
    expect((await get(world.a.member, `/base-tables/${ofSpace.id}/records`)).statusCode).toBe(200);
  });
});

describe("the rule", () => {
  it("knows guests, members, former members and strangers", async () => {
    const ids = [closed.id, ofSpace.id];
    const { guest, member, owner, limited } = world.a;
    await prisma.workspaceMember.updateMany({ where: { userId: limited.id }, data: { isActive: false } });
    const open = async (user: { id: string }) => {
      const single = [...(await openTableIds(prisma, user.id, ids))].sort();
      const where = await tableWhere(prisma, user.id, world.a.workspace.id);
      const listed = await prisma.baseTable.findMany({ where: { AND: [where], id: { in: ids } }, select: { id: true } });
      expect(listed.map((t) => t.id).sort(), "both forms of the rule agree").toEqual(single);
      return single;
    };
    expect(await open(owner)).toEqual([...ids].sort());
    expect(await open(member)).toEqual([...ids].sort());
    expect(await open(guest)).toEqual([ofSpace.id]);
    expect(await open(limited)).toEqual([]);
    expect(await open(world.b.owner)).toEqual([]);
    expect(await tableOpens(prisma, member.id, "missing")).toBe(false);
  });
});
