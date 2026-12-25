/** Spec 086, R15: a page of a project is open to the people the project is open to, and to those it is shared with. */
import { beforeEach, describe, expect, it } from "vitest";
import { Prisma } from "@prisma/client";
import { prisma } from "../../../__tests__/setup.js";
import { accessWorld, type AccessWorld } from "../../project-access/__tests__/world.js";
import { getPageAccess, pageSql, pageWhere } from "../../project-access/index.js";
import { checkPageAccess, whoCanReadPage } from "../page-permission.service.js";

let w: AccessWorld;
let lena: string;
let mine: string;
let closed: string;
beforeEach(async () => {
  w = await accessWorld();
  lena = await w.person("Lena", { view: "own" });
  mine = await w.project([lena]);
  closed = await w.project();
});

async function page(over: Partial<Prisma.PageUncheckedCreateInput> = {}): Promise<string> {
  const row = await prisma.page.create({ data: { workspaceId: w.workspaceId, title: "Page", ownerId: w.owner, ...over } });
  return row.id;
}
const share = (pageId: string, subjectType: "user" | "team" | "workspace", subjectId: string, level: string) =>
  prisma.pagePermission.create({ data: { pageId, subjectType, subjectId, level, grantedById: w.owner } });

/** The highest level, and whether the lists agree with it. */
async function level(userId: string, pageId: string): Promise<string> {
  let best = "none";
  for (const wanted of ["view", "comment", "edit", "admin"] as const) if (await checkPageAccess(prisma, pageId, userId, wanted)) best = wanted;
  const access = await getPageAccess(prisma, userId, w.workspaceId);
  const listed = (await prisma.page.count({ where: pageWhere(access, { id: pageId }) })) === 1;
  const raw = await prisma.$queryRaw<unknown[]>`SELECT 1 FROM "Page" p WHERE p."id" = ${pageId} AND ${pageSql(access, Prisma.sql`p`)}`;
  expect([listed, raw.length === 1], "the lists and the single page agree").toEqual([best !== "none", best !== "none"]);
  expect((await whoCanReadPage(prisma, pageId, [userId])).has(userId)).toBe(best !== "none");
  return best;
}

describe("a page of a project", () => {
  it("is open with the project and closed with it", async () => {
    expect(await level(lena, await page({ projectId: mine }))).toBe("view");
    expect(await level(lena, await page({ projectId: closed }))).toBe("none");
    expect(await level(w.owner, await page({ projectId: closed }))).toBe("admin");
  });

  it("has no exception for its author or an admin", async () => {
    const admin = await w.person("Ada", { type: "ADMIN", view: "own" });
    const theirs = await page({ projectId: closed, ownerId: lena });
    expect([await level(lena, theirs), await level(admin, theirs)]).toEqual(["none", "none"]);
    expect(await level(lena, await page({ projectId: mine, ownerId: lena }))).toBe("admin");
  });

  it("opens through a share with the person, a team or the workspace, as far as the share goes", async () => {
    const [one, two, three] = [await page({ projectId: closed }), await page({ projectId: closed }), await page({ projectId: closed })];
    await share(one, "user", lena, "edit");
    await share(two, "team", await w.team([lena]), "comment");
    await share(three, "workspace", w.workspaceId, "view");
    expect([await level(lena, one), await level(lena, two), await level(lena, three)]).toEqual(["edit", "comment", "view"]);
  });

  it("stays with the people of the project when the project is deleted", async () => {
    const [kept, other] = [await page({ projectId: mine }), await page({ projectId: closed })];
    await prisma.project.updateMany({ data: { deletedAt: new Date() } });
    expect([await level(lena, kept), await level(lena, other)]).toEqual(["view", "none"]);
  });

  it("an assigned task does not open the pages of its project", async () => {
    await w.task(closed, { assigneeId: lena });
    expect(await level(lena, await page({ projectId: closed }))).toBe("none");
  });
});

it("a page without a project is for every member, and for nobody outside", async () => {
  const free = await page();
  const nils = await w.person("Nils", { view: "none" });
  const gone = await w.person("Gone", { isActive: false });
  await share(free, "user", gone, "edit");
  expect([await level(nils, free), await level(gone, free), await level(await w.user("Stranger"), free)]).toEqual(["view", "none", "none"]);
});

it("of two shares the one that allows more counts", async () => {
  const free = await page();
  await share(free, "team", await w.team([lena]), "view");
  await share(free, "team", await w.team([lena]), "edit");
  expect(await level(lena, free)).toBe("edit");
});
