/**
 * Admin-controlled MCP access policy for a workspace.
 *
 * Layer 1 lives here: `Workspace.mcpEnabled` is the master switch. Layer 2 —
 * per-role `use_mcp_tools` capability — is managed through the existing role
 * editor and exposed read-only in `getPolicy()` so the admin UI can render
 * the per-role table next to the master toggle.
 *
 * Both layers are enforced at runtime in
 * `services/mcp/scope-guard.ts:assertMcpAccess()` on every tool invocation.
 */
import type { PrismaClient } from "@prisma/client";
import type {
  WorkspaceMcpPolicyDTO,
  UpdateWorkspaceMcpPolicyInput,
} from "@axon/shared-types";

type ServiceError = { error: "NOT_FOUND"; message: string };
type ServiceOk<T> = { data: T };

/**
 * The role's `capabilities` JSON is `Prisma.JsonValue` at the type level —
 * read the `use_mcp_tools` slot safely. A missing or non-true value is `false`
 * (secure-by-default). Built-in roles get the value seeded by
 * `BUILT_IN_ROLE_DEFAULTS` in `packages/shared-types/src/permissions.ts`.
 */
function readUseMcp(caps: unknown): boolean {
  if (!caps || typeof caps !== "object") return false;
  const v = (caps as Record<string, unknown>).use_mcp_tools;
  return v === true;
}

export async function getPolicy(
  prisma: PrismaClient,
  workspaceId: string,
): Promise<ServiceOk<WorkspaceMcpPolicyDTO> | ServiceError> {
  const ws = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { id: true, mcpEnabled: true },
  });
  if (!ws) return { error: "NOT_FOUND", message: "Workspace not found" };

  const roles = await prisma.workspaceRole.findMany({
    where: { workspaceId },
    select: { id: true, name: true, isBuiltIn: true, capabilities: true },
    orderBy: [{ isBuiltIn: "desc" }, { name: "asc" }],
  });

  return {
    data: {
      workspaceId: ws.id,
      enabled: ws.mcpEnabled,
      roles: roles.map((r) => ({
        id: r.id,
        name: r.name,
        isBuiltIn: r.isBuiltIn,
        useMcpTools: readUseMcp(r.capabilities),
      })),
    },
  };
}

export async function updatePolicy(
  prisma: PrismaClient,
  workspaceId: string,
  input: UpdateWorkspaceMcpPolicyInput,
  actorId: string,
): Promise<ServiceOk<WorkspaceMcpPolicyDTO> | ServiceError> {
  const before = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { id: true, mcpEnabled: true },
  });
  if (!before) return { error: "NOT_FOUND", message: "Workspace not found" };

  await prisma.workspace.update({
    where: { id: workspaceId },
    data: { mcpEnabled: input.enabled },
  });

  await prisma.permissionAuditLog.create({
    data: {
      workspaceId,
      actorId,
      action: "UPDATE",
      subjectType: "USER",
      subjectId: actorId,
      resourceType: "WORKSPACE",
      resourceId: workspaceId,
      roleAction: "workspace_mcp_policy_changed",
      before: { enabled: before.mcpEnabled },
      after: { enabled: input.enabled },
    },
  });

  return getPolicy(prisma, workspaceId);
}
