import { describe, it, expect } from "vitest";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../../__tests__/setup.js";
import { createWiki } from "../page-wiki.service.js";

const sfx = () => Math.random().toString(36).slice(2, 9);

describe("createWiki", () => {
  it("counts the home page in pageCount", async () => {
    const s = sfx();
    const user = await prisma.user.create({
      data: { clerkId: `u_${s}`, email: `u${s}@local`, name: "U", updatedAt: new Date() },
    });
    const company = await prisma.company.create({ data: { name: `Co ${s}`, slug: `co-${s}` } });
    const ws = await prisma.workspace.create({
      data: { name: "WS", slug: `ws-${s}`, companyId: company.id, updatedAt: new Date() },
    });
    await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: user.id, role: "OWNER" } });
    const page = await prisma.page.create({
      data: { workspaceId: ws.id, title: "Home", ownerId: user.id },
    });

    const result = await createWiki(prisma, ws.id, user.id, {
      name: "Product wiki",
      homePageId: page.id,
    });
    expect("data" in result).toBe(true);
    if ("data" in result) {
      expect(result.data.pageCount).toBe(1);
      expect(result.data.homePageId).toBe(page.id);
    }
  });
});