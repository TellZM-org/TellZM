import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import permissionPlugin from "../../plugins/permission.plugin.js";
import diagramsRoute from "../diagrams.route.js";
import pageAnalyticsRoute from "../page-analytics.route.js";
import pageAutomationsRoute from "../page-automations.route.js";
import pageSchedulesRoute from "../page-schedules.route.js";
import pageTemplatesRoute from "../page-templates.route.js";
import pagesRoute from "../pages.route.js";
import portalRoute from "../portal.route.js";
import publishingRoute from "../publishing.route.js";
import versionsRoute from "../versions.route.js";
import wikiRoute from "../wiki.route.js";
import { buildAuthzApp, setActingUser, teardownAuthzHarness } from "./authz-harness.js";
import { closedProjectWorld, type ClosedProjectWorld } from "./closed-project-world.js";

// The answers of the requests about pages (spec 086, FR-007): closed and missing are the same 404. Olaf made everything
// here; Lena has every right but cannot open the project, so only the rule about projects can refuse her.

let app: FastifyInstance;
let w: ClosedProjectWorld;
beforeAll(async () => {
  app = await buildAuthzApp([
    permissionPlugin, pagesRoute, pageAnalyticsRoute, pageAutomationsRoute, pageSchedulesRoute, pageTemplatesRoute, publishingRoute, portalRoute, wikiRoute,
    diagramsRoute, versionsRoute,
  ]);
});
afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});
beforeEach(async () => {
  w = await closedProjectWorld();
});

