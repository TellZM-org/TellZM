/** Spec 088: a schedule makes its pages with the rights of the person who made it, from the version of the template they chose. */
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { closedProjectWorld, type ClosedProjectWorld } from "../../../routes/__tests__/closed-project-world.js";
import { processSchedule, runScheduleTick } from "../../../workers/page-schedule.worker.js";
import { createSchedule, deleteSchedule, triggerSchedule, updateSchedule } from "../page-schedule.service.js";
import { publishVersion } from "../page-template-version.service.js";

let w: ClosedProjectWorld;
let templateId: string;

const version = (text: string, actions: object[] = []) => ({ blocks: [{ type: "paragraph", content: { text } }], variables: [], actions, conditions: [] });
const step = (type: string, config: object, order = 0) => ({ type, config, order });

beforeEach(async () => {
  w = await closedProjectWorld();
  await prisma.communicationChannel.upsert({ where: { key: "in_app" }, create: { key: "in_app", name: "In-app", isEnabled: true }, update: { isEnabled: true } });
  templateId = (await prisma.pageTemplate.create({ data: { workspaceId: w.workspaceId, name: "Weekly notes", authorId: w.olaf.id, status: "published" } })).id;
  await publish("first");
});

async function publish(text: string, actions: object[] = []): Promise<string> {
  const made = await publishVersion(prisma, templateId, w.olaf.id, version(text, actions) as never);
  if ("error" in made) throw new Error(made.message);
  return (await prisma.pageTemplateVersion.findFirstOrThrow({ where: { templateId }, orderBy: { version: "desc" } })).id;
}
async function schedule(maker: { id: string }, over: object = {}): Promise<string> {
  const made = await createSchedule(prisma, w.workspaceId, maker.id, {
    templateId, name: "Mondays", cronExpression: "0 8 * * 1", timezone: "UTC", variableExpressions: {}, ...over,
  });
  if ("error" in made) throw new Error(made.message);
  return made.data.id;
}
const row = (id: string) => prisma.pageSchedule.findUniqueOrThrow({ where: { id } });
const said = (result: object) => ("error" in result ? `${String(result.error)}: ${"message" in result ? String(result.message) : ""}` : "ok");
const texts = async () => (await prisma.pageBlock.findMany({ where: { page: { title: "Weekly notes" } }, orderBy: { createdAt: "asc" } })).map((block) => block.plainText);
const leave = (person: { id: string }) => prisma.workspaceMember.updateMany({ where: { userId: person.id }, data: { isActive: false } });
const notices = (userId: string) => prisma.notification.findMany({ where: { userId, type: "scheduled_page" }, orderBy: { createdAt: "desc" } });

const NOT_MAKER = "FORBIDDEN: Only the person who made this schedule, an owner or an admin can change it.";

describe("the version of a schedule", () => {
  it("stays the one its maker chose, for the plan and for \"run now\", until they accept a newer one", async () => {
    const id = await schedule(w.lena);
    const second = await publish("second");
    expect(await processSchedule(prisma, await row(id))).toEqual({ outcome: "ran" });
    expect(said(await triggerSchedule(prisma, id, w.tarek.id))).toBe("ok");
    expect(await texts()).toEqual(["first", "first"]);

    for (const other of [w.tarek, w.olaf]) {
      expect(said(await updateSchedule(prisma, id, other.id, { acceptVersionId: second }))).toBe(
        other === w.olaf ? "FORBIDDEN: Only the person who made this schedule can accept a new version." : NOT_MAKER,
      );
    }
    const foreign = await prisma.pageTemplate.create({
      data: { workspaceId: w.workspaceId, name: "Else", authorId: w.lena.id, versions: { create: { version: 1, ...version("x") } } }, include: { versions: true },
    });
    expect(said(await updateSchedule(prisma, id, w.lena.id, { acceptVersionId: foreign.versions[0]!.id }))).toBe("NOT_FOUND: Version not found");
    expect(said(await updateSchedule(prisma, id, w.lena.id, { acceptVersionId: second }))).toBe("ok");
    await processSchedule(prisma, await row(id));
    expect(await texts()).toEqual(["first", "first", "second"]);
  });

  it("of an old schedule is the newest one of the day it was made", async () => {
    const id = await schedule(w.lena);
    await prisma.pageSchedule.update({ where: { id }, data: { versionId: null } });
    await publish("second");
    await processSchedule(prisma, await row(id));
    expect(await texts()).toEqual(["first"]);
  });
});

