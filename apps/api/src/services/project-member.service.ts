import type { MemberRole, PrismaClient, ProjectMember } from "@prisma/client";
import type { ServiceResult } from "../lib/service-result.js";
import { isActiveWorkspaceMember } from "../lib/workspace-guard.js";
import { refuseWithoutRight } from "./administrators.js";
import { changeAccess, projectAccessChanged, type AccessLossRefusal } from "./project-access/index.js";
import { logRoleAudit } from "./role.service.js";

// The people of a project. Who may change them is asked before (`canManageProjectMembers`).

const inProject = (prisma: PrismaClient, projectId: string, memberId: string) =>
  prisma.projectMember.findFirst({
    where: { id: memberId, projectId },
    include: { project: { select: { workspaceId: true } } },
  });

/** The owner of a project has the rights "own" for it, so not everybody who manages its members gives or takes that. */
async function refuseOwnerChange(
  prisma: PrismaClient,
  { workspaceId, projectId, actorId }: { workspaceId: string; projectId: string; actorId: string },
  roles: MemberRole[],
): Promise<{ error: "FORBIDDEN"; message: string } | null> {
  if (!roles.includes("OWNER")) return null;
  const owns = await prisma.projectMember.count({ where: { projectId, userId: actorId, role: "OWNER" } });
  if (owns > 0 || (await refuseWithoutRight(prisma, { workspaceId, userId: actorId }, "manage_members")) === null) return null;
  return { error: "FORBIDDEN", message: "Only an owner of the project, or somebody who manages members, can change its owner." };
}

export async function addProjectMember(
  prisma: PrismaClient,
  projectId: string,
  input: { userId: string; role?: MemberRole | undefined },
  actorId: string,
): Promise<ServiceResult<ProjectMember>> {
  const { userId, role = "MEMBER" } = input;
  const project = await prisma.project.findUnique({ where: { id: projectId }, select: { workspaceId: true } });
  if (!project) return { error: "NOT_FOUND", message: "Project not found" };
  const { workspaceId } = project;
  if (!(await isActiveWorkspaceMember(prisma, workspaceId, userId))) {
    return { error: "BAD_REQUEST", message: "User is not a workspace member" };
  }
  const refusal = await refuseOwnerChange(prisma, { workspaceId, projectId, actorId }, [role]);
  if (refusal) return refusal;
  // Two requests at once: the second one finds the row, it does not fail.
  const { count } = await prisma.projectMember.createMany({ data: { projectId, userId, role }, skipDuplicates: true });
  if (count === 0) return { error: "CONFLICT", message: "User is already a project member" };
  const member = await prisma.projectMember.findUniqueOrThrow({ where: { projectId_userId: { projectId, userId } } });
  await logRoleAudit(prisma, workspaceId, actorId, "project_member_added", {
    targetType: "project",
    targetId: projectId,
    after: { userId, role },
  });
  // Not only for this person: it opens the project to teammates too.
  await projectAccessChanged({ workspaceId });
  return { data: member };
}

/** The role inside the project. It decides who manages its members and whose project it is, not who sees it. */
export async function changeProjectMemberRole(
  prisma: PrismaClient,
  projectId: string,
  memberId: string,
  role: MemberRole,
  actorId: string,
): Promise<ServiceResult<ProjectMember>> {
  const member = await inProject(prisma, projectId, memberId);
  if (!member) return { error: "NOT_FOUND", message: "Member not found" };
  const { workspaceId } = member.project;
  const refusal = await refuseOwnerChange(prisma, { workspaceId, projectId, actorId }, [member.role, role]);
  if (refusal) return refusal;
  const changed = await prisma.projectMember.update({ where: { id: memberId }, data: { role } });
  if (member.role !== role) {
    await logRoleAudit(prisma, workspaceId, actorId, "project_member_role_changed", {
      targetType: "project",
      targetId: projectId,
      before: { userId: member.userId, role: member.role },
      after: { userId: member.userId, role },
    });
  }
  return { data: changed };
}

export async function removeProjectMember(
  prisma: PrismaClient,
  projectId: string,
  memberId: string,
  actorId: string,
  confirmed?: string,
): Promise<ServiceResult<{ deleted: true }> | AccessLossRefusal> {
  const member = await inProject(prisma, projectId, memberId);
  if (!member) return { error: "NOT_FOUND", message: "Member not found" };
  const { workspaceId } = member.project;
  const refusal = await refuseOwnerChange(prisma, { workspaceId, projectId, actorId }, [member.role]);
  if (refusal) return refusal;
  const saved = await changeAccess(prisma, { workspaceId, actorId, confirmed }, (tx) =>
    tx.projectMember.deleteMany({ where: { id: memberId } }),
  );
  if ("error" in saved) return saved;
  await logRoleAudit(prisma, workspaceId, actorId, "project_member_removed", {
    targetType: "project",
    targetId: projectId,
    before: { userId: member.userId, role: member.role },
    closed: saved.closed,
  });
  return { data: { deleted: true } };
}
