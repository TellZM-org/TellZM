import type { PrismaClient, Prisma } from "@prisma/client";
import type { ServiceResult } from "../../lib/service-result.js";
import type {
  GuestPortalDTO,
  GuestAccountDTO,
  CreateGuestPortalInput,
  InviteGuestInput,
} from "@axon/shared-types";
import { assertCapability } from "../../edition/entitlements.js";
import { getPageAccess, pageWhere, type PageAccess } from "../project-access/index.js";
import { checkPageAccess } from "./page-permission.service.js";

const PORTAL_INCLUDE = {
  _count: { select: { guests: true } },
} satisfies Prisma.GuestPortalInclude;

type PortalRow = Prisma.GuestPortalGetPayload<{ include: typeof PORTAL_INCLUDE }>;

async function openPageIds(prisma: PrismaClient, access: PageAccess, pageIds: string[]): Promise<Set<string>> {
  const rows = await prisma.page.findMany({ where: pageWhere(access, { id: { in: pageIds } }), select: { id: true } });
  return new Set(rows.map((page) => page.id));
}

async function portalsToDTO(prisma: PrismaClient, rows: PortalRow[], workspaceId: string, viewerId: string): Promise<GuestPortalDTO[]> {
  const open = await openPageIds(prisma, await getPageAccess(prisma, viewerId, workspaceId), rows.map((row) => row.rootPageId));
  return rows.map((row) => portalToDTO(row, open));
}

