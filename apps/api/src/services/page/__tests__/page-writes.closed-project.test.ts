/** Spec 086, R15: where a page may be put, and what somebody may change from one page in another. */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { closedProjectWorld, type ClosedProjectWorld } from "../../../routes/__tests__/closed-project-world.js";
import { createAutomation, executePageAutomations, updateAutomation } from "../page-automation.service.js";
import { insertBlock, updateBlock } from "../page-block.service.js";
import { executeActions } from "../page-button.service.js";
import { getEmbedData } from "../page-embed.service.js";
import { instantiateTemplate } from "../page-instantiate.service.js";
import { createPortal, inviteGuest } from "../page-portal.service.js";
import { createSchedule, scheduleInUrlOpens, triggerSchedule } from "../page-schedule.service.js";
import { insertSyncRef, updateCanonical } from "../page-sync.service.js";
import { executeTemplateActions } from "../page-template-action.service.js";
import { publishVersion } from "../page-template-version.service.js";
import { createPage, deletePage, duplicatePage, movePage, restorePage } from "../page.service.js";

let w: ClosedProjectWorld;
beforeEach(async () => {
  w = await closedProjectWorld();
});

/** "ok", or the refusal. */
const said = (result: object): string => ("error" in result && "message" in result ? `${result.error}: ${result.message}` : "ok");
const projectOf = async (pageId: string) => (await prisma.page.findUniqueOrThrow({ where: { id: pageId } })).projectId;
const share = (pageId: string, userId: string, level = "view") =>
  prisma.pagePermission.create({ data: { pageId, subjectType: "user", subjectId: userId, level, grantedById: w.olaf.id } });
const page = (title: string, ownerId: string, over: { projectId?: string; parentPageId?: string } = {}) =>
  prisma.page.create({ data: { workspaceId: w.workspaceId, title, ownerId, ...over } });
const template = async (over: { actions?: object[]; blocks?: object[] } = {}) => {
  const row = await prisma.pageTemplate.create({ data: { workspaceId: w.workspaceId, name: "Weekly", authorId: w.olaf.id, currentVersion: 1 } });
  await prisma.pageTemplateVersion.create({
    data: {
      templateId: row.id, version: 1, blocks: over.blocks ?? [{ type: "paragraph", content: "Hello" }], variables: [], actions: over.actions ?? [],
      conditions: [],
    },
  });
  return row.id;
};

describe("a new page", () => {
  const create = (userId: string, place: { projectId?: string; parentPageId?: string }) =>
    createPage(prisma, { workspaceId: w.workspaceId, title: "New", ownerId: userId, ...place });

  it("stands only in an open project or below an open page, and closed is like invented", async () => {
    const lena = w.lena.id;
    expect(said(await create(lena, { projectId: w.b.projectId }))).toBe(said(await create(lena, { projectId: "x" })));
    expect(said(await create(lena, { parentPageId: w.b.pageId }))).toBe(said(await create(lena, { parentPageId: "x" })));
    expect(said(await create(lena, { projectId: w.b.projectId }))).toBe("NOT_FOUND: Project not found");
    expect(said(await create(lena, { projectId: w.a.projectId }))).toBe("ok");
    expect(said(await create(w.tarek.id, { projectId: w.b.projectId }))).toBe("ok");
    expect(said(await create(w.gina.id, { projectId: w.a.projectId }))).toMatch(/^FORBIDDEN/);
  });

  it("below a page stands in the project of that page, whatever the request says", async () => {
    const made = await create(w.tarek.id, { parentPageId: w.b.pageId, projectId: w.a.projectId });
    expect("data" in made && made.data.projectId).toBe(w.b.projectId);
  });

  it("is refused below a page that is only shared out of a closed project, and so is a copy of it", async () => {
    await share(w.b.pageId, w.lena.id, "edit");
    expect(said(await create(w.lena.id, { parentPageId: w.b.pageId }))).toBe("FORBIDDEN: Insufficient permissions");
    expect(said(await duplicatePage(prisma, w.b.pageId, w.lena.id))).toBe("FORBIDDEN: Insufficient permissions");
    expect(said(await duplicatePage(prisma, w.a.pageId, w.lena.id))).toBe("ok");
  });
});

