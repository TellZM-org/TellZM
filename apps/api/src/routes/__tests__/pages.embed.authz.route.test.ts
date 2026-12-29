import { describe, it, expect } from "vitest";
import Fastify from "fastify";
import type { FastifyRequest } from "fastify";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../__tests__/setup.js";
import pagesRoute from "../pages.route.js";

/**
 * Cross-workspace access control on page embeds (`GET /pages/:pageId/embeds/:blockId/data`).
 *
 * An embed block carries `{ sourceType, sourceId }` and the service loaded that
 * source by id alone. Anyone who could write a block on a page of THEIR OWN
 * workspace could therefore point it at another workspace's space / table /
 * project / report / routine and read it back through their own page. Separately,
 * the route authorised `:pageId` but loaded `:blockId` independently, so a caller
 * could pair a page they may view with a block that lives on a page they may not.
 *
 * Each case authenticates a real user of workspace "att" and asks for data that
 * belongs to workspace "vic": nothing of vic's may come back. The control proves
 * a legitimate embed of the caller's OWN data still renders.
 */

const sfx = () => Math.random().toString(36).slice(2, 9);
/** Victim-specific: the attacker's own data must not trip the leak check. */
const VIC = /VICTIM-SECRET/;

type Source = { space: string; table: string; project: string; report: string; routine: string };
type Ws = {
  workspaceId: string;
  userId: string;
  pageId: string;
  source: Source;
  blockFor: (sourceType: string, sourceId: string) => Promise<string>;
};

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

  // A data table with one record, and a space (its own table) with one entry.
  const mkTable = async (name: string) => {
    const t = await prisma.baseTable.create({
      data: { workspaceId: ws.id, name, createdById: user.id, updatedAt: new Date() },
    });
    const f = await prisma.baseField.create({
      data: { tableId: t.id, name: "Name", type: "text", config: {} as Prisma.InputJsonValue, position: 0, isPrimary: true },
    });
    await prisma.baseTable.update({ where: { id: t.id }, data: { primaryFieldId: f.id } });
    await prisma.baseRecord.create({
      data: { tableId: t.id, createdById: user.id, values: { [f.id]: `${mark}-ROW` } as Prisma.InputJsonValue },
    });
    return t;
  };
  const dataTable = await mkTable(`${mark}-table`);
  const spaceTable = await mkTable(`__space_${s}`);
  const space = await prisma.space.create({
    data: { workspaceId: ws.id, tableId: spaceTable.id, name: `${mark}-space`, slug: `sp-${s}`, createdById: user.id },
  });
  const project = await prisma.project.create({
    data: { workspaceId: ws.id, name: `${mark}-project`, slug: `pr-${s}`, updatedAt: new Date() },
  });
  await prisma.task.create({
    data: {
      title: `${mark}-TASK`, projectId: project.id, workspaceId: ws.id, creatorId: user.id,
      priority: "NONE", status: "todo", sortOrder: 0, globalSortOrder: 0,
    },
  });
  const report = await prisma.report.create({ data: { workspaceId: ws.id, name: `${mark}-report`, createdById: user.id } });
  const routine = await prisma.routine.create({
    data: { workspaceId: ws.id, creatorId: user.id, name: `${mark}-routine`, startDate: new Date(), frequency: "DAILY" },
  });

  const page = await prisma.page.create({
    data: { workspaceId: ws.id, ownerId: user.id, title: `${mark}-page`, status: "draft" },
  });
  const blockFor = async (sourceType: string, sourceId: string) =>
    (await prisma.pageBlock.create({
      data: {
        pageId: page.id, type: "embed", content: {}, position: 0, createdById: user.id,
        props: { sourceType, sourceId } as Prisma.InputJsonValue,
      },
    })).id;

  return {
    workspaceId: ws.id, userId: user.id, pageId: page.id, blockFor,
    source: { space: space.id, table: dataTable.id, project: project.id, report: report.id, routine: routine.id },
  };
}

let actingUserId = "";
async function getEmbed(pageId: string, blockId: string) {
  const app = Fastify();
  app.decorate("prisma", prisma);
  app.decorateRequest("user", null);
  app.addHook("onRequest", async (request: FastifyRequest) => {
    request.user = await prisma.user.findUnique({ where: { id: actingUserId } });
  });
  await app.register(pagesRoute);
  await app.ready();
  try {
    return await app.inject({ method: "GET", url: `/pages/${pageId}/embeds/${blockId}/data` });
  } finally {
    await app.close();
  }
}

