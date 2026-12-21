import type { PrismaClient, Prisma } from "@prisma/client";
import type { ServiceResult } from "../../lib/service-result.js";
import type {
  GuestPortalDTO,
  GuestAccountDTO,
  CreateGuestPortalInput,
  InviteGuestInput,
} from "@axon/shared-types";
import { assertCapability } from "../../edition/entitlements.js";

const PORTAL_INCLUDE = {
  _count: { select: { guests: true } },
} satisfies Prisma.GuestPortalInclude;

type PortalRow = Prisma.GuestPortalGetPayload<{ include: typeof PORTAL_INCLUDE }>;

function portalToDTO(row: PortalRow): GuestPortalDTO {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    name: row.name,
    logoUrl: row.logoUrl,
    primaryColor: row.primaryColor,
    footerText: row.footerText,
    rootPageId: row.rootPageId,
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

function guestToDTO(row: GuestRow): GuestAccountDTO {
  return {
    id: row.id,
    portalId: row.portalId,
    email: row.email,
    name: row.name,
    status: row.status,
    invitedById: row.invitedById,
    lastLoginAt: row.lastLoginAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    accessPageIds: row.access.map((a) => a.pageId),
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
  if (!page) return { error: "NOT_FOUND", message: "Root page not found" };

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

  return { data: portalToDTO(row) };
}

export async function getPortal(
  prisma: PrismaClient,
  portalId: string,
): Promise<ServiceResult<GuestPortalDTO>> {
  const row = await prisma.guestPortal.findUnique({
    where: { id: portalId },
    include: PORTAL_INCLUDE,
  });
  if (!row) return { error: "NOT_FOUND", message: "Portal not found" };
  return { data: portalToDTO(row) };
}

export async function listPortals(
  prisma: PrismaClient,
  workspaceId: string,
): Promise<ServiceResult<GuestPortalDTO[]>> {
  const rows = await prisma.guestPortal.findMany({
    where: { workspaceId },
    include: PORTAL_INCLUDE,
    orderBy: { createdAt: "desc" },
  });
  return { data: rows.map(portalToDTO) };
}

export async function updatePortal(
  prisma: PrismaClient,
  portalId: string,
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

  return { data: portalToDTO(row) };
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
  // own workspace — otherwise a member of workspace B could hand a guest of
  // their portal an access row on workspace A's page (uniform 404, no probe).
  const requestedIds = new Set(input.pages);
  const found = await prisma.page.findMany({
    where: { id: { in: [...requestedIds] }, workspaceId: portal.workspaceId, deletedAt: null },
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

  return { data: guestToDTO(row) };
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
): Promise<ServiceResult<GuestAccountDTO[]>> {
  const rows = await prisma.guestAccount.findMany({
    where: { portalId },
    include: GUEST_INCLUDE,
    orderBy: { createdAt: "desc" },
  });
  return { data: rows.map(guestToDTO) };
}

export async function getGuestAccess(
  prisma: PrismaClient,
  guestId: string,
): Promise<ServiceResult<{ guestId: string; pageIds: string[] }>> {
  const guest = await prisma.guestAccount.findUnique({
    where: { id: guestId },
    include: { access: { select: { pageId: true } } },
  });
  if (!guest) return { error: "NOT_FOUND", message: "Guest not found" };

  return { data: { guestId, pageIds: guest.access.map((a) => a.pageId) } };
}