describe("moving a page", () => {
  it("takes everything below it into the project of the new place", async () => {
    const top = await page("Top", w.lena.id);
    const child = await page("Child", w.lena.id, { parentPageId: top.id });
    const grandchild = await page("Grandchild", w.lena.id, { parentPageId: child.id });
    expect(said(await movePage(prisma, top.id, { parentPageId: w.a.pageId }, w.lena.id))).toBe("ok");
    for (const { id } of [top, child, grandchild]) expect(await projectOf(id)).toBe(w.a.projectId);
  });

  it("goes only to an open place, and a share is not enough to take a page out of its project", async () => {
    const lena = w.lena.id;
    const mine = await page("Mine", lena);
    const [closed, invented] = [w.b.pageId, "x"].map((parentPageId) => movePage(prisma, mine.id, { parentPageId }, lena));
    expect(said(await closed!)).toBe(said(await invented!));
    expect(said(await movePage(prisma, mine.id, { parentPageId: null, projectId: w.b.projectId }, lena))).toBe("NOT_FOUND: Project not found");
    expect(await projectOf(mine.id)).toBeNull();

    await share(w.b.subPageId, lena, "edit");
    expect(said(await movePage(prisma, w.b.subPageId, { parentPageId: w.a.pageId }, lena))).toBe("FORBIDDEN: Insufficient permissions");
    expect(await projectOf(w.b.subPageId)).toBe(w.b.projectId);
  });
});

describe("deleting a page", () => {
  const row = (id: string) => prisma.page.findUniqueOrThrow({ where: { id } });
  /** Top > ZZOPEN child, ZZCLOSED child (> grandchild without a project). */
  const tree = async () => {
    const top = await page("Top", w.lena.id);
    const open = await page("Open child", w.lena.id, { parentPageId: top.id, projectId: w.a.projectId });
    const closed = await page("Closed child", w.olaf.id, { parentPageId: top.id, projectId: w.b.projectId });
    const below = await page("Below", w.olaf.id, { parentPageId: closed.id });
    return { top, open, closed, below };
  };
  const inBin = async (pages: Record<string, { id: string }>) => {
    const rows = await Promise.all(Object.entries(pages).map(async ([name, { id }]) => ({ name, gone: (await row(id)).deletedAt !== null })));
    return rows.filter((entry) => entry.gone).map((entry) => entry.name);
  };

  it("leaves pages of a closed project where they are, with everything below them", async () => {
    const pages = await tree();
    expect(said(await deletePage(prisma, pages.top.id, w.lena.id))).toBe("ok");
    expect(await inBin(pages)).toEqual(["top", "open"]);
    // Without its parent it stands at the top, not below a page in the bin.
    expect(await row(pages.closed.id)).toMatchObject({ parentPageId: null, projectId: w.b.projectId });
    expect((await row(pages.below.id)).parentPageId).toBe(pages.closed.id);
  });

  it("takes everything along for somebody who can open the project", async () => {
    const pages = await tree();
    expect(said(await deletePage(prisma, pages.top.id, w.tarek.id))).toBe("ok");
    expect(await inBin(pages)).toEqual(["top", "open", "closed", "below"]);
    expect((await row(pages.closed.id)).parentPageId).toBe(pages.top.id);
    expect(said(await restorePage(prisma, pages.top.id, w.tarek.id))).toBe("ok");
    expect(await inBin(pages)).toEqual([]);
  });

  it("a share of a page does not reach the pages below it", async () => {
    await share(w.b.pageId, w.lena.id, "edit");
    expect(said(await deletePage(prisma, w.b.pageId, w.lena.id))).toBe("ok");
    expect(await row(w.b.subPageId)).toMatchObject({ deletedAt: null, parentPageId: null });
  });

  it("and taking it out of the bin leaves pages of a closed project in the bin", async () => {
    const pages = await tree();
    await deletePage(prisma, pages.top.id, w.tarek.id);
    expect(said(await restorePage(prisma, pages.top.id, w.lena.id))).toBe("ok");
    expect(await inBin(pages)).toEqual(["closed", "below"]);
    // Whoever takes it out later finds it in its old place.
    expect(said(await restorePage(prisma, pages.closed.id, w.tarek.id))).toBe("ok");
    expect(await inBin(pages)).toEqual([]);
    expect((await row(pages.closed.id)).parentPageId).toBe(pages.top.id);
  });
});