describe("changing a schedule", () => {
  it("is for its maker, an owner or an admin", async () => {
    const id = await schedule(w.lena);
    expect(said(await updateSchedule(prisma, id, w.tarek.id, { isActive: false }))).toBe(NOT_MAKER);
    expect(said(await deleteSchedule(prisma, id, w.tarek.id))).toBe(NOT_MAKER);
    expect(await row(id)).toMatchObject({ isActive: true, name: "Mondays" });
    expect(said(await updateSchedule(prisma, id, w.lena.id, { name: "Mine" }))).toBe("ok");
    expect(said(await updateSchedule(prisma, id, w.olaf.id, { isActive: false }))).toBe("ok");
    expect(await row(id)).toMatchObject({ isActive: false, name: "Mine" });
    expect(said(await deleteSchedule(prisma, id, w.olaf.id))).toBe("ok");
  });

  it("of somebody who left: an owner takes it over, with the version of now and in their own name", async () => {
    const id = await schedule(w.lena);
    const second = await publish("second");
    const still = "CONFLICT: Its maker is still here. Only the schedule of somebody who left can be taken over.";
    expect(said(await updateSchedule(prisma, id, w.olaf.id, { takeOver: true }))).toBe(still);
    await leave(w.lena);
    await processSchedule(prisma, await row(id));
    expect(said(await updateSchedule(prisma, id, w.olaf.id, { isActive: true }))).toBe("CONFLICT: Its maker has left. Take the schedule over to switch it on.");
    expect(said(await updateSchedule(prisma, id, w.tarek.id, { takeOver: true }))).toBe(NOT_MAKER);
    expect((await row(id)).isActive).toBe(false);
    expect(said(await updateSchedule(prisma, id, w.olaf.id, { takeOver: true }))).toBe("ok");
    expect(await row(id)).toMatchObject({ isActive: true, createdById: w.olaf.id, versionId: second });
    expect(await processSchedule(prisma, await row(id))).toEqual({ outcome: "ran" });
  });
});

describe("a run", () => {
  it("stops the schedule when its maker left or became a guest, and tells the owners once", async () => {
    const [left, guest] = [await schedule(w.lena), await schedule(w.tarek)];
    await leave(w.lena);
    await prisma.workspaceMember.updateMany({ where: { userId: w.tarek.id }, data: { role: "GUEST" } });
    const before = await prisma.page.count();
    for (const id of [left, guest]) {
      expect(await processSchedule(prisma, await row(id))).toEqual({ outcome: "maker_left" });
      expect(await row(id)).toMatchObject({ isActive: false, consecutiveFailures: 0, lastRunAt: null });
    }
    expect(await prisma.page.count()).toBe(before);
    const told = await notices(w.olaf.id);
    expect(told).toHaveLength(2);
    expect(told[0]).toMatchObject({ title: 'Schedule "Mondays" stopped' });
    expect(await notices(w.lena.id)).toHaveLength(0);
  });

  it("asks its maker's rights at the place and for every step, and says what was not done", async () => {
    await publish("tasks", [
      step("create_tasks", { projectId: w.a.projectId, tasks: [{ title: "Weekly task" }] }),
      step("create_tasks", { projectId: w.b.projectId, tasks: [{ title: "Weekly task" }] }, 1),
    ]);
    const id = await schedule(w.lena);
    expect(await processSchedule(prisma, await row(id))).toEqual({ outcome: "ran" });
    expect(await prisma.task.findMany({ where: { title: "Weekly task" }, select: { projectId: true } })).toEqual([{ projectId: w.a.projectId }]);
    expect((await notices(w.lena.id))[0]?.body).toBe("The page is there, but not every step was done. create_tasks: the project is not in this workspace");

    // Tarek sees every project until his role changes.
    const closed = await schedule(w.tarek, { targetProjectId: w.b.projectId });
    expect(await processSchedule(prisma, await row(closed))).toEqual({ outcome: "ran" });
    await prisma.workspaceMember.updateMany({ where: { userId: w.tarek.id }, data: { roleId: (await prisma.workspaceMember.findFirstOrThrow({ where: { userId: w.nils.id } })).roleId } });
    expect(await processSchedule(prisma, await row(closed))).toMatchObject({ outcome: "failed" });
  });
});

