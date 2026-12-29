/** Spec 088, group 5: templates, wikis and page automations are changed by the people they belong to. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import pageAutomationsRoute from "../page-automations.route.js";
import pageTemplatesRoute from "../page-templates.route.js";
import pagesRoute from "../pages.route.js";
import wikiRoute from "../wiki.route.js";
import { checkPageAccess } from "../../services/page/page-permission.service.js";
import { buildAuthzApp, setActingUser, teardownAuthzHarness } from "./authz-harness.js";
import { closedProjectWorld, type ClosedProjectWorld } from "./closed-project-world.js";

let app: FastifyInstance;
let w: ClosedProjectWorld;
/** Type and own role Admin. */
let adam: { id: string };

beforeAll(async () => {
  app = await buildAuthzApp([pageTemplatesRoute, pageAutomationsRoute, pagesRoute, wikiRoute]);
});
afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});
beforeEach(async () => {
  w = await closedProjectWorld();
  adam = await prisma.user.create({ data: { clerkId: `c_adam_${w.workspaceId}`, email: `adam-${w.workspaceId}@example.test`, name: "Adam" } });
  await prisma.workspaceMember.create({ data: { workspaceId: w.workspaceId, userId: adam.id, role: "ADMIN" } });
});

type Method = "GET" | "POST" | "PATCH" | "DELETE";
/** "200", or the status with the sentence of the refusal. */
async function send(person: { id: string }, method: Method, url: string, payload?: object): Promise<string> {
  setActingUser(person);
  const res = await app.inject({ method, url, ...(payload ? { payload } : {}) });
  const body = res.json<{ error?: { message: string } }>();
  return body.error ? `${res.statusCode} ${body.error.message}` : String(res.statusCode);
}
async function read<T>(person: { id: string }, url: string): Promise<T> {
  setActingUser(person);
  return (await app.inject({ method: "GET", url })).json<{ data: T }>().data;
}
const template = (authorId: string, over: { visibility?: string; status?: string } = {}) =>
  prisma.pageTemplate.create({
    data: {
      workspaceId: w.workspaceId, name: "Weekly", authorId, currentVersion: 1, ...over,
      versions: { create: { version: 1, blocks: [], variables: [], actions: [], conditions: [] } },
    },
  });
const page = (ownerId: string) => prisma.page.create({ data: { workspaceId: w.workspaceId, title: "Rules", ownerId } });
const share = (pageId: string, userId: string, level: string) =>
  prisma.pagePermission.create({ data: { pageId, subjectType: "user", subjectId: userId, level, grantedById: w.olaf.id } });
const version = { blocks: [], variables: [], actions: [], conditions: [] };

