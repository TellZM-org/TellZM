import { beforeEach, describe, expect, it, vi } from "vitest";

process.env["RESEND_API_KEY"] ??= "re_test_closed_notifications";
const mocks = vi.hoisted(() => ({ send: vi.fn(async () => ({ data: { id: "mail" }, error: null })), queue: vi.fn(async () => true) }));
vi.mock("resend", () => ({ Resend: class { emails = { send: mocks.send }; } }));
vi.mock("../mail/queue.js", () => ({ queueEmailJob: mocks.queue }));

import { prisma } from "../../__tests__/setup.js";
import { closedProjectWorld, type ClosedProjectWorld } from "../../routes/__tests__/closed-project-world.js";
import { processEmailJob } from "../../workers/email.worker.js";
import { remindExperts } from "../../workers/wiki-staleness.worker.js";
import { dispatchNotification } from "../notification-dispatcher.service.js";
import { createNotification, getNotifications, markRead } from "../notification.service.js";
import type { NotificationAbout } from "../notification-about.js";

// Spec 086, R8: a message about something closed is not made, not sent, and later not readable any more.

let w: ClosedProjectWorld;
beforeEach(async () => {
  w = await closedProjectWorld();
  await prisma.notification.deleteMany();
  mocks.send.mockClear();
  mocks.queue.mockClear();
});

const everybody = () => [w.olaf, w.lena, w.tarek, w.gina, w.nils].map(({ id }) => id);
const tell = (about: NotificationAbout, userIds = everybody()) =>
  createNotification(prisma, { userIds, type: "test", title: "ZZCLOSED", body: "ZZCLOSED text", data: { url: "/ZZCLOSED" }, about });
const names = (ids: Set<string>) => [w.olaf, w.lena, w.tarek, w.gina, w.nils].filter(({ id }) => ids.has(id)).map(({ name }) => name);
const list = async (userId: string) => (await getNotifications(prisma, userId, {})).data;

describe("who is told", () => {
  it("only people who can open the project, the task or the page", async () => {
    const { workspaceId } = w;
    expect(names(await tell({ workspaceId, projectId: w.c.projectId }))).toEqual(["Olaf", "Tarek"]);
    expect(names(await tell({ workspaceId, projectId: w.a.projectId }))).toEqual(["Olaf", "Lena", "Tarek", "Gina"]);
    expect(names(await tell({ workspaceId, taskId: w.assignedChildId }))).toEqual(["Olaf", "Lena", "Tarek"]);
    expect(names(await tell({ pageId: w.c.pageId }))).toEqual(["Olaf", "Tarek"]);
    expect(names(await tell({ workspaceId }))).toHaveLength(5);
    expect(names(await tell(null))).toHaveLength(5);
  });

  it("the dispatcher uses no channel for somebody it is closed to", async () => {
    const send = (userId: string) =>
      dispatchNotification(prisma, {
        typeKey: "comment_mention", userId, workspaceId: w.workspaceId, title: "ZZCLOSED",
        about: { workspaceId: w.workspaceId, taskId: w.c.taskId },
      });
    expect(await send(w.lena.id)).toMatchObject({ channelsAttempted: [], channelsSent: [] });
    expect(await list(w.lena.id)).toEqual([]);
    expect(mocks.queue).not.toHaveBeenCalled();

    expect((await send(w.tarek.id)).channelsSent).toEqual(expect.arrayContaining(["in_app", "email"]));
    expect(await list(w.tarek.id)).toMatchObject([{ projectId: w.c.projectId, taskId: w.c.taskId, title: "ZZCLOSED" }]);
    expect(mocks.queue).toHaveBeenCalledWith(
      "send-email",
      expect.objectContaining({ about: { workspaceId: w.workspaceId, taskId: w.c.taskId } }),
      expect.anything(),
    );
  });

  it("an email that waited is not sent when the task has closed since", async () => {
    const mail = (userId: string) => ({
      type: "task.watched_update", userId, to: "somebody@example.test", title: "ZZCLOSED",
      about: { workspaceId: w.workspaceId, taskId: w.c.taskId },
    });
    expect(await processEmailJob(mail(w.lena.id))).toMatchObject({ sent: false, skipped: "closed" });
    expect(mocks.send).not.toHaveBeenCalled();
    expect(await processEmailJob(mail(w.tarek.id))).toMatchObject({ sent: true });
  });

  it("the expert of wiki pages hears of the pages they can read", async () => {
    // The wiki of the world has a page of A and one of B.
    await prisma.wiki.update({ where: { id: w.wikiId }, data: { reviewCadenceDays: 1 } });
    await prisma.wikiPage.updateMany({ where: { wikiId: w.wikiId }, data: { expertOwnerId: w.lena.id } });
    await remindExperts(prisma);
    expect(await list(w.lena.id)).toMatchObject([{ title: '1 page(s) in "Handbook" need review', body: "Overdue: ZZOPEN subpage" }]);
  });
});

