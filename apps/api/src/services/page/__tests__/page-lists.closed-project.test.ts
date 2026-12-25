/** Spec 086, R15: lists, searches, counts and figures of pages show a person only the pages they can read. */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { closedProjectWorld, type ClosedProjectWorld } from "../../../routes/__tests__/closed-project-world.js";
import type { ServiceResult } from "../../../lib/service-result.js";
import { advancedSearch } from "../page-advanced-search.service.js";
import { getWorkspaceStats } from "../page-analytics.service.js";
import { listBacklinks } from "../page-backlink.service.js";
import { exportOpens, getExportStatus, requestExport } from "../page-export.service.js";
import { getAwaitingReview, getMyPages, getRecentlyVisited, getSharedWithMe, listPins } from "../page-pin.service.js";
import { listGuests, listPortals } from "../page-portal.service.js";
import { listPublishedPages } from "../page-publish.service.js";
import { listSchedules } from "../page-schedule.service.js";
import { searchPages } from "../page-search.service.js";
import { listHosts } from "../page-sync.service.js";
import { getStaleness, getWiki, listWikis } from "../page-wiki.service.js";
import { getPage, listPages } from "../page.service.js";

let w: ClosedProjectWorld;
beforeEach(async () => {
  w = await closedProjectWorld();
});

function ok<T>(result: ServiceResult<T>): T {
  if ("error" in result) throw new Error(result.message);
  return result.data;
}
const share = (pageId: string, userId: string) =>
  prisma.pagePermission.create({ data: { pageId, subjectType: "user", subjectId: userId, level: "view", grantedById: w.olaf.id } });

/** What stands beside a page: the same for the open page of A and the closed one of B. */
async function fillBoth() {
  const { workspaceId } = w;
  const owner = w.olaf.id;
  const free = await prisma.page.create({ data: { workspaceId, title: "Notes", ownerId: owner } });
  const note = await prisma.pageBlock.create({ data: { pageId: free.id, type: "paragraph", content: {}, position: 0, createdById: owner } });
  const template = await prisma.pageTemplate.create({ data: { workspaceId, name: "Weekly", authorId: owner } });
  const portal = await prisma.guestPortal.create({ data: { workspaceId, name: "Partners", rootPageId: w.b.pageId, createdById: owner } });
  const guest = await prisma.guestAccount.create({ data: { portalId: portal.id, email: "guest@example.test", invitedById: owner } });
  for (const [word, things] of [["ZZOPEN", w.a], ["ZZCLOSED", w.b]] as const) {
    const { pageId, subPageId, projectId } = things;
    await prisma.pageBacklink.create({ data: { sourcePageId: pageId, targetPageId: free.id, sourceBlockId: things.blockId } });
    const host = await prisma.pageBlock.create({ data: { pageId, type: "paragraph", content: {}, position: 9, createdById: owner } });
    await prisma.syncedBlockRef.create({ data: { canonicalBlockId: note.id, hostPageId: pageId, hostBlockId: host.id } });
    await prisma.publishedPage.create({ data: { pageId, workspaceId, slug: word.toLowerCase(), publishedById: owner } });
    await prisma.pagePin.upsert({ where: { userId_pageId: { userId: w.lena.id, pageId } }, update: {}, create: { userId: w.lena.id, pageId } });
    await prisma.pageView.create({ data: { pageId, workspaceId, viewerId: w.lena.id } });
    await prisma.guestPageAccess.create({ data: { guestId: guest.id, pageId } });
    const schedule = { workspaceId, templateId: template.id, cronExpression: "0 8 * * 1", timezone: "UTC", variableExpressions: {}, createdById: owner };
    await prisma.pageSchedule.create({ data: { ...schedule, name: `${word} by project`, targetProjectId: projectId } });
    await prisma.pageSchedule.create({ data: { ...schedule, name: `${word} by page`, targetParentPageId: subPageId } });
  }
  return { freeId: free.id, noteId: note.id, portalId: portal.id };
}

