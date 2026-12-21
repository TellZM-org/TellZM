import { describe, it, expect } from "vitest";
import Fastify from "fastify";
import type { FastifyRequest } from "fastify";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../__tests__/setup.js";
import baseRecordsRoute from "../base-records.route.js";

/**
 * Record links must stay inside one workspace.
 *
 * `POST /base-records/:recordId/links` vetted the SOURCE record (the route's
 * access guard) but took `targetRecordId` and `fieldId` from the body and only
 * checked that they existed. `GET /base-records/:recordId/links` then returns
 * `targetRecord.values` — so a caller could link their own record to ANY record
 * (a space entry, a data-table row) in ANY workspace, and read its values back.
 * The `field` include would likewise return the name of any foreign field.
 */

const sfx = () => Math.random().toString(36).slice(2, 9);
const VIC = /VICTIM-SECRET/;

type Ws = { userId: string; tableId: string; fieldId: string; recordId: string; record2Id: string };

async function seed(label: "att" | "vic"): Promise<Ws> {
  const s = sfx();
  const mark = label === "vic" ? "VICTIM-SECRET" : "ATTACKER-OWN";
  const user = await prisma.user.create({
    data: { clerkId: `c_${s}`, email: `${label}${s}@local`, name: label, updatedAt: new Date() },
  });
  const company = await prisma.company.create({ data: { name: `Co ${label}`, slug: `co-${s}` } });
  const ws = await prisma.workspace.create({
    data: { name: `WS ${label}`, slug: `ws-${s}`, companyId: company.id, updatedAt: new Date() },
  });
  await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: user.id, role: "OWNER", isActive: true } });
  const table = await prisma.baseTable.create({
    data: { workspaceId: ws.id, name: `${mark}-table`, createdById: user.id, updatedAt: new Date() },
  });
  const field = await prisma.baseField.create({
    data: { tableId: table.id, name: `${mark}-FIELD`, type: "text", config: {} as Prisma.InputJsonValue, position: 0, isPrimary: true },
  });
  const mk = (text: string) =>
    prisma.baseRecord.create({
      data: { tableId: table.id, createdById: user.id, values: { [field.id]: text } as Prisma.InputJsonValue },
    });
  const r1 = await mk(`${mark}-ROW-1`);
  const r2 = await mk(`${mark}-ROW-2`);
  return { userId: user.id, tableId: table.id, fieldId: field.id, recordId: r1.id, record2Id: r2.id };
}

let actingUserId = "";
async function call(method: "GET" | "POST", url: string, payload?: unknown) {
  const app = Fastify();
  app.decorate("prisma", prisma);
  app.decorateRequest("user", null);
  app.addHook("onRequest", async (request: FastifyRequest) => {
    request.user = await prisma.user.findUnique({ where: { id: actingUserId } });
  });
  await app.register(baseRecordsRoute);
  await app.ready();
  try {
    return await app.inject({ method, url, ...(payload !== undefined ? { payload: payload as Record<string, unknown> } : {}) });
  } finally {
    await app.close();
  }
}

describe("base-record links — confined to the source record's workspace", () => {
  it("refuses to link my record to a record of ANOTHER workspace, and creates nothing", async () => {
    const att = await seed("att");
    const vic = await seed("vic");
    actingUserId = att.userId;

    const res = await call("POST", `/base-records/${att.recordId}/links`, { fieldId: att.fieldId, targetRecordId: vic.recordId });

    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(res.statusCode).toBeLessThan(500);
    expect(await prisma.baseRecordLink.count({ where: { sourceRecordId: att.recordId } })).toBe(0);
    // ...and listing my links therefore cannot surface the victim's values.
    const list = await call("GET", `/base-records/${att.recordId}/links`);
    expect(list.body).not.toMatch(VIC);
  });

  it("refuses a fieldId that belongs to ANOTHER workspace (its name would be echoed back)", async () => {
    const att = await seed("att");
    const vic = await seed("vic");
    actingUserId = att.userId;

    const res = await call("POST", `/base-records/${att.recordId}/links`, { fieldId: vic.fieldId, targetRecordId: att.record2Id });

    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(res.statusCode).toBeLessThan(500);
    expect(await prisma.baseRecordLink.count({ where: { sourceRecordId: att.recordId } })).toBe(0);
    const list = await call("GET", `/base-records/${att.recordId}/links`);
    expect(list.body).not.toMatch(VIC);
  });

  it("control: linking two records of the SAME workspace still works and lists", async () => {
    const att = await seed("att");
    actingUserId = att.userId;

    const res = await call("POST", `/base-records/${att.recordId}/links`, { fieldId: att.fieldId, targetRecordId: att.record2Id });
    expect(res.statusCode, res.body.slice(0, 160)).toBe(201);

    const list = await call("GET", `/base-records/${att.recordId}/links`);
    expect(list.statusCode).toBe(200);
    expect(list.body).toContain("ATTACKER-OWN-ROW-2");
  });
});
