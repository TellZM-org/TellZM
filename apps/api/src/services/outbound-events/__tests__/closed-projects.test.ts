import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../../__tests__/setup.js";
import { accessWorld, type AccessWorld } from "../../project-access/__tests__/world.js";
import { updateTask } from "../../task.service.js";
import { getWebhookDeliveries, updateWebhookEndpoint } from "../../integration.service.js";

const queued = vi.hoisted(() => ({ endpointIds: [] as string[], data: new Map<string, Record<string, unknown>>() }));
vi.mock("../../../lib/queues.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/queues.js")>()),
  outboundEventsQueue: { 
    add: vi.fn(async (_name: string, job: { endpointId: string; payload: { data: Record<string, unknown> } }) => {
      queued.endpointIds.push(job.endpointId);
      queued.data.set(job.endpointId, job.payload.data);
    }),
  },
}));
const { emitEvent } = await import("../event-bus.js");
const { deliverEvent } = await import("../outbound-events.service.js");

// A subscription sends what its creator can open (spec 086, T038): asked when the event happens and before each attempt.

let received = 0;
const server = http.createServer((_req, res) => {
  received += 1;
  res.writeHead(200).end("ok");
});
beforeAll(() => new Promise<void>((done) => server.listen(0, "127.0.0.1", done)));
afterAll(() => new Promise<void>((done) => server.close(() => done())));

let w: AccessWorld;
let lena: string;
let open: string;
let closed: string;
beforeEach(async () => {
  queued.endpointIds = [];
  queued.data.clear();
  received = 0;
  w = await accessWorld();
  lena = await w.person("Lena", { view: "own" });
  open = await w.project([lena]);
  closed = await w.project();
});

async function subscription(createdById: string | null, eventType = "task.updated") {
  const { port } = server.address() as AddressInfo;
  const row = await prisma.webhookEndpoint.create({
    data: {
      workspaceId: w.workspaceId,
      createdById,
      name: "Subscription",
      secret: "secret",
      url: `http://127.0.0.1:${port}/`,
      events: [eventType],
      isInbound: false,
      subscriptionEventType: eventType,
    },
  });
  return row.id;
}

async function giveRights(userId: string, capabilities: Prisma.InputJsonObject) {
  await prisma.workspaceRole.updateMany({ where: { members: { some: { userId } } }, data: { capabilities } });
}

/** Things of the workspace that belong to no project. */
async function things() {
  const { workspaceId, owner } = w;
  const slug = () => Math.random().toString(36).slice(2);
  const table = async () => (await prisma.baseTable.create({ data: { workspaceId, name: "Table", createdById: owner } })).id;
  return {
    table,
    form: async (createdById: string) =>
      (await prisma.form.create({ data: { workspaceId, name: "Form", slug: slug(), tableId: await table(), fields: [], fieldMappings: {}, createdById } })).id,
    calendar: async (createdById: string, scope: "PERSONAL" | "WORKSPACE") =>
      (await prisma.subCalendar.create({ data: { workspaceId, name: "Calendar", color: "#112233", scope, createdById } })).id,
  };
}

const taskRow = (id: string) => prisma.task.findUniqueOrThrow({ where: { id } });
const page = (projectId: string) =>
  prisma.page.create({ data: { workspaceId: w.workspaceId, projectId, ownerId: w.owner, title: "ZZCLOSED page" } });