describe("a page template", () => {
  const NOT_YOURS = "403 Only the person who made this template, an owner or an admin can change it.";
  const NOT_PUBLIC = "403 Only an owner or an admin can make a template public.";
  const row = (id: string) => prisma.pageTemplate.findUniqueOrThrow({ where: { id }, include: { versions: true } });

  it("of somebody else is not changed, deleted or published by a member", async () => {
    const { id } = await template(w.olaf.id);
    const before = await row(id);
    expect(await send(w.lena, "PATCH", `/page-templates/${id}`, { name: "Mine" })).toBe(NOT_YOURS);
    expect(await send(w.lena, "DELETE", `/page-templates/${id}`)).toBe(NOT_YOURS);
    expect(await send(w.lena, "POST", `/page-templates/${id}/versions`, version)).toBe(NOT_YOURS);
    expect(await row(id)).toEqual(before);
  });

  it("is changed, published and deleted by its maker, the owner and an admin", async () => {
    for (const person of [w.lena, w.olaf, adam]) {
      const { id } = await template(w.lena.id);
      expect(await send(person, "PATCH", `/page-templates/${id}`, { name: "Better" })).toBe("200");
      expect(await send(person, "POST", `/page-templates/${id}/versions`, version)).toBe("201");
      expect(await send(person, "DELETE", `/page-templates/${id}`)).toBe("200");
    }
  });

  it("becomes public, and gets new public contents, only from an owner or an admin", async () => {
    const { id } = await template(w.lena.id);
    const change = (person: { id: string }, body: object) => send(person, "PATCH", `/page-templates/${id}`, body);
    expect(await change(w.lena, { visibility: "public" })).toBe(NOT_PUBLIC);
    expect((await row(id)).visibility).toBe("workspace");
    expect(await change(adam, { visibility: "public" })).toBe("200");

    // It is public now: its maker still renames it and takes it back.
    expect(await change(w.lena, { name: "New name", visibility: "public" })).toBe("200");
    expect(await change(w.lena, { status: "published" })).toBe(NOT_PUBLIC);
    expect(await send(w.lena, "POST", `/page-templates/${id}/versions`, version)).toBe(NOT_PUBLIC);
    expect((await row(id)).versions).toHaveLength(1);
    expect(await send(w.olaf, "POST", `/page-templates/${id}/versions`, version)).toBe("201");
    expect(await change(w.lena, { visibility: "workspace" })).toBe("200");
  });

  it("says to each person what they may do with it", async () => {
    const { id } = await template(w.lena.id);
    const seen = async (person: { id: string }) => {
      const { mayChange, mayMakePublic } = await read<{ mayChange: boolean; mayMakePublic: boolean }>(person, `/page-templates/${id}`);
      return { mayChange, mayMakePublic };
    };
    expect(await seen(w.lena)).toEqual({ mayChange: true, mayMakePublic: false });
    expect(await seen(w.tarek)).toEqual({ mayChange: false, mayMakePublic: false });
    expect(await seen(w.olaf)).toEqual({ mayChange: true, mayMakePublic: true });
    // One of the library belongs to nobody here.
    await prisma.pageTemplate.update({ where: { id }, data: { workspaceId: null } });
    expect(await seen(w.olaf)).toEqual({ mayChange: false, mayMakePublic: false });
  });

  it("is not made without naming a page", async () => {
    await page(w.lena.id);
    expect(await send(w.lena, "POST", `/workspaces/${w.workspaceId}/page-templates`, { name: "Copy" })).toMatch(/^400/);
    expect(await prisma.pageTemplate.count()).toBe(0);
  });

  it("can be made from exactly the pages that the list for it offers", async () => {
    const team = await prisma.team.create({ data: { workspaceId: w.workspaceId, name: "Readers", members: { create: { userId: w.tarek.id } } } });
    const [shared, viewed, byTeam] = [await page(w.olaf.id), await page(w.olaf.id), await page(w.olaf.id)];
    await page(w.tarek.id);
    await page(w.lena.id);
    await share(shared.id, w.tarek.id, "edit");
    await share(viewed.id, w.tarek.id, "view");
    await prisma.pagePermission.create({ data: { pageId: byTeam.id, subjectType: "team", subjectId: team.id, level: "full", grantedById: w.olaf.id } });
    // A page in a project that is closed to its author is no longer theirs to pass on.
    await prisma.page.create({ data: { workspaceId: w.workspaceId, title: "Closed", ownerId: w.lena.id, projectId: w.b.projectId } });

    const all = await prisma.page.findMany({ where: { workspaceId: w.workspaceId, deletedAt: null }, select: { id: true } });
    for (const person of [w.tarek, w.lena, w.olaf, adam]) {
      const { items } = await read<{ items: { id: string }[] }>(person, `/workspaces/${w.workspaceId}/pages?mayEdit=1&limit=200`);
      const works: string[] = [];
      for (const { id } of all) if (await checkPageAccess(prisma, id, person.id, "edit")) works.push(id);
      expect(works.length).toBeGreaterThan(0);
      expect(items.map((item) => item.id).sort()).toEqual(works.sort());
    }
  });

  it("takes only known values", async () => {
    const { id } = await template(w.lena.id);
    expect(await send(w.lena, "PATCH", `/page-templates/${id}`, { visibility: "everybody" })).toMatch(/^400/);
    expect((await row(id)).visibility).toBe("workspace");
  });

  it("is made only from a page that one may edit", async () => {
    const { id: sourcePageId } = await page(w.olaf.id);
    const make = () => send(w.lena, "POST", `/workspaces/${w.workspaceId}/page-templates`, { sourcePageId, name: "Copy" });
    expect(await make()).toBe("403 You can only make a template from a page that you may edit.");
    expect(await prisma.pageTemplate.count()).toBe(0);
    await share(sourcePageId, w.lena.id, "edit");
    expect(await make()).toBe("201");
  });

  it("is not made in another workspace, also by somebody who belongs to both", async () => {
    const other = await prisma.workspace.create({ data: { name: "Other", slug: `other-${w.workspaceId}`, companyId: w.company.id } });
    await prisma.workspaceMember.create({ data: { workspaceId: other.id, userId: w.lena.id, role: "OWNER" } });
    const { id: sourcePageId } = await page(w.lena.id);
    const make = (workspaceId: string) => send(w.lena, "POST", `/workspaces/${workspaceId}/page-templates`, { sourcePageId, name: "Copy" });
    expect(await make(other.id)).toBe("404 Source page not found");
    expect(await prisma.pageTemplate.count()).toBe(0);
    expect(await make(w.workspaceId)).toBe("201");
  });
});

describe("a page made from a template", () => {
  it("is renewed, and its hint put away, only by somebody who may edit it", async () => {
    const { id: templateId } = await template(w.olaf.id);
    const first = await prisma.pageTemplateVersion.findFirstOrThrow({ where: { templateId } });
    await prisma.pageTemplateVersion.create({
      data: { templateId, version: 2, blocks: [{ type: "paragraph", content: { text: "New" } }], variables: [], actions: [], conditions: [] },
    });
    const { id: pageId } = await page(w.olaf.id);
    await prisma.templateInstance.create({ data: { pageId, templateId, versionId: first.id, variableValues: {}, upgradeStatus: "upgrade_available" } });
    const state = async () => [await prisma.templateInstance.findUnique({ where: { pageId } }), await prisma.pageBlock.count({ where: { pageId } })];
    const before = await state();
    for (const step of ["upgrade", "dismiss"]) {
      expect(await send(w.lena, "POST", `/pages/${pageId}/template-instance/${step}`)).toBe("403 You can only renew a page that you may edit.");
    }
    expect(await state()).toEqual(before);

    await share(pageId, w.lena.id, "edit");
    expect(await send(w.lena, "POST", `/pages/${pageId}/template-instance/upgrade`)).toBe("200");
    expect(await send(w.lena, "POST", `/pages/${pageId}/template-instance/dismiss`)).toBe("200");
  });
});