describe("lists of pages", () => {
  it("leave out the pages of closed projects and keep the open ones, for each person", async () => {
    const { freeId, noteId, portalId } = await fillBoth();
    const { workspaceId, wikiId } = w;
    const lists: Record<string, (userId: string) => Promise<unknown>> = {
      pages: async (userId) => ok(await listPages(prisma, workspaceId, userId)),
      tree: async (userId) => ok(await listPages(prisma, workspaceId, userId, { parentPageId: null, includeChildren: true })),
      search: async (userId) => ok(await searchPages(prisma, workspaceId, userId, { query: "page" })),
      "search in the text": async (userId) => ok(await searchPages(prisma, workspaceId, userId, { query: "paragraph" })),
      "advanced search": async (userId) => ok(await advancedSearch(prisma, workspaceId, userId, { text: "paragraph" })),
      backlinks: async (userId) => ok(await listBacklinks(prisma, freeId, userId)),
      "hosts of a synced block": async (userId) => ok(await listHosts(prisma, noteId, userId)),
      wiki: async (userId) => ok(await getWiki(prisma, wikiId, userId)),
      figures: async (userId) => ok(await getWorkspaceStats(prisma, workspaceId, userId)),
      published: async (userId) => ok(await listPublishedPages(prisma, workspaceId, userId)),
      schedules: async (userId) => ok(await listSchedules(prisma, workspaceId, userId)),
    };
    for (const [name, list] of Object.entries(lists)) {
      const [lena, tarek, nils] = await Promise.all([w.lena, w.tarek, w.nils].map(async ({ id }) => JSON.stringify(await list(id))));
      const markOf = (things: { pageId: string; subPageId: string }, word: string) => (text: string) =>
        [things.pageId, things.subPageId, word, word.toLowerCase()].some((part) => text.includes(part));
      const [open, closed] = [markOf(w.a, "ZZOPEN"), markOf(w.b, "ZZCLOSED")];
      expect([open(lena!), closed(lena!)], `${name} for Lena`).toEqual([true, false]);
      expect(w.closedIds.filter((id) => lena!.includes(id)), `${name} for Lena`).toEqual([]);
      expect([open(tarek!), closed(tarek!)], `${name} for Tarek`).toEqual([true, true]);
      expect([open(nils!), closed(nils!)], `${name} for Nils`).toEqual([false, false]);
    }
    expect(ok(await listGuests(prisma, portalId, w.lena.id))[0]!.accessPageIds).toEqual([w.a.pageId]);
  });

  it("the person's own lists leave out a page whose project was closed to them since", async () => {
    await fillBoth();
    await prisma.wikiPage.updateMany({ data: { expertOwnerId: w.lena.id, reviewCadenceOverride: 7, lastReviewedAt: new Date("2025-01-01") } });
    const theirs = async () => ({
      pins: ok(await listPins(prisma, w.lena.id)).map((row) => row.pageId),
      recent: ok(await getRecentlyVisited(prisma, w.lena.id)).map((row) => row.pageId),
    });
    expect(await theirs()).toEqual({ pins: [w.a.pageId], recent: [w.a.pageId] });
    expect(ok(await getAwaitingReview(prisma, w.lena.id)).map((row) => row.pageTitle)).toEqual(["ZZOPEN subpage"]);

    const ownedBy = (ownerId: string) => prisma.page.updateMany({ where: { id: { in: [w.a.pageId, w.b.pageId] } }, data: { ownerId } });
    await ownedBy(w.lena.id);
    expect(ok(await getMyPages(prisma, w.lena.id, w.workspaceId)).map((row) => row.id)).toEqual([w.a.pageId]);
    await ownedBy(w.olaf.id);

    // A share opens the page again, everywhere.
    await share(w.b.pageId, w.lena.id);
    expect((await theirs()).pins.sort()).toEqual([w.a.pageId, w.b.pageId].sort());
    expect(ok(await getSharedWithMe(prisma, w.lena.id, w.workspaceId)).map((row) => row.id)).toEqual([w.b.pageId]);
  });

  it("counts and pages of a list are those that are shown", async () => {
    const access = async (userId: string) => {
      const [wiki] = ok(await listWikis(prisma, w.workspaceId, userId));
      return { count: wiki!.pageCount, home: wiki!.homePageId };
    };
    const [lena, tarek, nils] = [await access(w.lena.id), await access(w.tarek.id), await access(w.nils.id)];
    expect(tarek.count - lena.count).toBe(1);
    expect(lena.home).toBe(w.a.pageId);
    // The wiki belongs to the workspace; its closed home page is not named.
    expect(nils.home).toBeNull();

    const first = ok(await listPages(prisma, w.workspaceId, w.lena.id, { limit: 1 }));
    expect(first.items).toHaveLength(1);
    const second = ok(await listPages(prisma, w.workspaceId, w.lena.id, { limit: 200 }));
    expect(second.items.map((page) => page.id).sort()).toEqual([w.a.pageId, w.a.subPageId].sort());
  });

  it("a filter by a closed project gives nothing, like an invented one", async () => {
    expect(ok(await listPages(prisma, w.workspaceId, w.lena.id, { projectId: w.b.projectId }))).toEqual({ items: [], nextCursor: null });
    expect(ok(await searchPages(prisma, w.workspaceId, w.lena.id, { query: "page", projectId: w.b.projectId }))).toEqual([]);
    expect(ok(await getStaleness(prisma, w.wikiId, w.lena.id)).map((row) => row.pageId)).not.toContain(w.b.subPageId);
  });
});