describe("when an event happens", () => {
  it("only the subscriptions whose creator can open the task get it", async () => {
    const lenas = await subscription(lena);
    const olafs = await subscription(w.owner);
    const former = await subscription(await w.person("Gone", { view: "workspace", isActive: false }));
    const withoutCreator = await subscription(null);

    await emitEvent(prisma, w.workspaceId, "task.updated", await taskRow(await w.task(closed)));
    expect(queued.endpointIds).toEqual([olafs]);

    for (const task of [await w.task(open), await w.task(closed, { assigneeId: lena })]) {
      queued.endpointIds = [];
      await emitEvent(prisma, w.workspaceId, "task.updated", await taskRow(task));
      expect(queued.endpointIds.sort(), `not ${former} of somebody who left, not ${withoutCreator}`).toEqual([lenas, olafs].sort());
    }
  });

  it("a changed task names the tasks it is linked to where the creator can open them, and no project it was in", async () => {
    const [lenas, olafs] = [await subscription(lena), await subscription(w.owner)];
    const [task, near, far] = [await w.task(open), await w.task(open, { title: "Near" }), await w.task(closed, { title: "ZZCLOSED far" })];
    await prisma.taskLink.createMany({ data: [near, far].map((targetTaskId) => ({ sourceTaskId: task, targetTaskId, linkType: "RELATED" as const })) });
    await prisma.activityLog.create({ data: { taskId: task, actorId: w.owner, type: "moved_project", before: closed, after: open } });

    const result = await updateTask(prisma, task, w.owner, { title: "Renamed" });
    expect(JSON.stringify(result)).not.toContain(closed);
    await expect.poll(() => queued.data.size).toBe(2);
    const targets = (id: string) => (queued.data.get(id)?.["links"] as { target?: { title: string } }[]).map((link) => link.target?.title ?? null);
    expect([targets(olafs).sort(), targets(lenas)].map((list) => new Set(list))).toEqual([new Set(["Near", "ZZCLOSED far"]), new Set(["Near", null])]);
    expect(JSON.stringify(queued.data.get(lenas))).not.toMatch(new RegExp(`ZZCLOSED|${closed}|${far}`));
  });

  it("the same for new projects, pages and comments on pages; a form answer has no project", async () => {
    const cases = [
      ["project.created", { id: closed }, { id: open }],
      ["page.published", { id: "row", pageId: (await page(closed)).id }, { id: "row", pageId: (await page(open)).id }],
      ["comment.added", { pageId: (await page(closed)).id }, { pageId: (await page(open)).id }],
    ] as const;
    for (const [eventType, about, openOne] of cases) {
      const lenas = await subscription(lena, eventType);
      await emitEvent(prisma, w.workspaceId, eventType, about);
      expect(queued.endpointIds, eventType).not.toContain(lenas);
      await emitEvent(prisma, w.workspaceId, eventType, openOne);
      expect(queued.endpointIds, eventType).toContain(lenas);
    }
  });

  it("an answer, a record and a calendar entry go to makers who can open their form, table and calendar (spec 088)", async () => {
    const guest = await w.person("Gast", { type: "GUEST", view: "own" });
    const { form, table, calendar } = await things();
    await giveRights(lena, { view_projects: "own", manage_form_submissions: "own" });
    const cases = [
      // [event, about, does Lena get it, does the guest]
      ["form.submitted", { formId: await form(w.owner), values: {} }, false, false],
      ["form.submitted", { formId: await form(lena), values: {} }, true, false],
      ["record.upserted", { tableId: await table() }, true, false],
      ["calendar.event.created", { subCalendarId: await calendar(w.owner, "PERSONAL") }, false, false],
      ["calendar.event.created", { subCalendarId: await calendar(w.owner, "WORKSPACE") }, true, true],
    ] as const;
    for (const [eventType, about, lenaGets, guestGets] of cases) {
      queued.endpointIds = [];
      const [lenas, olafs, guests] = [await subscription(lena, eventType), await subscription(w.owner, eventType), await subscription(guest, eventType)];
      await emitEvent(prisma, w.workspaceId, eventType, about);
      const expected = [olafs, ...(lenaGets ? [lenas] : []), ...(guestGets ? [guests] : [])];
      expect(queued.endpointIds.sort(), `${eventType} ${JSON.stringify(about)}`).toEqual(expected.sort());
      queued.endpointIds = [];
      await emitEvent(prisma, w.workspaceId, eventType, {});
      expect(queued.endpointIds, `${eventType} without an id`).toEqual([]);
      await prisma.webhookEndpoint.deleteMany({ where: { workspaceId: w.workspaceId } });
    }
  });
});

describe("before each delivery", () => {
  const deliver = async (endpointId: string, taskId: string, attemptNumber: number) =>
    deliverEvent(prisma, endpointId, {
      event: "task.updated",
      workspaceId: w.workspaceId,
      emittedAt: new Date().toISOString(),
      attemptNumber,
      data: await taskRow(taskId),
    });

  it("a retry after the project was closed sends nothing, and it is no failure of the address", async () => {
    vi.stubEnv("OUTBOUND_ALLOWED_HOSTS", "127.0.0.1");
    const endpointId = await subscription(lena);
    const task = await w.task(open);
    expect(await deliver(endpointId, task, 1)).toMatchObject({ ok: true });
    expect(received).toBe(1);

    await prisma.projectMember.deleteMany({ where: { projectId: open, userId: lena } });
    expect(await deliver(endpointId, task, 2)).toMatchObject({ ok: false, status: null });
    expect(received).toBe(1);
    expect(await prisma.webhookDelivery.count({ where: { endpointId } })).toBe(1);
    expect(await prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: endpointId } })).toMatchObject({ failureCount: 0, disabledAt: null });
    vi.unstubAllEnvs();
  });
});

describe("the address", () => {
  it("whoever sets a new one becomes the creator; another change keeps the creator", async () => {
    const endpointId = await subscription(w.owner);
    const url = "https://example.com/first";
    await prisma.webhookEndpoint.update({ where: { id: endpointId }, data: { url } });
    const creator = async () => (await prisma.webhookEndpoint.findUniqueOrThrow({ where: { id: endpointId } })).createdById;
    await prisma.workspaceRole.updateMany({
      where: { members: { some: { userId: lena } } },
      data: { capabilities: { view_projects: "own", manage_integrations: "workspace" } },
    });

    expect(await updateWebhookEndpoint(prisma, endpointId, lena, { name: "New name", url })).toMatchObject({ data: { name: "New name" } });
    expect(await creator()).toBe(w.owner);
    expect(await updateWebhookEndpoint(prisma, endpointId, lena, { url: "https://example.com/new" })).toMatchObject({ data: { url: "https://example.com/new" } });
    expect(await creator()).toBe(lena);
  });
});

