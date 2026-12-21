import type { Prisma, PrismaClient } from "@prisma/client";
import { BUILT_IN_ROLE_DEFAULTS } from "@axon/shared-types";
import { ensureGtdTable } from "./gtd.service.js";
import { fireAndForget } from "../lib/fire-and-forget.js";
import { getOrCreatePersonalCompany } from "./company-defaults.service.js";
import { scheduleSeatSync } from "../edition/entitlements.js";

export async function ensurePersonalWorkspace(prisma: PrismaClient, userId: string) {
  // Feature 060: demo users are confined to their sandbox. Skip the personal
  // workspace + GTD bootstrap entirely — they should only ever see one
  // workspace, the seeded demo.
  const user = await prisma.user.findUnique({ where: { id: userId }, select: { isDemoUser: true } });
  if (user?.isDemoUser) return null;

  const existing = await findPersonalWorkspace(prisma, userId);
  if (existing) return existing;

  // Every workspace lives under a Company. New personal workspaces hang off
  // the user's primary Company (auto-created if they have none).
  const companyId = await getOrCreatePersonalCompany(prisma, userId);
  if (companyId === null) return null;

  const ws = await prisma.$transaction(async (tx) => {
    // The first page of a new person sends several requests at once, and each of them comes here.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`personal-workspace:${userId}`}))`;
    return (await findPersonalWorkspace(tx, userId)) ?? createPersonalWorkspaceInTransaction(tx, userId, companyId);
  });
  await scheduleSeatSync(companyId);
  return ws;
}

function findPersonalWorkspace(db: Prisma.TransactionClient, userId: string) {
  return db.workspace.findFirst({
    where: {
      isPersonal: true,
      // Theirs, not one they were once let into.
      members: { some: { userId, role: "OWNER" } },
    },
  });
}

/** The personal workspace with its member and role, for a caller that holds a transaction. */
export async function createPersonalWorkspaceInTransaction(
  tx: Prisma.TransactionClient,
  userId: string,
  companyId: string,
) {
  const ws = await tx.workspace.create({
    data: {
      name: "My Workspace",
      slug: `personal-${userId}`,
      isPersonal: true,
      plan: "FREE",
      companyId,
      members: {
        create: { userId, role: "OWNER" },
      },
    },
  });

  // Seed built-in Owner role (matching feature 035 pattern)
  const ownerDef = BUILT_IN_ROLE_DEFAULTS.OWNER;
  const ownerRole = await tx.workspaceRole.create({
    data: {
      workspaceId: ws.id,
      name: ownerDef.name,
      description: ownerDef.description,
      isBuiltIn: true,
      capabilities: ownerDef.capabilities,
    },
  });

  // Set roleId on the member
  await tx.workspaceMember.updateMany({
    where: { workspaceId: ws.id, userId },
    data: { roleId: ownerRole.id },
  });

  return ws;
}

export async function getPersonalWorkspace(prisma: PrismaClient, userId: string) {
  const ws = await ensurePersonalWorkspace(prisma, userId);
  if (!ws) return null; // demo users, and an installation that is not set up yet

  // Fire-and-forget: ensure GTD table exists for this personal workspace
  fireAndForget(ensureGtdTable(prisma, userId, ws.id), "personal-workspace:ensure-gtd");

  const [projectCount, routineCount, tableCount] = await Promise.all([
    prisma.project.count({ where: { workspaceId: ws.id, deletedAt: null } }),
    prisma.routine.count({ where: { workspaceId: ws.id, deletedAt: null } }),
    prisma.baseTable.count({ where: { workspaceId: ws.id } }),
  ]);

  return {
    id: ws.id,
    name: ws.name,
    slug: ws.slug,
    isPersonal: true as const,
    projectCount,
    routineCount,
    tableCount,
  };
}
