import type { PrismaClient } from "@prisma/client";
import {
  type CompanyDTO,
  type CompanyMemberRole,
  type UpdateCompanyInput,
} from "@axon/shared-types";
import { projectAccessChanged, workspacesReachedByCompany } from "./project-access/index.js";

type ServiceError = {
  error: "NOT_FOUND" | "FORBIDDEN" | "SLUG_CONFLICT" | "VALIDATION";
  message: string;
};
type ServiceOk<T> = { data: T };

async function callerRole(
  prisma: PrismaClient,
  companyId: string,
  userId: string,
): Promise<CompanyMemberRole | null> {
  const m = await prisma.companyMember.findUnique({
    where: { companyId_userId: { companyId, userId } },
    select: { role: true, isActive: true },
  });
  if (!m || !m.isActive) return null;
  return m.role as CompanyMemberRole;
}

function isAdminOrOwner(role: CompanyMemberRole | null): boolean {
  return role === "OWNER" || role === "ADMIN";
}

export async function toDTO(
  prisma: PrismaClient,
  c: {
    id: string;
    name: string;
    slug: string;
    logoUrl: string | null;
    plan: string;
    effectivePlanKey: string;
    createdAt: Date;
    updatedAt: Date;
  },
  callerId: string,
): Promise<CompanyDTO> {
  const [workspaceCount, memberCount, role] = await Promise.all([
    prisma.workspace.count({ where: { companyId: c.id, deletedAt: null } }),
    prisma.companyMember.count({ where: { companyId: c.id, isActive: true } }),
    callerRole(prisma, c.id, callerId),
  ]);
  return {
    id: c.id,
    name: c.name,
    slug: c.slug,
    logoUrl: c.logoUrl,
    plan: c.effectivePlanKey,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
    workspaceCount,
    memberCount,
    callerRole: role,
  };
}

/**
 * Soft-deletes a Company and its non-deleted workspaces (same shape as
 * DELETE /workspaces/:id — sets deletedAt; child records stay for DB-level restore).
 * The access it holds to workspaces of other companies ends (spec 088). Returns its own workspaces.
 */
export async function softDeleteCompany(
  prisma: PrismaClient,
  companyId: string,
): Promise<string[]> {
  const now = new Date();
  const { own, ofClients } = await prisma.$transaction(async (tx) => {
    const ofClients = await workspacesReachedByCompany(tx, companyId);
    await tx.companyAccessGrant.updateMany({ where: { agencyCompanyId: companyId, revokedAt: null }, data: { revokedAt: now } });
    const workspaces = await tx.workspace.findMany({
      where: { companyId, deletedAt: null },
      select: { id: true },
    });
    await tx.workspace.updateMany({
      where: { companyId, deletedAt: null },
      data: { deletedAt: now, deletedById: null },
    });
    await tx.company.update({
      where: { id: companyId },
      data: { deletedAt: now, pendingCheckoutUntil: null },
    });
    return { own: workspaces.map((w) => w.id), ofClients };
  });
  for (const workspaceId of ofClients) await projectAccessChanged({ workspaceId, rights: true });
  return own;
}

export async function listMyCompanies(
  prisma: PrismaClient,
  userId: string,
): Promise<ServiceOk<CompanyDTO[]>> {
  const memberships = await prisma.companyMember.findMany({
    where: { userId, isActive: true },
    include: { company: true },
    orderBy: { joinedAt: "asc" },
  });
  const dtos = await Promise.all(
    memberships
      .filter((m) => m.company.deletedAt === null)
      .map((m) => toDTO(prisma, m.company, userId)),
  );
  return { data: dtos };
}

export async function getCompany(
  prisma: PrismaClient,
  companyId: string,
  actorId: string,
): Promise<ServiceOk<CompanyDTO> | ServiceError> {
  const c = await prisma.company.findUnique({ where: { id: companyId } });
  if (!c || c.deletedAt) return { error: "NOT_FOUND", message: "Company not found" };
  const role = await callerRole(prisma, companyId, actorId);
  if (!role) return { error: "NOT_FOUND", message: "Company not found" };
  return { data: await toDTO(prisma, c, actorId) };
}

export async function updateCompany(
  prisma: PrismaClient,
  companyId: string,
  input: UpdateCompanyInput,
  actorId: string,
): Promise<ServiceOk<CompanyDTO> | ServiceError> {
  const c = await prisma.company.findUnique({ where: { id: companyId } });
  if (!c || c.deletedAt) return { error: "NOT_FOUND", message: "Company not found" };
  const role = await callerRole(prisma, companyId, actorId);
  if (!isAdminOrOwner(role)) return { error: "FORBIDDEN", message: "Requires Company ADMIN or OWNER" };

  if (input.slug && input.slug !== c.slug) {
    const collision = await prisma.company.findUnique({ where: { slug: input.slug } });
    if (collision) return { error: "SLUG_CONFLICT", message: `Slug "${input.slug}" already in use` };
  }

  const updated = await prisma.company.update({
    where: { id: companyId },
    data: {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.slug !== undefined ? { slug: input.slug } : {}),
      ...(input.logoUrl !== undefined ? { logoUrl: input.logoUrl } : {}),
    },
  });
  return { data: await toDTO(prisma, updated, actorId) };
}
