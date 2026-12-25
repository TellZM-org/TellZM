import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { ensureSystemTemplates } from "../seed-templates.js";
import { createSpace, listTemplates } from "../space.service.js";

/**
 * The template half of a delivery:
 * one delivery lifecycle, WIP states, PR/commit traceability, standardised
 * ranking scales, and a ready-made Software Delivery template.
 */

const DELIVERY_IDS = ["backlog", "ready", "in_progress", "in_review", "shipped", "wont_do"];

type Opt = { id: string; label: string };
type FieldDef = { name: string; type: string; config: { options?: Opt[] } };
type Cfg = { fields: FieldDef[]; contentTypes: Array<{ name: string; fieldNames: string[] }>;
             defaultView?: string; boardGroupByFieldId?: string };

describe("delivery templates", () => {
  let workspaceId: string;
  let userId: string;

  beforeEach(async () => {
    await ensureSystemTemplates(prisma);
    const user = await prisma.user.create({
      data: { clerkId: `c_${Math.random().toString(36).slice(2)}`,
              email: `d${Math.random().toString(36).slice(2, 8)}@local`,
              name: "D", updatedAt: new Date() },
    });
    const company = await prisma.company.create({
      data: { name: "Co", slug: `co-${Math.random().toString(36).slice(2, 10)}` },
    });
    const ws = await prisma.workspace.create({
      data: { name: "WS", slug: `ws-${Math.random().toString(36).slice(2, 10)}`,
              companyId: company.id, updatedAt: new Date() },
    });
    workspaceId = ws.id;
    userId = user.id;
    await prisma.workspaceMember.create({ data: { workspaceId, userId, role: "MEMBER" } });
  });

  async function cfgOf(category: string): Promise<Cfg> {
    const row = await prisma.spaceTemplate.findFirst({ where: { isSystem: true, category } });
    if (!row) throw new Error(`template ${category} missing`);
    return row.config as unknown as Cfg;
  }
  const statusOf = (c: Cfg) => c.fields.find((f) => f.name === "Status")?.config.options ?? [];

  it("every delivery template shares one status lifecycle", async () => {
    for (const category of ["bug_tracker", "backlog", "software_delivery"]) {
      const ids = statusOf(await cfgOf(category)).map((o) => o.id);
      expect(ids, `${category} lifecycle`).toEqual(DELIVERY_IDS);
    }
  });

  it("the lifecycle has in-flight states — work no longer jumps planned → done", async () => {
    const ids = statusOf(await cfgOf("backlog")).map((o) => o.id);
    expect(ids).toContain("in_progress");
    expect(ids).toContain("in_review");
  });

  it("every space template can reach a terminal state", async () => {
    // The concrete failure that prompted this: a shipped Content entry could
    // not be marked complete because Brainstorming had no terminal option.
    for (const category of ["bug_tracker", "backlog", "software_delivery", "brainstorming"]) {
      const ids = statusOf(await cfgOf(category)).map((o) => o.id);
      expect(ids, `${category} needs a terminal state`).toContain("shipped");
      expect(ids, `${category} needs a rejected state`).toContain("wont_do");
    }
  });

  it("brainstorming keeps its ideation states — it is not a delivery board", async () => {
    const ids = statusOf(await cfgOf("brainstorming")).map((o) => o.id);
    expect(ids).toContain("exploring");
    expect(ids).toContain("approved");
  });

  it("delivery templates carry PR/commit and shipped-date traceability", async () => {
    for (const category of ["bug_tracker", "backlog", "software_delivery"]) {
      const names = (await cfgOf(category)).fields.map((f) => f.name);
      expect(names, `${category} PR field`).toContain("PR / Commit");
      expect(names, `${category} shipped date`).toContain("Shipped Date");
    }
    const pr = (await cfgOf("software_delivery")).fields.find((f) => f.name === "PR / Commit");
    expect(pr?.type).toBe("url");
  });

  it("priority, severity and impact use one shared scale across templates", async () => {
    const bugSev = (await cfgOf("bug_tracker")).fields
      .find((f) => f.name === "Severity")?.config.options?.map((o) => o.id);
    const sdSev = (await cfgOf("software_delivery")).fields
      .find((f) => f.name === "Severity")?.config.options?.map((o) => o.id);
    expect(bugSev).toEqual(sdSev);

    const backlogPri = (await cfgOf("backlog")).fields
      .find((f) => f.name === "Priority")?.config.options?.map((o) => o.id);
    const sdPri = (await cfgOf("software_delivery")).fields
      .find((f) => f.name === "Priority")?.config.options?.map((o) => o.id);
    expect(backlogPri).toEqual(sdPri);
  });

  it("the Software Delivery template exists and boards by status", async () => {
    const c = await cfgOf("software_delivery");
    expect(c.defaultView).toBe("board");
    expect(c.boardGroupByFieldId).toBe("__status__");
    expect(c.contentTypes.map((t) => t.name).sort())
      .toEqual(["Bug", "Epic", "Improvement", "Story"]);
  });

  it("ensureSystemTemplates UPDATES an existing row rather than skipping it", async () => {
    // The old version returned early on row count and `continue`d past every
    // existing row, making these definitions write-once — edits here reached
    // no already-seeded workspace.
    const row = await prisma.spaceTemplate.findFirst({
      where: { isSystem: true, category: "backlog" },
    });
    await prisma.spaceTemplate.update({
      where: { id: row!.id },
      data: { config: { fields: [], categories: [], contentTypes: [], defaultView: "list" } },
    });
    await ensureSystemTemplates(prisma);
    expect(statusOf(await cfgOf("backlog")).map((o) => o.id)).toEqual(DELIVERY_IDS);
  });

  it("a space seeded from Software Delivery lands on a working board", async () => {
    // End to end: the template's board config survives seeding and the token
    // resolves to the real Status field (plan P).
    const templates = await listTemplates(prisma, workspaceId);
    if ("error" in templates) throw new Error(templates.message);
    const t = templates.data.find((x) => x.name === "Software Delivery")!;
    const r = await createSpace(prisma, {
      workspaceId, createdById: userId, name: "Roadmap", templateId: t.id,
    });
    if ("error" in r) throw new Error(r.message);

    const space = await prisma.space.findUnique({ where: { id: r.data.id } });
    expect(space?.defaultView).toBe("board");
    const field = await prisma.baseField.findUnique({
      where: { id: space!.boardGroupByFieldId! },
    });
    expect(field?.name).toBe("Status");
    expect(field?.tableId).toBe(space!.tableId);
  });
});
