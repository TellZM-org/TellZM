import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { seedTwoWorkspaces, teardownAuthzHarness } from "../../../routes/__tests__/authz-harness.js";
import { grantPermission } from "../page-permission.service.js";

afterAll(async () => {
  await teardownAuthzHarness();
});

describe("page permission grant validation (081 T086)", () => {
  it("refuses a user who is not an active workspace member", async () => {
    const world = await seedTwoWorkspaces();
    const page = await prisma.page.create({
      data: {
        workspaceId: world.a.workspace.id,
        title: "Secret",
        ownerId: world.a.owner.id,
        status: "draft",
      },
    });
    const result = await grantPermission(prisma, {
      pageId: page.id,
      subjectType: "user",
      subjectId: world.b.owner.id,
      level: "view",
      grantedById: world.a.owner.id,
    });
    expect(result).toMatchObject({
      error: "INVALID_SUBJECT",
      message: expect.stringContaining("not an active member"),
    });
  });

  it("refuses granting to the page owner", async () => {
    const world = await seedTwoWorkspaces();
    const page = await prisma.page.create({
      data: {
        workspaceId: world.a.workspace.id,
        title: "Mine",
        ownerId: world.a.owner.id,
        status: "draft",
      },
    });
    const result = await grantPermission(prisma, {
      pageId: page.id,
      subjectType: "user",
      subjectId: world.a.owner.id,
      level: "view",
      grantedById: world.a.member.id,
    });
    expect(result).toMatchObject({ error: "INVALID_SUBJECT" });
  });
});