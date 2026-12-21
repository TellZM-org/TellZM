import type { PrismaClient } from "@prisma/client";
import type { CompanyMemberRole } from "@axon/shared-types";
import type { ServiceResult } from "./service-result.js";

/**
 * Returns the user's role in the company if they are an active, non-archived member;
 * returns null otherwise.
 */
export async function getCompanyRole(
  prisma: PrismaClient,
  companyId: string,
  userId: string,
): Promise<CompanyMemberRole | null> {
  const member = await prisma.companyMember.findFirst({
    where: {
      companyId,
      userId,
      isActive: true,
      archivedAt: null,
      user: {
        deletedAt: null,
      },
    },
    select: { role: true },
  });

  if (!member) {
    return null;
  }

  return member.role as CompanyMemberRole;
}

/**
 * Returns true if the user is an active CompanyMember OR an active WorkspaceMember
 * in any non-deleted workspace belonging to the specified company.
 * Excludes soft-deleted users (User.deletedAt !== null).
 */
export async function isCompanyMemberOrWorkspaceMember(
  prisma: PrismaClient,
  companyId: string,
  userId: string,
): Promise<boolean> {
  const companyMember = await prisma.companyMember.findFirst({
    where: {
      companyId,
      userId,
      isActive: true,
      archivedAt: null,
      user: {
        deletedAt: null,
      },
    },
    select: { id: true },
  });

  if (companyMember) {
    return true;
  }

  const workspaceMember = await prisma.workspaceMember.findFirst({
    where: {
      userId,
      isActive: true,
      archivedAt: null,
      user: {
        deletedAt: null,
      },
      workspace: {
        companyId,
        deletedAt: null,
      },
    },
    select: { id: true },
  });

  return workspaceMember !== null;
}

/**
 * Asserts the user holds one of the required company roles.
 * Returns { data: { role } } if authorized, or a FORBIDDEN ServiceError otherwise.
 */
export async function requireCompanyRole(
  prisma: PrismaClient,
  companyId: string,
  userId: string,
  roles: CompanyMemberRole[],
): Promise<ServiceResult<{ role: CompanyMemberRole }>> {
  const role = await getCompanyRole(prisma, companyId, userId);

  if (!role || !roles.includes(role)) {
    return {
      error: "FORBIDDEN",
      message: "Insufficient permissions to perform this action",
    };
  }

  return { data: { role } };
}