describe("page embeds — an embed cannot read another workspace's data", () => {
  const SOURCES: Array<[string, keyof Source]> = [
    ["space", "space"],
    ["base_table", "table"],
    ["project", "project"],
    ["report", "report"],
    ["routine", "routine"],
  ];

  it.each(SOURCES)("my page embedding the victim's %s returns none of the victim's data", async (sourceType, key) => {
    const att = await seed("att");
    const vic = await seed("vic");
    actingUserId = att.userId;
    const block = await att.blockFor(sourceType, vic.source[key]);

    const res = await getEmbed(att.pageId, block);

    expect(res.body, `${sourceType} embed leaked the victim's data`).not.toMatch(VIC);
  });

  it("my page + the VICTIM's block id is refused and returns nothing of theirs", async () => {
    const att = await seed("att");
    const vic = await seed("vic");
    actingUserId = att.userId;
    // The victim's own embed of their own space, on the victim's own page.
    const victimBlock = await vic.blockFor("space", vic.source.space);

    // I may view MY page; the block is not on it.
    const res = await getEmbed(att.pageId, victimBlock);

    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(res.body).not.toMatch(VIC);
  });

  it("control: an embed of the caller's OWN space, table and project still renders", async () => {
    const att = await seed("att");
    actingUserId = att.userId;
    for (const [sourceType, key] of [["space", "space"], ["base_table", "table"], ["project", "project"]] as const) {
      const block = await att.blockFor(sourceType, att.source[key]);
      const res = await getEmbed(att.pageId, block);
      expect(res.statusCode, `${sourceType}: ${res.body.slice(0, 160)}`).toBe(200);
      expect(res.body, `${sourceType} should return the caller's own data`).toContain("ATTACKER-OWN");
    }
  });
});

describe("page embeds — the reader's own rights count (spec 088)", () => {
  async function readerOf(ws: Ws, role: "MEMBER" | "GUEST"): Promise<string> {
    const s = sfx();
    const user = await prisma.user.create({ data: { clerkId: `c_${s}`, email: `reader-${s}@example.test`, name: "Reader", updatedAt: new Date() } });
    await prisma.workspaceMember.create({ data: { workspaceId: ws.workspaceId, userId: user.id, role, isActive: true } });
    await prisma.pagePermission.create({ data: { pageId: ws.pageId, subjectType: "user", subjectId: user.id, level: "view", grantedById: ws.userId } });
    return user.id;
  }

  it("routines and reports show nothing to a guest and everything to a member, and nobody an address", async () => {
    const own = await seed("att");
    await prisma.page.update({ where: { id: own.pageId }, data: { status: "published" } });
    await prisma.routineParticipant.create({ data: { routineId: own.source.routine, userId: own.userId } });
    const [guest, member] = [await readerOf(own, "GUEST"), await readerOf(own, "MEMBER")];
    for (const [type, key, warning] of [["routine", "routine", "Routine not found"], ["report", "report", "Report not found"]] as const) {
      const block = await own.blockFor(type, own.source[key]);
      actingUserId = guest;
      const closed = await getEmbed(own.pageId, block);
      expect(closed.statusCode, closed.body).toBe(200);
      expect(closed.json()).toMatchObject({ data: { fields: [], records: [], warnings: [warning] } });
      expect(closed.body).not.toContain("ATTACKER-OWN");

      actingUserId = member;
      const open = await getEmbed(own.pageId, block);
      expect(open.body).toContain(`ATTACKER-OWN-${type}`);
      expect(open.body).not.toContain("@");
    }
  });

  it("a deleted report is not found", async () => {
    const own = await seed("att");
    await prisma.report.update({ where: { id: own.source.report }, data: { deletedAt: new Date() } });
    actingUserId = own.userId;
    const res = await getEmbed(own.pageId, await own.blockFor("report", own.source.report));
    expect(res.json()).toMatchObject({ data: { warnings: ["Report not found"] } });
    expect(res.body).not.toContain("ATTACKER-OWN");
  });
});
