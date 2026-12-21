/**
 * Tests for workspace-mcp-policy.service — the admin-controlled MCP master
 * switch and the audit row it writes on every flip.
 *
 * Uses the real Prisma testcontainer (see vitest config). Each test seeds
 * exactly what it needs; setup.ts truncates Workspace which cascades to
 * PermissionAuditLog.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { getPolicy, updatePolicy } from "../workspace-mcp-policy.service.js";

describe("workspace-mcp-policy.service", () => {
  let workspaceId: string;
  const actorId = "mcp-policy-actor";

  beforeEach(async () => {
    const company = await prisma.company.create({
      data: { name: "MCP Policy Test Co", slug: `mcp-policy-co-${Math.random().toString(36).slice(2, 8)}` },
    });
    await prisma.workspace.create({
      data: {
        id: "mcp-policy-ws",
        name: "MCP Policy Test WS",
        slug: "mcp-policy-test",
        companyId: company.id,
        updatedAt: new Date(),
      },
    });
    workspaceId = "mcp-policy-ws";

    await prisma.workspaceRole.create({
      data: {
        id: "role-owner",
        workspaceId,
        name: "Owner",
        isBuiltIn: true,
        capabilities: { use_mcp_tools: true },
        updatedAt: new Date(),
      },
    });
    await prisma.workspaceRole.create({
      data: {
        id: "role-member",
        workspaceId,
        name: "Member",
        isBuiltIn: true,
        capabilities: { use_mcp_tools: false },
        updatedAt: new Date(),
      },
    });
    await prisma.workspaceRole.create({
      data: {
        id: "role-qa",
        workspaceId,
        name: "QA",
        isBuiltIn: false,
        // intentionally missing use_mcp_tools → should be read as false
        capabilities: {},
        updatedAt: new Date(),
      },
    });
  });

  describe("getPolicy", () => {
    // Catches: missing the default-true on Workspace.mcpEnabled migration
    // or a service that silently flips the flag during a read. The DTO
    // shape is the contract consumed by the admin Settings page.
    it("returns enabled=true (default) and per-role useMcpTools view", async () => {
      const res = await getPolicy(prisma, workspaceId);
      expect("data" in res).toBe(true);
      if (!("data" in res)) return;
      expect(res.data.workspaceId).toBe(workspaceId);
      expect(res.data.enabled).toBe(true);
      // Sorted: built-ins first (desc), then by name
      expect(res.data.roles).toEqual([
        { id: "role-member", name: "Member", isBuiltIn: true,  useMcpTools: false },
        { id: "role-owner",  name: "Owner",  isBuiltIn: true,  useMcpTools: true  },
        { id: "role-qa",     name: "QA",     isBuiltIn: false, useMcpTools: false },
      ]);
    });

    // Catches: returning a fake "empty policy" instead of NOT_FOUND when
    // the workspace id is bogus. Admin UI must distinguish "policy off"
    // from "wrong workspace id".
    it("returns NOT_FOUND when workspace missing", async () => {
      const res = await getPolicy(prisma, "does-not-exist");
      expect("error" in res && res.error).toBe("NOT_FOUND");
    });
  });

  describe("updatePolicy", () => {
    // Catches: forgetting to persist the flag, or persisting it without
    // writing the audit row that the workspace activity feed depends on.
    it("flips mcpEnabled and writes a PermissionAuditLog row", async () => {
      const res = await updatePolicy(prisma, workspaceId, { enabled: false }, actorId);
      expect("data" in res).toBe(true);
      if (!("data" in res)) return;
      expect(res.data.enabled).toBe(false);

      const wsAfter = await prisma.workspace.findUnique({ where: { id: workspaceId } });
      expect(wsAfter?.mcpEnabled).toBe(false);

      const audits = await prisma.permissionAuditLog.findMany({
        where: { workspaceId, roleAction: "workspace_mcp_policy_changed" },
      });
      expect(audits).toHaveLength(1);
      const row = audits[0]!;
      expect(row.actorId).toBe(actorId);
      expect(row.action).toBe("UPDATE");
      expect(row.subjectType).toBe("USER");
      expect(row.subjectId).toBe(actorId);
      expect(row.resourceType).toBe("WORKSPACE");
      expect(row.resourceId).toBe(workspaceId);
      expect(row.before).toEqual({ enabled: true });
      expect(row.after).toEqual({ enabled: false });
    });

    // Catches: returning ok+success on a missing workspace which would
    // silently log an orphan audit and surface a misleading green toast
    // in the admin UI.
    it("returns NOT_FOUND when workspace missing and writes no audit", async () => {
      const res = await updatePolicy(prisma, "does-not-exist", { enabled: true }, actorId);
      expect("error" in res && res.error).toBe("NOT_FOUND");
      const audits = await prisma.permissionAuditLog.findMany({
        where: { roleAction: "workspace_mcp_policy_changed" },
      });
      expect(audits).toHaveLength(0);
    });

    // Catches: re-reading stale state and reporting wrong "after" value.
    // The returned DTO must reflect the just-written enabled flag.
    it("returned DTO reflects the new enabled state", async () => {
      const off = await updatePolicy(prisma, workspaceId, { enabled: false }, actorId);
      if (!("data" in off)) throw new Error("expected ok");
      expect(off.data.enabled).toBe(false);
      const on = await updatePolicy(prisma, workspaceId, { enabled: true }, actorId);
      if (!("data" in on)) throw new Error("expected ok");
      expect(on.data.enabled).toBe(true);
    });
  });
});
