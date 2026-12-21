import type { PrismaClient } from "@prisma/client";

// Feature 060 — multi-workspace AssistantConnection policy resolver.
// A connection may grant access to (a) one default workspace (legacy
// single-workspace behavior, when workspacePolicyMode IS NULL) or
// (b) a curated set of workspaces with a default-allow / default-deny
// policy for workspaces created after consent.

type PolicyContext = {
  userId: string;
  workspaceId: string; // legacy default
  workspacePolicyMode: string | null;
  workspacePolicyIds: string[];
};

/**
 * Check whether a given AssistantConnection is allowed to act in a
 * specific target workspace. Honors both the legacy single-workspace
 * mode and the new include/exclude policy.
 */
export async function isWorkspaceAllowedForConnection(
  prisma: PrismaClient,
  conn: PolicyContext,
  targetWorkspaceId: string,
): Promise<boolean> {
  // Legacy single-workspace mode: only the bound workspace is allowed.
  if (!conn.workspacePolicyMode) {
    return conn.workspaceId === targetWorkspaceId;
  }

  // The user must currently be an active member of the target workspace
  // — the consent-time policy doesn't grant access to workspaces they
  // never belonged to, even if a new workspace is auto-included.
  const member = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId: targetWorkspaceId, userId: conn.userId } },
    select: { isActive: true, workspace: { select: { deletedAt: true } } },
  });
  if (!member || !member.isActive || member.workspace.deletedAt !== null) return false;

  if (conn.workspacePolicyMode === "include") {
    return conn.workspacePolicyIds.includes(targetWorkspaceId);
  }
  if (conn.workspacePolicyMode === "exclude") {
    return !conn.workspacePolicyIds.includes(targetWorkspaceId);
  }
  return false; // Unknown mode — fail closed.
}

/**
 * List all workspaces a connection can currently target. Used by /mcp/whoami
 * to populate the n8n node's workspace dropdown.
 */
export async function listAllowedWorkspacesForConnection(
  prisma: PrismaClient,
  conn: PolicyContext,
): Promise<Array<{ id: string; name: string; slug: string; isPersonal: boolean }>> {
  if (!conn.workspacePolicyMode) {
    const ws = await prisma.workspace.findUnique({
      where: { id: conn.workspaceId },
      select: { id: true, name: true, slug: true, isPersonal: true, deletedAt: true },
    });
    if (!ws || ws.deletedAt) return [];
    return [{ id: ws.id, name: ws.name, slug: ws.slug, isPersonal: ws.isPersonal }];
  }

  // Multi-workspace: union of memberships filtered by include/exclude.
  const memberships = await prisma.workspaceMember.findMany({
    where: { userId: conn.userId, isActive: true, workspace: { deletedAt: null } },
    include: { workspace: { select: { id: true, name: true, slug: true, isPersonal: true } } },
  });
  const allWorkspaces = memberships.map((m) => m.workspace);

  if (conn.workspacePolicyMode === "include") {
    return allWorkspaces.filter((w) => conn.workspacePolicyIds.includes(w.id));
  }
  return allWorkspaces.filter((w) => !conn.workspacePolicyIds.includes(w.id));
}