describe("the delivery log", () => {
  it("shows what was sent only to people who can open it; every attempt stays in the list", async () => {
    const endpointId = await subscription(w.owner);
    const sent = async (event: string, data: Prisma.InputJsonValue) =>
      prisma.webhookDelivery.create({ data: { endpointId, event, payload: { event, data }, statusCode: 200, response: "ZZCLOSED answer" } });
    const about = async (taskId: string, title: string) => ({ id: taskId, title, projectId: (await taskRow(taskId)).projectId });
    await sent("task.updated", await about(await w.task(closed), "ZZCLOSED task"));
    await sent("task.deleted", { id: "gone", projectId: closed, title: "ZZCLOSED gone" });
    await sent("project.created", { id: closed, name: "ZZCLOSED project" });
    await sent("page.published", { id: "row", pageId: (await page(closed)).id, pageTitle: "ZZCLOSED page" });
    await prisma.webhookDelivery.create({ data: { endpointId, event: "workflow.action", payload: { text: "ZZCLOSED text" }, statusCode: 200 } });
    await prisma.webhookDelivery.updateMany({ where: { endpointId }, data: { createdAt: new Date(Date.now() - 60_000) } });
    await sent("task.updated", await about(await w.task(closed, { assigneeId: lena }), "My task"));
    await sent("task.updated", await about(await w.task(open), "Open task"));

    const seen = await getWebhookDeliveries(prisma, endpointId, lena);
    if ("error" in seen) throw new Error(seen.message);
    expect(seen.data).toHaveLength(7);
    expect(seen.data.filter((row) => row.contentHidden === true)).toHaveLength(5);
    for (const row of seen.data) {
      if (row.contentHidden === true) expect(row).toMatchObject({ payload: null, response: null, statusCode: 200 });
      else expect(JSON.stringify(row.payload)).toMatch(/My task|Open task/);
    }
    const all = await getWebhookDeliveries(prisma, endpointId, w.owner);
    expect(all).toMatchObject({ data: expect.arrayContaining([expect.objectContaining({ event: "workflow.action", payload: { text: "ZZCLOSED text" } })]) });
  });

  it("somebody who sees every project does not see answers, private calendars and texts of workflows without the right (spec 088)", async () => {
    const mia = await w.person("Mia", { view: "workspace" });
    const { form, table, calendar } = await things();
    const endpointId = await subscription(w.owner);
    const sent = async (event: string, data: Prisma.InputJsonObject) =>
      prisma.webhookDelivery.create({ data: { endpointId, event, payload: { event, data }, statusCode: 200, response: "answer" } });
    await sent("form.submitted", { formId: await form(w.owner), values: { name: "ZZ" } });
    await sent("calendar.event.created", { subCalendarId: await calendar(w.owner, "PERSONAL"), title: "ZZ" });
    await prisma.webhookDelivery.create({ data: { endpointId, event: "workflow.action", payload: { text: "ZZ" }, statusCode: 200 } });
    await sent("record.upserted", { tableId: await table() });
    await sent("project.created", { id: closed });

    const hidden = async (userId: string) => {
      const seen = await getWebhookDeliveries(prisma, endpointId, userId);
      if ("error" in seen) throw new Error(seen.message);
      for (const row of seen.data) if (row.contentHidden === true) expect(row).toMatchObject({ payload: null, response: null });
      return seen.data.flatMap((row) => (row.contentHidden === true ? [row.event] : [])).sort();
    };
    expect(await hidden(mia)).toEqual(["calendar.event.created", "form.submitted", "workflow.action"]);
    expect(await hidden(w.owner)).toEqual([]);
    await giveRights(mia, { view_projects: "workspace", manage_form_submissions: "workspace" });
    expect(await hidden(mia), "the text of a workflow needs the right to integrations too").toEqual(["calendar.event.created", "workflow.action"]);
    await giveRights(mia, { view_projects: "workspace", manage_form_submissions: "workspace", manage_integrations: true });
    expect(await hidden(mia)).toEqual(["calendar.event.created"]);
  });

  it("what others sent to an inbound address is no project content", async () => {
    const inbound = await prisma.webhookEndpoint.create({
      data: { workspaceId: w.workspaceId, name: "In", secret: "s", events: [], isInbound: true },
    });
    await prisma.webhookDelivery.create({ data: { endpointId: inbound.id, event: "push", payload: { ref: "main" }, statusCode: 200 } });
    expect(await getWebhookDeliveries(prisma, inbound.id, lena)).toMatchObject({ data: [{ payload: { ref: "main" } }] });
  });
});
