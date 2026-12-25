import type { PrismaClient } from "@prisma/client";
import type { EntityKind } from "@axon/shared-types";
import { checkPageAccess } from "../page/page-permission.service.js";
import { boardPageIsOpen, canEditWhiteboard } from "../../lib/whiteboard-permissions.js";
import { isActiveWorkspaceMember } from "../../lib/workspace-guard.js";
import { hasCapability } from "../permission-resolver.service.js";
import { ADAPTERS } from "./adapters/index.js";

/**
 * Polymorphic edit-permission check for versioned entities.
 *
 *   PAGE  — delegates to `checkPageAccess(prisma, pageId, userId, "edit")`,
 *           which already encodes owner-bypass, workspace OWNER/ADMIN bypass,
 *           explicit user/workspace/team grants, and default view-for-members.
 *   WHITEBOARD / DIAGRAM
 *         — delegates to `canEditWhiteboard(prisma, userId, whiteboardId)`,
 *           which composes home-page access, library permissions, folder
 *           access, and ownership into a single boolean.
 *   WORKFLOW
 *         — the editor rule: an active non-guest member who holds
 *           `manage_workflows` (the rule PUT /workflows/:id/definition applies).
 *
 * Optional `expectedWorkspaceId` arg (post-review fix 1): when provided, the
 * helper looks up the entity's actual workspaceId via the per-entity adapter
 * and rejects the request when it doesn't match. The contract is:
 *
 *   - REST callers omit the arg (the entity defines its own scope; the
 *     per-entity ACL helpers below already verify workspaceId via the entity
 *     row when they exist, so REST keeps current behavior).
 *   - The MCP caller passes `ctx.connection.workspaceId` so a connection
 *     bound to workspace W can never see/edit an entity in workspace W2 —
 *     even if a hypothetical future entity kind's ACL helper forgets to
 *     check workspaceId.
 *
 * Returns true if the actor may edit the entity (and therefore view/restore
 * its history). Missing rows always return false. Soft-deleted PAGE /
 * WHITEBOARD / DIAGRAM return false via their per-entity helpers (which
 * check `deletedAt`). WORKFLOW has no `deletedAt` column today, so the
 * soft-delete carve-out doesn't apply to it.
 */
export async function canEditEntity(
  prisma: PrismaClient,
  userId: string,
  entityType: EntityKind,
  entityId: string,
  expectedWorkspaceId?: string,
): Promise<boolean> {
  // Cross-tenant safety gate. When the caller pins the expected workspace,
  // resolve the entity's actual workspace via the adapter (single source of
  // truth — every adapter implements `resolveWorkspaceId`) and reject any
  // mismatch BEFORE consulting the per-entity ACL helper. This makes the
  // workspace check a precondition of every kind, so a future entity kind
  // whose ACL helper doesn't verify workspaceId can never leak history
  // through this code path.
  if (expectedWorkspaceId !== undefined) {
    const actualWorkspaceId = await ADAPTERS[entityType].resolveWorkspaceId(prisma, entityId);
    if (!actualWorkspaceId || actualWorkspaceId !== expectedWorkspaceId) return false;
  }

  switch (entityType) {
    case "PAGE":
      return checkPageAccess(prisma, entityId, userId, "edit");

    case "WHITEBOARD":
    case "DIAGRAM":
      return canEditWhiteboard(prisma, userId, entityId);

    case "WORKFLOW": {
      // The editor rule, the same one PUT /workflows/:id/definition applies: an active
      // non-guest member who holds manage_workflows. A restore of a workflow is a save.
      const wf = await prisma.workflow.findUnique({
        where: { id: entityId },
        select: { workspaceId: true },
      });
      if (!wf) return false;
      const member = await prisma.workspaceMember.findFirst({
        where: {
          workspaceId: wf.workspaceId,
          userId,
          role: { in: ["OWNER", "ADMIN", "MEMBER"] },
          isActive: true,
          workspace: { deletedAt: null },
        },
        select: { id: true },
      });
      if (!member) return false;
      return hasCapability(prisma, userId, wf.workspaceId, "manage_workflows");
    }
  }
}

export type EntityEditDecision = "ALLOWED" | "FORBIDDEN" | "NOT_FOUND";

/** Whether the page, or the page a board stands on, can be read. A deleted one is not closed: it has its own answer. */
async function pageOfEntityIsOpen(prisma: PrismaClient, userId: string, entityType: EntityKind, entityId: string): Promise<boolean> {
  if (entityType === "WORKFLOW") return true;
  if (entityType === "PAGE") return checkPageAccess(prisma, entityId, userId, "view", { allowDeleted: true });
  const board = await prisma.whiteboard.findUnique({ where: { id: entityId }, select: { homePageId: true } });
  return board === null || boardPageIsOpen(prisma, userId, board.homePageId);
}

/**
 * Spec 078 T216 — three-way version of `canEditEntity` for REST routes and
 * assistant tools, so a missing entity, one in another workspace and one on a
 * page that is closed to this person (spec 086) all answer NOT_FOUND, while an
 * active member of the owning workspace who lacks edit permission still gets
 * FORBIDDEN.
 */
export async function checkEntityEditAccess(
  prisma: PrismaClient,
  userId: string,
  entityType: EntityKind,
  entityId: string,
): Promise<EntityEditDecision> {
  const workspaceId = await ADAPTERS[entityType].resolveWorkspaceId(prisma, entityId);
  if (!workspaceId) return "NOT_FOUND";
  if (!(await isActiveWorkspaceMember(prisma, workspaceId, userId))) return "NOT_FOUND";
  if (await canEditEntity(prisma, userId, entityType, entityId)) return "ALLOWED";
  return (await pageOfEntityIsOpen(prisma, userId, entityType, entityId)) ? "FORBIDDEN" : "NOT_FOUND";
}