describe("a page shared out of a closed project", () => {
  it("is shown without its project and without the closed page above it", async () => {
    await share(w.b.subPageId, w.lena.id);
    const page = ok(await getPage(prisma, w.b.subPageId, w.lena.id));
    expect([page.title, page.parentPageId, page.projectId]).toEqual(["ZZCLOSED subpage", null, null]);
    expect(ok(await getPage(prisma, w.b.subPageId, w.tarek.id))).toMatchObject({ parentPageId: w.b.pageId, projectId: w.b.projectId });

    // It would stand nowhere in the tree otherwise.
    const tree = ok(await listPages(prisma, w.workspaceId, w.lena.id, { parentPageId: null, includeChildren: true }));
    expect(tree.items.map((root) => root.id).sort()).toEqual([w.a.pageId, w.b.subPageId].sort());
    const text = JSON.stringify([tree, ok(await searchPages(prisma, w.workspaceId, w.lena.id, { query: "subpage" }))]);
    expect([text.includes(w.b.subPageId), text.includes(w.b.pageId), text.includes(w.b.projectId)]).toEqual([true, false, false]);
  });
});

describe("an export", () => {
  it("is asked again before the file is made and before it is handed out", async () => {
    await prisma.projectMember.create({ data: { projectId: w.b.projectId, userId: w.lena.id } });
    const job = ok(await requestExport(prisma, w.lena.id, w.workspaceId, { pageId: w.b.pageId, format: "markdown" }));
    const row = await prisma.pageExportJob.findUniqueOrThrow({ where: { id: job.id } });
    expect(await exportOpens(prisma, row)).toBe(true);

    await prisma.projectMember.deleteMany({ where: { projectId: w.b.projectId, userId: w.lena.id } });
    expect(await exportOpens(prisma, row)).toBe(false);
    expect(await getExportStatus(prisma, job.id, w.lena.id)).toEqual(await getExportStatus(prisma, "x", w.lena.id));
    expect(await requestExport(prisma, w.lena.id, w.workspaceId, { pageId: w.b.pageId, format: "markdown" })).toMatchObject({ error: "NOT_FOUND" });
  });
});

it("portals name their first page only to people who can read it", async () => {
  await fillBoth();
  expect(ok(await listPortals(prisma, w.workspaceId, w.lena.id)).map((portal) => [portal.name, portal.rootPageId])).toEqual([["Partners", null]]);
  expect(ok(await listPortals(prisma, w.workspaceId, w.tarek.id))[0]!.rootPageId).toBe(w.b.pageId);
});