describe("pages made from a template", () => {
  it("and schedules need an open place", async () => {
    const templateId = await template();
    const lena = w.lena.id;
    const place = { variableValues: {} };
    expect(said(await instantiateTemplate(prisma, templateId, lena, { ...place, projectId: w.b.projectId }))).toMatch(/^NOT_FOUND/);
    expect(said(await instantiateTemplate(prisma, templateId, lena, { ...place, parentPageId: w.b.pageId }))).toMatch(/^NOT_FOUND/);
    const made = await instantiateTemplate(prisma, templateId, lena, { ...place, parentPageId: w.a.pageId });
    expect("data" in made && (await projectOf(made.data.page.id))).toBe(w.a.projectId);

    const schedule = { templateId, name: "Weekly", cronExpression: "0 8 * * 1", timezone: "UTC", variableExpressions: {} };
    const save = (userId: string, targetProjectId: string) => createSchedule(prisma, w.workspaceId, userId, { ...schedule, targetProjectId });
    expect(said(await save(lena, w.b.projectId))).toMatch(/^NOT_FOUND/);
    const saved = await save(w.tarek.id, w.b.projectId);
    if (!("data" in saved)) throw new Error(saved.message);
    const opens = (userId: string) => scheduleInUrlOpens(prisma, { scheduleId: saved.data.id }, userId);
    expect([await opens(lena), await opens(w.tarek.id)]).toEqual([false, true]);

    const run = await triggerSchedule(prisma, saved.data.id, w.tarek.id);
    expect("data" in run && (await projectOf(run.data.pageId))).toBe(w.b.projectId);
    // It makes no more pages when the person who saved it is no longer there.
    await prisma.workspaceMember.updateMany({ where: { userId: w.tarek.id }, data: { isActive: false } });
    expect(said(await triggerSchedule(prisma, saved.data.id, w.tarek.id))).toMatch(/^NOT_FOUND/);
  });

  it("the tasks of a schedule need an open project of its maker, who is still there", async () => {
    const actions = [{ type: "create_tasks", config: { projectId: w.b.projectId, tasks: [{ title: "Weekly task" }] }, order: 0 }];
    const run = (userId: string) => executeTemplateActions(prisma, actions, {}, userId, w.workspaceId);
    const made = () => prisma.task.count({ where: { title: "Weekly task", projectId: w.b.projectId } });
    await run(w.lena.id);
    expect(await made()).toBe(0);
    await run(w.tarek.id);
    expect(await made()).toBe(1);
    await prisma.workspaceMember.updateMany({ where: { userId: w.tarek.id }, data: { isActive: false } });
    await run(w.tarek.id);
    expect(await made()).toBe(1);
  });

  it("their tasks go into open projects of the person, asked when saved and when run", async () => {
    const actions = [{ type: "create_tasks", config: { projectId: w.b.projectId, tasks: [{ title: "Injected" }] }, order: 0 }];
    const templateId = await template();
    // Two people who may change this template: its maker and an admin.
    await prisma.pageTemplate.update({ where: { id: templateId }, data: { authorId: w.lena.id } });
    await prisma.workspaceMember.updateMany({ where: { userId: w.tarek.id }, data: { role: "ADMIN", roleId: null } });
    const version = { blocks: [{ type: "paragraph", content: "Hi" }], variables: [], conditions: [] };
    expect(said(await publishVersion(prisma, templateId, w.lena.id, { ...version, actions }))).toMatch(/^NOT_FOUND/);
    expect(said(await publishVersion(prisma, templateId, w.tarek.id, { ...version, actions }))).toBe("ok");
    // An action that is already there stays when somebody else changes the text.
    expect(said(await publishVersion(prisma, templateId, w.lena.id, { ...version, actions }))).toBe("ok");

    const run = (userId: string) => executeTemplateActions(prisma, actions, {}, userId, w.workspaceId);
    const made = () => prisma.task.count({ where: { title: "Injected" } });
    await run(w.lena.id).catch(() => undefined);
    expect(await made()).toBe(0);
    await run(w.tarek.id);
    expect(await made()).toBe(1);
  });
});

