import { describe, it, expect } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { listPages } from "../page.service.js";

const sfx = () => Math.random().toString(36).slice(2, 9);

describe("listPages — archived exclusion from navigation", () => {
  it("omits archived pages from the default list but returns them when status=archived", async () => {
    const s = sfx();
    const user = await prisma.user.create({
      data: { clerkId: `u_${s}`, email: `u${s}@local`, name: "U", updatedAt: new Date() },
    });
    const company = await prisma.company.create({ data: { name: `Co ${s}`, slug: `co-${s}` } });
    const ws = await prisma.workspace.create({
      data: { name: "WS", slug: `ws-${s}`, companyId: company.id, updatedAt: new Date() },
    });
    await prisma.workspaceMember.create({
      data: { workspaceId: ws.id, userId: user.id, role: "OWNER", isActive: true },
    });
    const live = await prisma.page.create({
      data: { workspaceId: ws.id, title: "Live", ownerId: user.id },
    });
    const archived = await prisma.page.create({
      data: {
        workspaceId: ws.id,
        title: "Old",
        status: "archived",
        ownerId: user.id,
      },
    });

    const child = await prisma.page.create({
      data: { workspaceId: ws.id, title: "Under old", ownerId: user.id, parentPageId: archived.id },
    });
    const tree = await listPages(prisma, ws.id, user.id, { parentPageId: null, includeChildren: true });
    expect(JSON.stringify(tree)).toContain(live.id);
    expect(JSON.stringify(tree)).not.toContain(child.id);

    const nav = await listPages(prisma, ws.id, user.id, {});
    const archivedOnly = await listPages(prisma, ws.id, user.id, { status: "archived" });
    expect("data" in nav).toBe(true);
    expect("data" in archivedOnly).toBe(true);
    if ("data" in nav && "data" in archivedOnly) {
      expect(nav.data.items.map((p) => p.id)).toContain(live.id);
      expect(nav.data.items.map((p) => p.id)).not.toContain(archived.id);
      expect(archivedOnly.data.items.map((p) => p.id)).toContain(archived.id);
    }
  });
});
