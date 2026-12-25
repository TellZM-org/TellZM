import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../__tests__/setup.js";
import { accessWorld, type AccessWorld } from "../../services/project-access/__tests__/world.js";
import { processWebhookDelivery } from "../webhook-processor.worker.js";

// An integration that writes tasks reaches the projects its creator can open (spec 086, T039).

const queue = { addBulk: async (batch: unknown[]) => batch } as never;

let w: AccessWorld;
let lena: string;
let open: string;
let closed: string;
beforeEach(async () => {
  w = await accessWorld();
  lena = await w.person("Lena", { view: "own" });
  closed = await w.project([], { name: "ZZCLOSED project" });
  open = await w.project([lena]);
});

/** An integration of this person, and a function that lets a record come in. */
async function integration(createdById: string) {
  const { id } = await prisma.integration.create({
    data: {
      workspaceId: w.workspaceId,
      provider: "GENERIC_REST",
      name: "Orders",
      config: {},
      credentials: {},
      createdById,
      mappings: { create: { direction: "INBOUND", sourceEntity: "order", targetEntity: "task", fieldMap: { title: "title", project: "projectId" } } },
    },
  });
  const endpoint = await prisma.webhookEndpoint.create({ data: { workspaceId: w.workspaceId, name: "In", secret: "s", events: [] } });
  const receive = async (payload: Prisma.InputJsonObject) => {
    const delivery = await prisma.webhookDelivery.create({ data: { endpointId: endpoint.id, event: "inbound", payload } });
    const { mappedRecords } = await processWebhookDelivery(prisma, { deliveryId: delivery.id, endpointId: endpoint.id, payload }, { queue });
    const logs = await prisma.integrationSyncLog.findMany({ where: { integrationId: id }, orderBy: { startedAt: "asc" } });
    return { mappedRecords, reasons: logs.map((log) => (log.errors as { error: string }[] | null)?.[0]?.error) };
  };
  return { id, receive };
}

const tasksIn = (projectId: string) => prisma.task.findMany({ where: { projectId }, select: { id: true, title: true } });

describe("a record that names a project", () => {
  it("closed to the creator: no task, and the log says why with the words for a missing project", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { receive } = await integration(lena);
    const { mappedRecords, reasons: [reason] } = await receive({ id: "1", title: "Order", project: closed });
    expect(mappedRecords).toBe(0);
    expect(await tasksIn(closed)).toEqual([]);
    expect(reason).toEqual(expect.any(String));
    expect((await receive({ id: "2", title: "Order", project: "missing" })).reasons).toEqual([reason, reason]);
  });

  it("open to the creator: the task is made there, and nothing stands in the log", async () => {
    expect(await (await integration(lena)).receive({ id: "1", title: "Order", project: open })).toEqual({ mappedRecords: 1, reasons: [] });
    expect(await tasksIn(open)).toMatchObject([{ title: "Order" }]);
    await prisma.integration.deleteMany({ where: { createdById: lena } });
    expect(await (await integration(w.owner)).receive({ id: "2", title: "Big order", project: closed })).toEqual({ mappedRecords: 1, reasons: [] });
    expect(await tasksIn(closed)).toMatchObject([{ title: "Big order" }]);
  });
});

describe("a record that names no project", () => {
  it("goes into an open project, never into a closed one; without an open project it is refused", async () => {
    const { receive } = await integration(lena);
    expect((await receive({ id: "1", title: "Order" })).mappedRecords).toBe(1);
    expect(await tasksIn(open)).toHaveLength(1);
    await prisma.projectMember.deleteMany({ where: { userId: lena } });
    expect(await receive({ id: "2", title: "Second" })).toMatchObject({ mappedRecords: 0, reasons: [expect.any(String)] });
    expect(await tasksIn(closed)).toEqual([]);
  });

  it("the task it made before is changed only while the creator can open it", async () => {
    const { receive } = await integration(lena);
    await receive({ id: "1", title: "Order" });
    await receive({ id: "1", title: "Order, changed" });
    expect(await tasksIn(open)).toMatchObject([{ title: "Order, changed" }]);
    await prisma.projectMember.deleteMany({ where: { userId: lena } });
    const refused = await receive({ id: "1", title: "Third" });
    expect(refused).toMatchObject({ mappedRecords: 0, reasons: [expect.any(String)] });
    expect(await tasksIn(open)).toMatchObject([{ title: "Order, changed" }]);
    const [task] = await tasksIn(open);
    await prisma.task.update({ where: { id: task!.id }, data: { assigneeId: lena } });
    expect((await receive({ id: "1", title: "Fourth" })).mappedRecords).toBe(1);
  });
});

it("goes on when its creator leaves, with what the workspace owner can open", async () => {
  const { receive } = await integration(lena);
  await receive({ id: "1", title: "Order", project: open });
  await prisma.workspaceMember.updateMany({ where: { userId: lena }, data: { isActive: false } });
  expect(await receive({ id: "1", title: "Order, changed", project: open })).toEqual({ mappedRecords: 1, reasons: [] });
  expect(await receive({ id: "2", title: "New", project: open })).toEqual({ mappedRecords: 1, reasons: [] });
  expect((await tasksIn(open)).map(({ title }) => title).sort()).toEqual(["New", "Order, changed"]);
});