describe("buttons and automations", () => {
  const taskIn = (projectId: string) => ({ label: "Go", actions: [{ type: "create_task", config: { projectId, title: "Pressed" } }] });

  it("a button names open projects of the person who saves it, and is asked again for the one who presses", async () => {
    const free = await page("Board", w.lena.id);
    const save = (userId: string, projectId: string) =>
      insertBlock(prisma, { pageId: free.id, type: "button", content: {}, props: taskIn(projectId), position: 1, createdById: userId });
    expect(said(await save(w.lena.id, w.b.projectId))).toBe("NOT_FOUND: Project not found");
    await share(free.id, w.tarek.id, "edit");
    const saved = await save(w.tarek.id, w.b.projectId);
    if (!("data" in saved)) throw new Error(saved.message);

    // Lena may rename Tarek's button. Pressing it does nothing for her.
    expect(said(await updateBlock(prisma, saved.data.id, { props: { ...taskIn(w.b.projectId), label: "Start" }, updatedById: w.lena.id }))).toBe("ok");
    await expect(executeActions(prisma, saved.data.id, w.lena.id)).rejects.toThrow("not found");
    expect(await prisma.task.count({ where: { title: "Pressed" } })).toBe(0);
    expect((await executeActions(prisma, saved.data.id, w.tarek.id)).map((result) => result.status)).toEqual(["ok"]);
  });

  it("a button that opens a page asks for that page", async () => {
    const free = await page("Board", w.olaf.id);
    const button = (pageId: string) =>
      prisma.pageBlock.create({
        data: { pageId: free.id, type: "button", content: {}, props: { actions: [{ type: "open_page", config: { pageId } }] }, position: 1, createdById: w.olaf.id },
      });
    await expect(executeActions(prisma, (await button(w.b.pageId)).id, w.lena.id)).rejects.toThrow("not found");
    expect((await executeActions(prisma, (await button(w.a.pageId)).id, w.lena.id)).map((result) => result.status)).toEqual(["ok"]);
  });

  it("an automation names open projects only, and runs with the rights of the person who set it off", async () => {
    const free = await page("Board", w.lena.id);
    const rule = (projectId: string) => ({
      name: "Task", triggerType: "status_changed" as const, triggerConfig: {}, conditions: [], actions: [{ type: "create_task", config: { projectId, title: "Automated" }, order: 0 }],
    });
    expect(said(await createAutomation(prisma, free.id, w.lena.id, rule(w.b.projectId)))).toMatch(/^NOT_FOUND/);
    const saved = await createAutomation(prisma, free.id, w.lena.id, rule(w.a.projectId));
    if (!("data" in saved)) throw new Error(saved.message);
    expect(said(await updateAutomation(prisma, saved.data.id, w.lena.id, { actions: rule(w.b.projectId).actions }))).toMatch(/^NOT_FOUND/);

    await prisma.pageAutomation.update({ where: { id: saved.data.id }, data: { actions: rule(w.b.projectId).actions } });
    await executePageAutomations(prisma, free.id, "status_changed", {}, w.lena.id);
    expect(await prisma.task.count({ where: { title: "Automated" } })).toBe(0);
    await executePageAutomations(prisma, free.id, "status_changed", {}, w.tarek.id);
    expect(await prisma.task.count({ where: { title: "Automated" } })).toBe(1);
  });
});

describe("one page inside another", () => {
  it("a synced block comes only from an open page, and its hosts are named to people who can read them", async () => {
    const free = await page("Notes", w.lena.id);
    const take = (canonicalBlockId: string, hostPageId: string, userId: string) => insertSyncRef(prisma, { hostPageId, canonicalBlockId, userId });
    expect(said(await take(w.b.blockId, free.id, w.lena.id))).toBe(said(await take("x", free.id, w.lena.id)));
    expect(said(await take(w.a.blockId, free.id, w.lena.id))).toBe("ok");
    expect(said(await take(w.a.blockId, w.b.pageId, w.olaf.id))).toBe("ok");

    await share(w.a.pageId, w.lena.id, "edit");
    const changed = await updateCanonical(prisma, w.a.blockId, { text: "New words" }, undefined, w.lena.id);
    if (!("data" in changed)) throw new Error(changed.message);
    expect(changed.data.readableHostPageIds).toEqual([free.id]);
    // The copy on the page she cannot open follows all the same.
    expect(await prisma.pageBlock.count({ where: { pageId: w.b.pageId, plainText: "New words" } })).toBe(1);
  });

  it("an embedded project is shown to the reader, and closed looks like missing", async () => {
    const free = await page("Notes", w.olaf.id);
    const shown = async (sourceId: string, userId: string) => {
      const block = await prisma.pageBlock.create({
        data: { pageId: free.id, type: "embed", content: {}, props: { sourceType: "project", sourceId }, position: 1, createdById: w.olaf.id },
      });
      return getEmbedData(prisma, free.id, block.id, userId);
    };
    expect(await shown(w.b.projectId, w.lena.id)).toEqual(await shown("x", w.lena.id));
    expect(JSON.stringify(await shown(w.a.projectId, w.lena.id))).toContain("ZZOPEN task");
    expect(JSON.stringify(await shown(w.b.projectId, w.tarek.id))).toContain("ZZCLOSED task");
  });

  it("a portal and its guests get only pages that the person can read", async () => {
    const make = (userId: string, rootPageId: string) => createPortal(prisma, w.workspaceId, userId, { name: "Partners", rootPageId });
    expect(said(await make(w.lena.id, w.b.pageId))).toBe(said(await make(w.lena.id, "x")));
    const portal = await make(w.lena.id, w.a.pageId);
    if (!("data" in portal)) throw new Error(portal.message);
    const invite = (email: string, pages: string[]) => inviteGuest(prisma, portal.data.id, w.lena.id, { email, pages });
    expect(said(await invite("one@example.test", [w.a.pageId, w.b.pageId]))).toBe("NOT_FOUND: Page not found");
    expect(said(await invite("two@example.test", [w.a.pageId]))).toBe("ok");
  });
});
