-- Workspace-MCP-policy: admin master switch for MCP access. Per-role
-- capability `use_mcp_tools` (packages/shared-types/src/permissions.ts) is
-- the second layer; both must be true to invoke any MCP tool. Defaults to
-- true so existing workspaces are unaffected; admin disables via
-- Settings → MCP Access.

ALTER TABLE "Workspace" ADD COLUMN "mcpEnabled" BOOLEAN NOT NULL DEFAULT true;