describe("the list of a person", () => {
  const CLOSED = { title: "About a project you cannot open", body: null, data: null, projectId: null, taskId: null, closed: true };
  const joinC = () => prisma.projectMember.create({ data: { projectId: w.c.projectId, userId: w.lena.id } });
  const leaveC = () => prisma.projectMember.deleteMany({ where: { projectId: w.c.projectId, userId: w.lena.id } });

  it("keeps an entry about something that has closed, without text and link, until it opens again", async () => {
    const { workspaceId } = w;
    const lena = [w.lena.id];
    await joinC();
    await tell({ workspaceId, projectId: w.c.projectId }, lena);
    await tell({ workspaceId, taskId: w.c.taskId }, lena);
    await tell({ pageId: w.c.pageId }, lena);
    await tell({ workspaceId, taskId: w.assignedId }, lena);
    await tell({ workspaceId }, lena);
    expect((await list(w.lena.id)).filter((entry) => entry.closed)).toEqual([]);

    await leaveC();
    const seen = await list(w.lena.id);
    const closed = seen.filter((entry) => entry.closed);
    expect(seen).toHaveLength(5);
    expect(closed).toHaveLength(3);
    for (const entry of closed) expect(entry).toMatchObject(CLOSED);
    // Marking one as read answers with the entry: the same rule.
    expect(await markRead(prisma, closed[0]!.id, w.lena.id)).toMatchObject({ data: { ...CLOSED, isRead: true } });

    await joinC();
    expect((await list(w.lena.id)).filter((entry) => entry.closed)).toEqual([]);
  });

  it("asks the project when the task is gone, and the project of today when the task was moved", async () => {
    const { workspaceId } = w;
    await joinC();
    await tell({ workspaceId, taskId: w.c.secondId }, [w.lena.id, w.olaf.id]);
    await tell({ workspaceId, taskId: w.c.taskId }, [w.lena.id, w.olaf.id]);
    await leaveC();
    await prisma.task.update({ where: { id: w.c.taskId }, data: { projectId: w.a.projectId } });
    await prisma.taskLink.deleteMany({ where: { targetTaskId: w.c.secondId } });
    await prisma.task.delete({ where: { id: w.c.secondId } });
    expect((await list(w.lena.id)).map((entry) => entry.closed ?? false)).toEqual([false, true]);
    expect((await list(w.olaf.id)).map((entry) => entry.closed ?? false)).toEqual([false, false]);
  });

  it("whoever sees a project reads entries about its deleted things", async () => {
    await tell({ workspaceId: w.workspaceId, taskId: w.a.deletedTaskId }, [w.gina.id]);
    await tell({ pageId: w.a.pageId }, [w.gina.id]);
    await prisma.page.update({ where: { id: w.a.pageId }, data: { deletedAt: new Date() } });
    expect((await list(w.gina.id)).map((entry) => entry.closed ?? false)).toEqual([false, false]);
  });
});
