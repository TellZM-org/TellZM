import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { createSpace, listTemplates } from "../space.service.js";
import { ensureSystemTemplates } from "../seed-templates.js";

/**
 * createSpace read `defaultView` and `boardGroupByFieldId` out of the template
 * config and then dropped them, so every templated space silently took the
 * schema defaults ("list", null). A space created from Backlog or Bug Tracker
 * landed on "Board view not configured" despite its template asking for a
 * board.
 *
 * The placeholder tokens "__status__" / "__priority__" were never resolved
 * either — they appear only in seed-templates.ts, so even applying them
 * verbatim would store a string matching no field.
 */

describe("template view config is applied at seed time", () => {
  let workspaceId: string;
  let userId: string;

  beforeEach(async () => {
    await ensureSystemTemplates(prisma);
    const user = await prisma.user.create({
      data: {
        clerkId: `c_${Math.random().toString(36).slice(2)}`,
        email: `t${Math.random().toString(36).slice(2, 8)}@local`,
        name: "T",
        updatedAt: new Date(),
      },
    });
    const company = await prisma.company.create({
      data: { name: "Co", slug: `co-${Math.random().toString(36).slice(2, 10)}` },
    });
    const ws = await prisma.workspace.create({
      data: {
        name: "WS",
        slug: `ws-${Math.random().toString(36).slice(2, 10)}`,
        companyId: company.id,
        updatedAt: new Date(),
      },
    });
    workspaceId = ws.id;
    userId = user.id;
    await prisma.workspaceMember.create({ data: { workspaceId, userId, role: "MEMBER" } });
  });

  async function templateNamed(name: string): Promise<string> {
    const templates = await listTemplates(prisma, workspaceId);
    if ("error" in templates) throw new Error(templates.message);
    const t = templates.data.find((x) => x.name === name);
    if (!t) throw new Error(`template ${name} not found`);
    return t.id;
  }

  async function makeSpace(name: string, templateId?: string): Promise<string> {
    const r = await createSpace(prisma, {
      workspaceId,
      createdById: userId,
      name,
      ...(templateId ? { templateId } : {}),
    });
    if ("error" in r) throw new Error(r.message);
    return r.data.id;
  }

  it("applies the Backlog template's defaultView instead of the schema default", async () => {
    const id = await makeSpace("Roadmap", await templateNamed("Backlog"));
    const row = await prisma.space.findUnique({ where: { id } });
    expect(row?.defaultView).toBe("board");
  });

  it("resolves the board token to a real field id, not the literal token", async () => {
    // Backlog grouped by __priority__ when this test was written. It now groups
    // by __status__: once every delivery template shares one lifecycle, status
    // is what a delivery board is actually read by. The assertion tracks that
    // change rather than the old value — what it guards is that SOME token
    // resolves to a real select field on this space's own table.
    const id = await makeSpace("Roadmap 2", await templateNamed("Backlog"));
    const row = await prisma.space.findUnique({ where: { id } });

    expect(row?.boardGroupByFieldId).toBeTruthy();
    expect(row?.boardGroupByFieldId).not.toMatch(/^__.*__$/);

    const field = await prisma.baseField.findUnique({
      where: { id: row!.boardGroupByFieldId! },
    });
    expect(field?.name).toBe("Status");
    expect(field?.type).toBe("select");
    // The resolved field must belong to THIS space's table, not some other
    // space's field that happens to share a name.
    expect(field?.tableId).toBe((await prisma.space.findUnique({ where: { id } }))!.tableId);
  });

  it("resolves __status__ for the Bug Tracker template", async () => {
    const id = await makeSpace("Bugs", await templateNamed("Bug Tracker"));
    const row = await prisma.space.findUnique({ where: { id } });

    const field = await prisma.baseField.findUnique({
      where: { id: row!.boardGroupByFieldId! },
    });
    expect(field?.name).toBe("Status");
    expect(row?.defaultView).toBe("board");
  });

  it("leaves boardGroupByFieldId null for a template that declares none", async () => {
    const id = await makeSpace("Talk", await templateNamed("Forum"));
    const row = await prisma.space.findUnique({ where: { id } });
    expect(row?.boardGroupByFieldId).toBeNull();
    expect(row?.defaultView).toBe("list");
  });

  it("a space created with no template keeps the schema defaults", async () => {
    const id = await makeSpace("Blank");
    const row = await prisma.space.findUnique({ where: { id } });
    expect(row?.defaultView).toBe("list");
    expect(row?.boardGroupByFieldId).toBeNull();
  });
});
