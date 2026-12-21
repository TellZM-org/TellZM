/**
 * Centralized permission helpers for the Process Management module.
 *
 * Tellzm's existing services do permission checks inline. These helpers exist
 * to keep the rules consistent across the *new* surface (template CRUD, owner
 * history, dashboard reads) and to be the single chokepoint when the rules
 * tighten — e.g. if FR-016 grows to require workspace-ADMIN approval for
 * unmark/archive.
 *
 * Anyone who needs a richer check (return a typed error envelope, include the
 * loaded entity, etc.) should still call the existing service-level helpers
 * (`verifyTaskAccess`, `verifyWorkspaceMember`). These are pure boolean
 * predicates suitable for guard-style usage.
 */
import type { PrismaClient } from "@prisma/client";
import { isActiveWorkspaceMember } from "../../lib/workspace-guard.js";

/** True if the user is an active member of the workspace, regardless of role. */
export async function isWorkspaceMember(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
): Promise<boolean> {
  const member = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
    select: { isActive: true, workspace: { select: { deletedAt: true } } },
  });
  return !!member && member.isActive !== false && member.workspace.deletedAt === null;
}

/** True if the user holds OWNER or ADMIN role in the workspace. */
export async function isWorkspaceAdmin(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
): Promise<boolean> {
  const member = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId } },
    select: { role: true, isActive: true, workspace: { select: { deletedAt: true } } },
  });
  if (!member || member.isActive === false || member.workspace.deletedAt !== null) return false;
  return member.role === "OWNER" || member.role === "ADMIN";
}

/**
 * True if the user belongs to the given Team (any team role) — and (R5) is an
 * ACTIVE member of the team's LIVE workspace. Team membership alone must not
 * grant anything in a workspace the user no longer actively belongs to.
 */
export async function isTeamMember(
  prisma: PrismaClient,
  teamId: string,
  userId: string,
): Promise<boolean> {
  const tm = await prisma.teamMember.findUnique({
    where: { teamId_userId: { teamId, userId } },
    select: { team: { select: { workspaceId: true } } },
  });
  if (!tm) return false;
  return isActiveWorkspaceMember(prisma, tm.team.workspaceId, userId);
}

/**
 * FR-016: only members of the owner Team — or workspace admins — may edit
 * the recipe / checklist / notes / decision-tree on tasks belonging to a
 * Process Template.
 *
 * Returns true for:
 *   - workspace ADMIN/OWNER (always)
 *   - any member of the template's `ownerTeam`
 *   - any user when the task is NOT in a process template (ad-hoc tasks have
 *     no owner-team gating; they fall back to workspace membership)
 */
export async function canEditProcessGuidance(
  prisma: PrismaClient,
  taskId: string,
  userId: string,
): Promise<boolean> {
  const task = await prisma.task.findUnique({
    where: { id: taskId },
    select: {
      workspaceId: true,
      project: {
        select: {
          processTemplate: { select: { ownerTeamId: true } },
        },
      },
    },
  });
  if (!task) return false;

  if (await isWorkspaceAdmin(prisma, task.workspaceId, userId)) return true;

  const ownerTeamId = task.project.processTemplate?.ownerTeamId ?? null;
  if (!ownerTeamId) {
    // Ad-hoc task — fall back to plain workspace membership
    return isWorkspaceMember(prisma, task.workspaceId, userId);
  }
  return isTeamMember(prisma, ownerTeamId, userId);
}

/**
 * FR-016a / template-write: who can edit a Process Template's metadata
 * (cadence, owner team, responsible user, SLA, archive). Same rule as
 * guidance editing — owner team members + workspace admins.
 */
export async function canEditProcessTemplate(
  prisma: PrismaClient,
  processTemplateId: string,
  userId: string,
): Promise<boolean> {
  const template = await prisma.processTemplate.findUnique({
    where: { id: processTemplateId },
    select: { workspaceId: true, ownerTeamId: true },
  });
  if (!template) return false;
  if (await isWorkspaceAdmin(prisma, template.workspaceId, userId)) return true;
  return isTeamMember(prisma, template.ownerTeamId, userId);
}
