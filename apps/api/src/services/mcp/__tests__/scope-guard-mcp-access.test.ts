/**
 * Tests for the admin-controlled MCP access asserts in scope-guard:
 *
 *   assertWorkspaceMcpEnabled — Layer 1 (Workspace.mcpEnabled)
 *   assertUserMcpCapability   — Layer 2 (use_mcp_tools via permission-resolver)
 *   assertMcpAccess           — composed (1 → 2 → revokedTools)
 *
 * Uses real Prisma. Each test seeds a User + Workspace + WorkspaceRole +
 * WorkspaceMember so `hasCapability` resolves through the normal path.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import {
  assertWorkspaceMcpEnabled,
  assertUserMcpCapability,
  assertMcpAccess,
  WorkspaceMcpDisabledError,
  RoleMcpDisabledError,
} from "../scope-guard.js";

const USER_ID = "scope-guard-test-user";
const WS_ID = "scope-guard-test-ws";

async function seed(opts: { mcpEnabled: boolean; useMcpTools: boolean }) {
  await prisma.user.create({
    data: {
      id: USER_ID,
      clerkId: "clerk_sg_test",
      email: "sg@test.local",
      updatedAt: new Date(),
    },
  });
  const company = await prisma.company.create({
    data: { name: "SG Co", slug: `sg-co-${Math.random().toString(36).slice(2, 8)}` },
  });
  await prisma.workspace.create({
    data: {
      id: WS_ID,
      name: "Scope Guard Test",
      slug: "sg-test",
      mcpEnabled: opts.mcpEnabled,
      companyId: company.id,
      updatedAt: new Date(),
    },
  });
  const role = await prisma.workspaceRole.create({
    data: {
      workspaceId: WS_ID,
      name: "TestRole",
      capabilities: { use_mcp_tools: opts.useMcpTools },
      updatedAt: new Date(),
    },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: WS_ID, userId: USER_ID, roleId: role.id },
  });
}

describe("assertWorkspaceMcpEnabled", () => {
  // Catches: skipping the workspace check, or reading the wrong column.
  // Without this, an admin's master-off flip has no effect at all.
  it("passes when mcpEnabled=true", async () => {
    await seed({ mcpEnabled: true, useMcpTools: true });
    await expect(assertWorkspaceMcpEnabled(prisma, WS_ID)).resolves.toBeUndefined();
  });

  // Catches: returning success on false, or swallowing the error class so
  // the catch site in mcp-server can't distinguish it from a generic error.
  it("throws WorkspaceMcpDisabledError when mcpEnabled=false", async () => {
    await seed({ mcpEnabled: false, useMcpTools: true });
    await expect(assertWorkspaceMcpEnabled(prisma, WS_ID))
      .rejects.toBeInstanceOf(WorkspaceMcpDisabledError);
  });

  // Catches: a deleted-mid-session workspace silently passing the gate.
  it("throws WorkspaceMcpDisabledError when workspace missing", async () => {
    await expect(assertWorkspaceMcpEnabled(prisma, "no-such-ws"))
      .rejects.toBeInstanceOf(WorkspaceMcpDisabledError);
  });
});

describe("assertUserMcpCapability", () => {
  // Catches: querying the wrong capability key (e.g. "mcp.enabled" instead
  // of "use_mcp_tools") or skipping the team-role union. Both layer-2
  // misconfigs cause silent denial of legitimate access.
  it("passes when role grants use_mcp_tools", async () => {
    await seed({ mcpEnabled: true, useMcpTools: true });
    await expect(assertUserMcpCapability(prisma, USER_ID, WS_ID)).resolves.toBeUndefined();
  });

  // Catches: defaulting missing capability values to true (which would
  // open MCP for any role created before the cap was widely seeded).
  it("throws RoleMcpDisabledError when role denies use_mcp_tools", async () => {
    await seed({ mcpEnabled: true, useMcpTools: false });
    await expect(assertUserMcpCapability(prisma, USER_ID, WS_ID))
      .rejects.toBeInstanceOf(RoleMcpDisabledError);
  });

  // Catches: assuming a connection always implies workspace membership.
  // A user whose membership was removed should be denied immediately.
  it("throws RoleMcpDisabledError when user has no workspace membership", async () => {
    const c = await prisma.company.create({
      data: { name: "X Co", slug: `x-co-${Math.random().toString(36).slice(2, 8)}` },
    });
    await prisma.workspace.create({
      data: { id: WS_ID, name: "x", slug: "x-no-member", companyId: c.id, updatedAt: new Date() },
    });
    await prisma.user.create({
      data: { id: USER_ID, clerkId: "c", email: "x@x.local", updatedAt: new Date() },
    });
    await expect(assertUserMcpCapability(prisma, USER_ID, WS_ID))
      .rejects.toBeInstanceOf(RoleMcpDisabledError);
  });
});

describe("assertMcpAccess (composed)", () => {
  // Catches: running the role check first and leaking a workspace-disabled
  // signal as a role-denied error. Audit + UX rely on the distinction.
  it("short-circuits on workspace-disabled before checking role", async () => {
    await seed({ mcpEnabled: false, useMcpTools: true });
    await expect(
      assertMcpAccess(prisma, { userId: USER_ID, workspaceId: WS_ID, toolName: "create_task" }),
    ).rejects.toBeInstanceOf(WorkspaceMcpDisabledError);
  });

  // Catches: layer-2 wired backwards.
  it("throws RoleMcpDisabledError when workspace ok but role denies", async () => {
    await seed({ mcpEnabled: true, useMcpTools: false });
    await expect(
      assertMcpAccess(prisma, { userId: USER_ID, workspaceId: WS_ID, toolName: "create_task" }),
    ).rejects.toBeInstanceOf(RoleMcpDisabledError);
  });

  // Catches: admin gate eclipsing user-level revocation. Per-connection
  // revokedTools (feature 048) must still apply even after both admin
  // gates pass.
  it("falls through to revokedTools check when both pass", async () => {
    await seed({ mcpEnabled: true, useMcpTools: true });
    await expect(
      assertMcpAccess(prisma, {
        userId: USER_ID,
        workspaceId: WS_ID,
        toolName: "create_task",
        revokedTools: ["create_task"],
      }),
    ).rejects.toThrow(/revoked/i);
  });

  // Catches: any gate raising on the happy path.
  it("resolves when all three checks pass", async () => {
    await seed({ mcpEnabled: true, useMcpTools: true });
    await expect(
      assertMcpAccess(prisma, {
        userId: USER_ID,
        workspaceId: WS_ID,
        toolName: "create_task",
        revokedTools: [],
      }),
    ).resolves.toBeUndefined();
  });
});
