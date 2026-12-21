import { afterAll, beforeEach, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import { PURGE_CUTOVER_KEY } from "../../lib/soft-delete-retention.js";
import deletedItemsRoute from "../deleted-items.route.js";
import pagesRoute from "../pages.route.js";
import { buildAuthzApp, seedTwoWorkspaces, setActingUser, teardownAuthzHarness } from "./authz-harness.js";
import type { TwoWorkspaceWorld } from "./authz-harness.js";

let world: TwoWorkspaceWorld;
let app: FastifyInstance;
let parentId: string;
let childId: string;

type Item = { id: string; entityType: string; title: string; daysUntilPurge: number };

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  app = await buildAuthzApp([pagesRoute, deletedItemsRoute]);
  const { workspace, owner, member } = world.a;
  const own = { workspaceId: workspace.id, ownerId: member.id };
  parentId = (await prisma.page.create({ data: { ...own, title: "Recipes" } })).id;
  childId = (await prisma.page.create({ data: { ...own, title: "Soups", parentPageId: parentId } })).id;
  setActingUser(member);
  expect((await app.inject({ method: "DELETE", url: `/pages/${parentId}` })).statusCode).toBeLessThan(300);
  setActingUser(owner);
  return () => app.close();
});
afterAll(teardownAuthzHarness);

async function list(url: string): Promise<Item[]> {
  const res = await app.inject({ method: "GET", url });
  expect(res.statusCode).toBe(200);
  return res.json<{ data: { items: Item[] } }>().data.items;
}
const restore = () =>
  app.inject({ method: "POST", url: `/deleted-items/${parentId}/restore`, payload: { entityType: "Page" } });
const deletedPages = () => prisma.page.count({ where: { id: { in: [parentId, childId] }, deletedAt: { not: null } } });

it("a deleted page stands in the workspace's trash once, with the pages below it", async () => {
  const items = await list(`/workspaces/${world.a.workspace.id}/deleted-items?type=page`);
  expect(items.map(({ id, entityType, title }) => ({ id, entityType, title }))).toEqual([
    { id: parentId, entityType: "page", title: "Recipes" },
  ]);
  expect((await restore()).statusCode).toBe(200);
  expect(await deletedPages()).toBe(0);
  expect(await list(`/workspaces/${world.a.workspace.id}/deleted-items`)).toEqual([]);
});

it("the person who deleted it finds and restores it in their own list", async () => {
  setActingUser(world.a.member);
  expect((await list("/deleted-items")).map((i) => i.id)).toEqual([parentId]);
  expect((await restore()).statusCode).toBe(200);
  expect(await deletedPages()).toBe(0);
});

it("another member and a stranger cannot restore it", async () => {
  setActingUser(world.a.limited);
  expect((await restore()).statusCode).toBe(403);
  setActingUser(world.b.owner);
  expect((await restore()).statusCode).toBe(404);
  expect(await deletedPages()).toBe(2);
});

it("shows the days that the clean-up really leaves", async () => {
  const url = `/workspaces/${world.a.workspace.id}/deleted-items`;
  const cutOver = (at: number) =>
    prisma.systemSettings.upsert({
      where: { key: PURGE_CUTOVER_KEY },
      create: { key: PURGE_CUTOVER_KEY, value: new Date(at).toISOString() },
      update: { value: new Date(at).toISOString() },
    });
  await cutOver(Date.now() - 60_000);
  expect((await list(url))[0]?.daysUntilPurge).toBe(30);
  await cutOver(Date.now() + 60_000);
  expect((await list(url))[0]?.daysUntilPurge).toBe(90);
  await prisma.systemSettings.deleteMany({ where: { key: PURGE_CUTOVER_KEY } });
});