describe("the time of a schedule", () => {
  /** As if its time had come. */
  const due = async (id: string) => prisma.pageSchedule.update({ where: { id }, data: { nextRunAt: new Date(Date.now() - 60_000) } });
  const pages = () => prisma.page.count({ where: { title: "Weekly notes" } });

  it("is planned when it is saved, and again after each run", async () => {
    const id = await schedule(w.lena);
    const planned = (await row(id)).nextRunAt!;
    expect(planned.getTime()).toBeGreaterThan(Date.now());
    expect([planned.getUTCDay(), planned.getUTCHours(), planned.getUTCMinutes()]).toEqual([1, 8, 0]);
    await runScheduleTick(prisma);
    expect(await pages()).toBe(0);
    for (const run of [1, 2]) {
      await due(id);
      await runScheduleTick(prisma);
      await runScheduleTick(prisma);
      expect(await pages()).toBe(run);
      expect((await row(id)).nextRunAt).toEqual(planned);
    }
    // "Run now" makes a page and leaves the plan alone.
    await triggerSchedule(prisma, id, w.lena.id);
    expect((await row(id)).nextRunAt).toEqual(planned);
  });

  it("moves with the plan, and is new when it is switched on again", async () => {
    const id = await schedule(w.lena);
    await updateSchedule(prisma, id, w.lena.id, { cronExpression: "30 9 * * *", timezone: "Asia/Riyadh" });
    const planned = (await row(id)).nextRunAt!;
    expect([planned.getUTCHours(), planned.getUTCMinutes()]).toEqual([6, 30]);
    await due(id);
    await prisma.pageSchedule.update({ where: { id }, data: { isActive: false, consecutiveFailures: 3 } });
    await updateSchedule(prisma, id, w.lena.id, { isActive: true });
    expect(await row(id)).toMatchObject({ nextRunAt: planned, consecutiveFailures: 0 });
  });

  it("must be a plan that comes", async () => {
    const wrong = "VALIDATION: This plan has no next time, or runs more than once an hour. Use five fields and a time zone, such as \"0 9 * * 1\" and \"Europe/London\".";
    const input = { templateId, name: "Never", timezone: "UTC", variableExpressions: {} };
    expect(said(await createSchedule(prisma, w.workspaceId, w.lena.id, { ...input, cronExpression: "weekly" }))).toBe(wrong);
    expect(said(await createSchedule(prisma, w.workspaceId, w.lena.id, { ...input, cronExpression: "*/5 * * * *" }))).toBe(wrong);
    const id = await schedule(w.lena);
    expect(said(await updateSchedule(prisma, id, w.lena.id, { timezone: "Mars/Olympus" }))).toBe(wrong);
  });

  it("waits for the next time after a failure, and the third one stops it", async () => {
    const id = await schedule(w.lena);
    await prisma.pageTemplate.update({ where: { id: templateId }, data: { deletedAt: new Date() } });
    for (const failures of [1, 2, 3]) {
      await due(id);
      await runScheduleTick(prisma);
      await runScheduleTick(prisma);
      expect(await row(id)).toMatchObject({ consecutiveFailures: failures, isActive: failures < 3 });
    }
  });

  it("is planned for schedules from before, which ran once and stood still; one without a valid plan is stopped", async () => {
    const [old, broken] = [await schedule(w.lena), await schedule(w.lena)];
    await prisma.pageSchedule.update({ where: { id: old }, data: { nextRunAt: null, lastRunAt: new Date("2026-01-05") } });
    await prisma.pageSchedule.update({ where: { id: broken }, data: { nextRunAt: null, cronExpression: "weekly" } });
    await runScheduleTick(prisma);
    expect(await pages()).toBe(0);
    expect((await row(old)).nextRunAt!.getTime()).toBeGreaterThan(Date.now());
    expect((await row(broken)).isActive).toBe(false);
  });

  it("does not come in a deleted workspace", async () => {
    const id = await schedule(w.lena);
    await due(id);
    await prisma.workspace.update({ where: { id: w.workspaceId }, data: { deletedAt: new Date() } });
    await runScheduleTick(prisma);
    expect(await row(id)).toMatchObject({ isActive: true, consecutiveFailures: 0 });
    expect(await pages()).toBe(0);
  });
});