/** A portal belongs to the workspace; which page it opens with is told only to people who can read that page (spec 086 R15). */
function portalToDTO(row: PortalRow, open: Set<string>): GuestPortalDTO {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    name: row.name,
    logoUrl: row.logoUrl,
    primaryColor: row.primaryColor,
    footerText: row.footerText,
    rootPageId: open.has(row.rootPageId) ? row.rootPageId : null,
    canComment: row.canComment,
    canDownload: row.canDownload,
    createdById: row.createdById,
    guestCount: row._count.guests,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

const GUEST_INCLUDE = {
  access: { select: { pageId: true } },
} satisfies Prisma.GuestAccountInclude;

type GuestRow = Prisma.GuestAccountGetPayload<{ include: typeof GUEST_INCLUDE }>;

function guestToDTO(row: GuestRow, open: Set<string>): GuestAccountDTO {
  return {
    id: row.id,
    portalId: row.portalId,
    email: row.email,
    name: row.name,
    status: row.status,
    invitedById: row.invitedById,
    lastLoginAt: row.lastLoginAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    accessPageIds: row.access.map((a) => a.pageId).filter((pageId) => open.has(pageId)),
  };
}

/**
 * URL-guard helper for /portals/:portalId/guests/:guestId: true only when the
 * guest account row is attached to the portal named in the same URL.
 */
export async function guestBelongsToPortal(
  prisma: PrismaClient,
  guestId: string,
  portalId: string | undefined,
): Promise<boolean> {
  if (!portalId) return false;
  const guest = await prisma.guestAccount.findUnique({
    where: { id: guestId },
    select: { portalId: true },
  });
  return guest !== null && guest.portalId === portalId;
}

export async function createPortal(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  input: CreateGuestPortalInput,
): Promise<ServiceResult<GuestPortalDTO>> {
  const page = await prisma.page.findFirst({
    where: { id: input.rootPageId, workspaceId, deletedAt: null },
  });
  // Whoever opens a page to guests must be able to read it.
  if (!page || !(await checkPageAccess(prisma, page.id, userId, "view"))) return { error: "NOT_FOUND", message: "Root page not found" };

  const capGate = await assertCapability(prisma, { workspaceId }, "guestPortals", {
    actorUserId: userId,
  });
  if (!capGate.ok) return capGate.error;

  const row = await prisma.guestPortal.create({
    data: {
      workspaceId,
      name: input.name,
      rootPageId: input.rootPageId,
      logoUrl: input.logoUrl,
      primaryColor: input.primaryColor,
      footerText: input.footerText,
      canComment: input.canComment,
      canDownload: input.canDownload,
      createdById: userId,
    },
    include: PORTAL_INCLUDE,
  });

  return { data: portalToDTO(row, new Set([page.id])) };
}

export async function getPortal(
  prisma: PrismaClient,
  portalId: string,
  viewerId: string,
): Promise<ServiceResult<GuestPortalDTO>> {
  const row = await prisma.guestPortal.findUnique({
    where: { id: portalId },
    include: PORTAL_INCLUDE,
  });
  if (!row) return { error: "NOT_FOUND", message: "Portal not found" };
  return { data: (await portalsToDTO(prisma, [row], row.workspaceId, viewerId))[0]! };
}

export async function listPortals(
  prisma: PrismaClient,
  workspaceId: string,
  viewerId: string,
): Promise<ServiceResult<GuestPortalDTO[]>> {
  const rows = await prisma.guestPortal.findMany({
    where: { workspaceId },
    include: PORTAL_INCLUDE,
    orderBy: { createdAt: "desc" },
  });
  return { data: await portalsToDTO(prisma, rows, workspaceId, viewerId) };
}

export async function updatePortal(
  prisma: PrismaClient,
  portalId: string,
  viewerId: string,
  input: Partial<Omit<CreateGuestPortalInput, "rootPageId">>,
): Promise<ServiceResult<GuestPortalDTO>> {
  const existing = await prisma.guestPortal.findUnique({ where: { id: portalId } });
  if (!existing) return { error: "NOT_FOUND", message: "Portal not found" };

  const row = await prisma.guestPortal.update({
    where: { id: portalId },
    data: {
      name: input.name,
      logoUrl: input.logoUrl,
      primaryColor: input.primaryColor,
      footerText: input.footerText,
      canComment: input.canComment,
      canDownload: input.canDownload,
    },
    include: PORTAL_INCLUDE,
  });

  return { data: (await portalsToDTO(prisma, [row], row.workspaceId, viewerId))[0]! };
}

export async function deletePortal(
  prisma: PrismaClient,
  portalId: string,
): Promise<ServiceResult<{ deleted: true }>> {
  const existing = await prisma.guestPortal.findUnique({ where: { id: portalId } });
  if (!existing) return { error: "NOT_FOUND", message: "Portal not found" };

  await prisma.guestPortal.delete({ where: { id: portalId } });
  return { data: { deleted: true } };
}

export async function inviteGuest(
  prisma: PrismaClient,
  portalId: string,
  userId: string,
  input: InviteGuestInput,
): Promise<ServiceResult<GuestAccountDTO>> {
  const portal = await prisma.guestPortal.findUnique({ where: { id: portalId } });
  if (!portal) return { error: "NOT_FOUND", message: "Portal not found" };

  // The pages a guest gets live in the request BODY, so the route's workspace
  // guard cannot see them. Every page id must be a live page of the portal's
  // own workspace that the person inviting can read — otherwise a member of
  // workspace B could hand a guest of their portal an access row on workspace
  // A's page (uniform 404, no probe).
  const requestedIds = new Set(input.pages);
  const access = await getPageAccess(prisma, userId, portal.workspaceId);
  const found = await prisma.page.findMany({
    where: pageWhere(access, { id: { in: [...requestedIds] }, deletedAt: null }),
    select: { id: true },
  });
  if (found.length !== requestedIds.size) {
    return { error: "NOT_FOUND", message: "Page not found" };
  }

  const existing = await prisma.guestAccount.findUnique({
    where: { portalId_email: { portalId, email: input.email } },
  });
  if (existing) return { error: "CONFLICT", message: "Guest already invited" };

  const capGate = await assertCapability(
    prisma,
    { workspaceId: portal.workspaceId },
    "guestPortals",
    { actorUserId: userId },
  );
  if (!capGate.ok) return capGate.error;

  const row = await prisma.guestAccount.create({
    data: {
      portalId,
      email: input.email,
      name: input.name,
      invitedById: userId,
      access: {
        create: input.pages.map((pageId) => ({ pageId })),
      },
    },
    include: GUEST_INCLUDE,
  });

  return { data: guestToDTO(row, requestedIds) };
}

export async function revokeGuest(
  prisma: PrismaClient,
  guestId: string,
): Promise<ServiceResult<{ deleted: true }>> {
  const existing = await prisma.guestAccount.findUnique({ where: { id: guestId } });
  if (!existing) return { error: "NOT_FOUND", message: "Guest not found" };

  await prisma.guestAccount.delete({ where: { id: guestId } });
  return { data: { deleted: true } };
}

export async function listGuests(
  prisma: PrismaClient,
  portalId: string,
  viewerId: string,
): Promise<ServiceResult<GuestAccountDTO[]>> {
  const portal = await prisma.guestPortal.findUnique({ where: { id: portalId }, select: { workspaceId: true } });
  if (!portal) return { error: "NOT_FOUND", message: "Portal not found" };
  const rows = await prisma.guestAccount.findMany({
    where: { portalId },
    include: GUEST_INCLUDE,
    orderBy: { createdAt: "desc" },
  });
  const access = await getPageAccess(prisma, viewerId, portal.workspaceId);
  const open = await openPageIds(prisma, access, [...new Set(rows.flatMap((row) => row.access.map((a) => a.pageId)))]);
  return { data: rows.map((row) => guestToDTO(row, open)) };
}