type Ask = [method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE", path: string, body?: object];
async function ask(person: { id: string }, [method, url, payload]: Ask) {
  setActingUser(person);
  const res = await app.inject({ method, url, ...(payload === undefined ? {} : { payload }) });
  return { status: res.statusCode, body: res.body };
}

/** One of everything that hangs on a page, and its ids. */
async function hangOn(things: { pageId: string; subPageId: string; blockId: string; pageCommentId: string; projectId: string }, word: string) {
  const { workspaceId } = w;
  const owner = w.olaf.id;
  const { pageId, subPageId, blockId, pageCommentId: commentId, projectId } = things;
  const template = await prisma.pageTemplate.create({ data: { workspaceId, name: "Weekly", authorId: owner } });
  const automation = await prisma.pageAutomation.create({
    data: { pageId, name: word, triggerType: "status_changed", triggerConfig: {}, actions: [], createdById: owner },
  });
  const schedule = await prisma.pageSchedule.create({
    data: {
      workspaceId, templateId: template.id, name: word, cronExpression: "0 8 * * 1", timezone: "UTC", variableExpressions: {}, createdById: owner,
      targetProjectId: projectId,
    },
  });
  const publication = await prisma.publishedPage.create({ data: { pageId, workspaceId, slug: word.toLowerCase(), publishedById: owner } });
  const board = await prisma.whiteboard.create({ data: { workspaceId, title: word, ownerId: owner, homePageId: pageId } });
  const snapshot = await prisma.entitySnapshot.create({
    data: { workspaceId, entityType: "PAGE", entityId: pageId, sequence: 1, snapshot: {}, source: "USER", authorId: owner },
  });
  const job = await prisma.pageExportJob.create({ data: { workspaceId, pageId, userId: w.lena.id, format: "markdown" } });
  return {
    pageId, subPageId, blockId, commentId, automationId: automation.id, scheduleId: schedule.id, publicationId: publication.id, boardId: board.id,
    snapshotId: snapshot.id, jobId: job.id,
  };
}
type Ids = Awaited<ReturnType<typeof hangOn>>;
const invented: Ids = {
  pageId: "x", subPageId: "x", blockId: "x", commentId: "x", automationId: "x", scheduleId: "x", publicationId: "x", boardId: "x", snapshotId: "x", jobId: "x",
};

const reads = (ids: Ids): Ask[] => [
  ["GET", `/pages/${ids.pageId}`],
  ["GET", `/pages/${ids.pageId}/backlinks`],
  ["GET", `/pages/${ids.pageId}/comments`],
  ["GET", `/pages/${ids.pageId}/analytics`],
  ["GET", `/pages/${ids.pageId}/automations`],
  ["GET", `/pages/${ids.pageId}/whiteboards`],
  ["GET", `/synced-blocks/${ids.blockId}/hosts`],
  ["GET", `/whiteboards/${ids.boardId}`],
  ["GET", `/whiteboards/${ids.boardId}/embeds`],
];
const others = (ids: Ids): Ask[] => [
  ["GET", `/pages/${ids.pageId}/permissions`],
  ["GET", `/pages/${ids.pageId}/template-instance`],
  ["GET", `/pages/${ids.pageId}/embeds/${ids.blockId}/data`],
  ["GET", `/page/${ids.pageId}/versions`],
  ["GET", `/page/${ids.pageId}/versions/${ids.snapshotId}`],
  ["GET", `/whiteboard/${ids.boardId}/versions`],
  ["GET", `/whiteboards/${ids.boardId}/drawio`],
  ["GET", `/whiteboards/${ids.boardId}/permissions`],
  ["GET", `/export-jobs/${ids.jobId}`],
];
const changes = (ids: Ids): Ask[] => [
  ["PATCH", `/pages/${ids.pageId}`, { title: "New" }],
  ["POST", `/pages/${ids.pageId}/move`, { parentPageId: null }],
  ["POST", `/pages/${ids.pageId}/duplicate`],
  ["POST", `/pages/${ids.pageId}/blocks`, { type: "paragraph", content: {} }],
  ["POST", `/pages/${ids.pageId}/comments`, { content: { type: "doc", content: [] } }],
  ["POST", `/pages/${ids.pageId}/pin`],
  ["POST", `/pages/${ids.pageId}/subscribe`],
  ["POST", `/pages/${ids.pageId}/blocks/${ids.blockId}/execute`],
  ["POST", `/pages/${ids.pageId}/template-instance/upgrade`],
  ["PATCH", `/pages/${ids.pageId}/automations/${ids.automationId}`, { name: "New" }],
  ["PATCH", `/synced-blocks/${ids.blockId}`, { content: {} }],
  ["POST", `/workspaces/${w.workspaceId}/pages`, { title: "New", parentPageId: ids.pageId }],
  ["POST", `/workspaces/${w.workspaceId}/publish`, { pageId: ids.subPageId }],
  ["PATCH", `/published-pages/${ids.publicationId}`, { denyIndexing: true }],
  ["DELETE", `/published-pages/${ids.publicationId}`],
  ["PATCH", `/page-schedules/${ids.scheduleId}`, { name: "New" }],
  ["POST", `/page-schedules/${ids.scheduleId}/trigger`],
  ["DELETE", `/page-schedules/${ids.scheduleId}`],
  ["POST", `/workspaces/${w.workspaceId}/portals`, { name: "New", rootPageId: ids.pageId }],
  ["POST", `/workspaces/${w.workspaceId}/wikis`, { name: "New", homePageId: ids.pageId }],
  ["POST", `/wikis/${w.wikiId}/pages`, { pageId: ids.pageId }],
  ["POST", `/wikis/${w.wikiId}/pages/${ids.subPageId}/verify`],
  ["DELETE", `/wikis/${w.wikiId}/pages/${ids.subPageId}`],
  ["PATCH", `/whiteboards/${ids.boardId}`, { title: "New" }],
  ["POST", `/whiteboards/${ids.boardId}/promote`],
  ["GET", `/whiteboards/${ids.boardId}/transfer-preview`],
  ["POST", `/whiteboards/${ids.boardId}/transfer`, { recipientId: w.tarek.id }],
  ["DELETE", `/whiteboards/${ids.boardId}`],
  ["POST", `/whiteboards/${ids.boardId}/restore`],
  ["POST", `/versions/${ids.snapshotId}/restore`],
  ["DELETE", `/versions/${ids.snapshotId}`],
  ["DELETE", `/pages/${ids.pageId}`],
  ["POST", `/pages/${ids.pageId}/restore`],
];

describe("a page of a closed project, and what hangs on it", () => {
  it("answers every request like one that does not exist", async () => {
    const requests = (ids: Ids) => [...reads(ids), ...others(ids), ...changes(ids)];
    const missing = requests(invented);
    const wrong: unknown[] = [];
    for (const [index, request] of requests(await hangOn(w.b, "ZZCLOSED")).entries()) {
      const [closed, none] = [await ask(w.lena, request), await ask(w.lena, missing[index]!)];
      if (closed.status !== 404 || closed.body !== none.body) wrong.push([request.slice(0, 2).join(" "), closed, none]);
    }
    expect(wrong).toEqual([]);
    expect(await prisma.page.count({ where: { id: { in: [w.b.pageId, w.b.subPageId] }, deletedAt: null } })).toBe(2);
  });

  it("is there with an open project", async () => {
    for (const request of reads(await hangOn(w.a, "ZZOPEN"))) {
      const answer = await ask(w.lena, request);
      expect(answer.status, `${request[1]}: ${answer.body}`).toBe(200);
    }
  });
});

it("the lists of the workspace leave out what is closed, and what is there stays", async () => {
  await hangOn(w.a, "ZZOPEN");
  await hangOn(w.b, "ZZCLOSED");
  const lists = ["pages", "pages/search?query=page", "page-schedules", "page-analytics", "published-pages", "whiteboards-library?location=any"];
  for (const url of [...lists.map((list) => `/workspaces/${w.workspaceId}/${list}`), "/users/me/recently-visited"]) {
    const answer = await ask(w.lena, ["GET", url]);
    expect(answer.status, `${url}: ${answer.body}`).toBe(200);
    expect(answer.body, url).not.toMatch(/ZZCLOSED/i);
    if (!url.includes("visited")) expect(answer.body, url).toMatch(/ZZOPEN/i);
  }
});

it("the public address of a published page stays as it is", async () => {
  await hangOn(w.b, "ZZCLOSED");
  const answer = await ask(w.nils, ["GET", `/public/${w.workspace.slug}/zzclosed`]);
  expect([answer.status, answer.body.includes("ZZCLOSED page")]).toEqual([200, true]);
});

it("the pages of a space are asked with ?spaceId=, and a page is put there without naming the page above it", async () => {
  const { spaceId } = await prisma.project.findUniqueOrThrow({ where: { id: w.a.projectId }, select: { spaceId: true } });
  const list = async (person: { id: string }) => {
    const { body } = await ask(person, ["GET", `/workspaces/${w.workspaceId}/pages?spaceId=${spaceId}`]);
    return (JSON.parse(body) as { data: { items: { id: string }[] } }).data.items.map(({ id }) => id).sort();
  };
  expect(await list(w.olaf)).toEqual([]);
  for (const pageId of [w.a.subPageId, w.b.subPageId]) expect((await ask(w.olaf, ["POST", `/pages/${pageId}/move`, { spaceId }])).status).toBe(200);
  expect(await list(w.olaf)).toEqual([w.a.subPageId, w.b.subPageId].sort());
  expect(await list(w.lena)).toEqual([w.a.subPageId]);
  expect(await prisma.page.findUniqueOrThrow({ where: { id: w.a.subPageId }, select: { parentPageId: true } })).toEqual({ parentPageId: w.a.pageId });
});
