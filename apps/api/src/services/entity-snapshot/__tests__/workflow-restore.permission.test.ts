/**
 * Who may restore a workflow (delta 04a, point 3). A restore writes the definition, so
 * it needs the same editor rule as PUT /workflows/:id/definition: an active non-guest
 * member who holds manage_workflows.
 *
 * The restore route asks canEditEntity before it restores; this test pins that answer
 * for each role that can reach the workflow.
 */
import { describe, it, expect } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { canEditEntity } from "../permissions.js";
import { seedTwoWorkspaces, grantCapability } from "../../../routes/__tests__/authz-harness.js";
import { ACCESS_MANIFEST } from "../../../lib/access-manifest.js";

const sfx = (): string => Math.random().toString(36).slice(2, 9);

describe("the access manifest says what the versions routes check (M10)", () => {
  it("every versions route's reason names the workflow rule: OWNER, ADMIN or MEMBER, and manage_workflows", () => {
    // Only the entity-version routes of routes/versions.route.ts (not /admin/legal/versions or template versions).
    const keys = Object.keys(ACCESS_MANIFEST).filter((key) => /^[A-Z]+ \/(:entityType\/:entityId\/versions|versions\/)/.test(key));
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      const reason = ACCESS_MANIFEST[key]?.reason ?? "";
      expect(reason, key).toContain("OWNER, ADMIN or MEMBER");
      expect(reason, key).toContain("manage_workflows");
      expect(reason, key).not.toContain("an active member other than a guest");
    }
  });
});

describe("restoring a workflow needs the editor rule (point 3)", () => {
  it("a limited member without manage_workflows is refused; an editor and the owner are allowed", async () => {
    const world = await seedTwoWorkspaces({ lacksCapability: "manage_workflows" });
    // The "member" here must actually hold manage_workflows; the limited user must not.
    await grantCapability(world.a.workspace.id, world.a.member.id, "manage_workflows");
    const wf = await prisma.workflow.create({
      data: {
        workspaceId: world.a.workspace.id,
        name: `restore-${sfx()}`,
        createdById: world.a.owner.id,
        ownerId: world.a.owner.id,
      },
    });

    expect(await canEditEntity(prisma, world.a.limited.id, "WORKFLOW", wf.id, world.a.workspace.id)).toBe(false);
    expect(await canEditEntity(prisma, world.a.member.id, "WORKFLOW", wf.id, world.a.workspace.id)).toBe(true);
    expect(await canEditEntity(prisma, world.a.owner.id, "WORKFLOW", wf.id, world.a.workspace.id)).toBe(true);
  });

  it("a guest is refused, and so is a stranger from another workspace", async () => {
    const world = await seedTwoWorkspaces();
    const wf = await prisma.workflow.create({
      data: {
        workspaceId: world.a.workspace.id,
        name: `restore-guest-${sfx()}`,
        createdById: world.a.owner.id,
        ownerId: world.a.owner.id,
      },
    });
    expect(await canEditEntity(prisma, world.a.guest.id, "WORKFLOW", wf.id)).toBe(false);
    expect(await canEditEntity(prisma, world.b.owner.id, "WORKFLOW", wf.id)).toBe(false);
  });
});
