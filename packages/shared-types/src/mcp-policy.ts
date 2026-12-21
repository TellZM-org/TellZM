import { z } from "zod";

// Admin-controlled MCP access policy per workspace.
//
// Two layers, both must allow:
//   1. Workspace.mcpEnabled (boolean) — master switch on the workspace row.
//   2. WorkspaceRole.capabilities.use_mcp_tools — the per-role capability
//      (already defined in `permissions.ts`, already seeded in
//      `BUILT_IN_ROLE_DEFAULTS`).
//
// Layer 3 — per-connection `AssistantConnection.revokedTools` (feature 048)
// — is unchanged and remains a per-user opt-out on top of the admin gate.

export const UpdateWorkspaceMcpPolicySchema = z.object({
  enabled: z.boolean(),
});
export type UpdateWorkspaceMcpPolicyInput = z.output<
  typeof UpdateWorkspaceMcpPolicySchema
>;

export type WorkspaceMcpPolicyRoleDTO = {
  id: string;
  name: string;
  isBuiltIn: boolean;
  useMcpTools: boolean;
};

export type WorkspaceMcpPolicyDTO = {
  workspaceId: string;
  enabled: boolean;
  roles: WorkspaceMcpPolicyRoleDTO[];
};