describe("a wiki", () => {
  const NOT_YOURS = "403 Only the person who made this wiki, an owner or an admin can change it.";
  beforeEach(async () => {
    await prisma.wiki.update({ where: { id: w.wikiId }, data: { createdById: w.olaf.id } });
  });

  it("of somebody else is not changed by a member", async () => {
    const { id: pageId } = await page(w.lena.id);
    const entry = await prisma.wikiPage.findFirstOrThrow({ where: { wikiId: w.wikiId, pageId: w.a.subPageId } });
    const state = async () => [await prisma.wiki.findMany(), await prisma.wikiPage.findMany({ orderBy: { id: "asc" } })];
    const before = await state();
    const url = `/wikis/${w.wikiId}`;
    expect(await send(w.lena, "PATCH", url, { name: "Mine" })).toBe(NOT_YOURS);
    expect(await send(w.lena, "DELETE", url)).toBe(NOT_YOURS);
    expect(await send(w.lena, "POST", `${url}/pages`, { pageId })).toBe(NOT_YOURS);
    expect(await send(w.lena, "DELETE", `${url}/pages/${w.a.subPageId}`)).toBe(NOT_YOURS);
    expect(await send(w.lena, "POST", `${url}/pages/${entry.id}/verify`)).toBe(NOT_YOURS);
    expect(await state()).toEqual(before);
  });

  it("is curated by its maker, the owner and an admin", async () => {
    for (const person of [w.lena, w.olaf, adam]) {
      const { id: pageId } = await page(w.olaf.id);
      const wiki = await prisma.wiki.create({ data: { workspaceId: w.workspaceId, name: "Notes", homePageId: (await page(w.lena.id)).id, createdById: w.lena.id } });
      const url = `/wikis/${wiki.id}`;
      expect(await send(person, "PATCH", url, { name: "Better" })).toBe("200");
      expect(await send(person, "POST", `${url}/pages`, { pageId })).toBe("201");
      const entry = await prisma.wikiPage.findFirstOrThrow({ where: { wikiId: wiki.id, pageId } });
      expect(await send(person, "POST", `${url}/pages/${entry.id}/verify`)).toBe("200");
      expect(await send(person, "DELETE", `${url}/pages/${pageId}`)).toBe("200");
      expect(await send(person, "DELETE", url)).toBe("200");
    }
  });

  it("says to each person whether they may change it", async () => {
    const seen = async (person: { id: string }) => (await read<{ mayChange: boolean }>(person, `/wikis/${w.wikiId}`)).mayChange;
    expect([await seen(w.lena), await seen(w.gina), await seen(w.olaf), await seen(adam)]).toEqual([false, false, true, true]);
  });

  it("the expert of a page verifies it, and nothing else", async () => {
    const entry = await prisma.wikiPage.findFirstOrThrow({ where: { wikiId: w.wikiId, pageId: w.a.subPageId } });
    await prisma.wikiPage.update({ where: { id: entry.id }, data: { expertOwnerId: w.lena.id } });
    expect(await send(w.lena, "POST", `/wikis/${w.wikiId}/pages/${entry.id}/verify`)).toBe("200");
    expect((await prisma.wikiPage.findUniqueOrThrow({ where: { id: entry.id } })).verifiedById).toBe(w.lena.id);
    expect(await send(w.lena, "DELETE", `/wikis/${w.wikiId}/pages/${w.a.subPageId}`)).toBe(NOT_YOURS);
  });
});

describe("automations of a page", () => {
  it("are changed only by somebody who may edit the page", async () => {
    const { id: pageId } = await page(w.olaf.id);
    const rule = { name: "Tell", triggerType: "status_changed", triggerConfig: {}, actions: [] };
    const { id } = await prisma.pageAutomation.create({ data: { ...rule, pageId, createdById: w.olaf.id } });
    const url = `/pages/${pageId}/automations`;
    const refused = "403 You can only change automations of a page that you may edit.";
    expect(await send(w.lena, "POST", url, rule)).toBe(refused);
    expect(await send(w.lena, "PATCH", `${url}/${id}`, { isActive: false })).toBe(refused);
    expect(await send(w.lena, "DELETE", `${url}/${id}`)).toBe(refused);
    expect(await prisma.pageAutomation.findMany({ select: { id: true, isActive: true } })).toEqual([{ id, isActive: true }]);

    await share(pageId, w.lena.id, "edit");
    expect(await send(w.lena, "POST", url, rule)).toBe("201");
    expect(await send(w.lena, "PATCH", `${url}/${id}`, { isActive: false })).toBe("200");
    expect(await send(w.lena, "DELETE", `${url}/${id}`)).toBe("200");
  });
});
