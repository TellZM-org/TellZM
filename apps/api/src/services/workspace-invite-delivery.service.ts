/**
 * Who may receive a workspace invitation link in the API answer (spec 081 T114).
 * Company invitations are already limited to company administrators.
 */
import type { PrismaClient } from "@prisma/client";
import { INVITE_NEEDS_ADMIN } from "@axon/shared-types";
import { getPort } from "../edition/registry.js";
import { exposeInviteUrlForEdition } from "../lib/invite-public-url.js";
import { isOwnInstallation } from "./installation.service.js";
import { isMailAvailable } from "./mail/transport.js";

export const INVITE_NEEDS_ADMIN_MESSAGE =
  "This person has no account yet. Ask an administrator of the company to invite them first.";

function isPlaceholderClerkId(clerkId: string): boolean {
  return clerkId.startsWith("placeholder_");
}

async function isActiveCompanyAdmin(
  prisma: PrismaClient,
  companyId: string,
  userId: string,
): Promise<boolean> {
  const row = await prisma.companyMember.findUnique({
    where: { companyId_userId: { companyId, userId } },
    select: { isActive: true, role: true },
  });
  return Boolean(row?.isActive && (row.role === "OWNER" || row.role === "ADMIN"));
}

/** Refuse before any row is written when a placeholder could never receive the invite. */
export async function assertWorkspaceInviteDeliverable(
  prisma: PrismaClient,
  args: {
    workspaceId: string;
    inviterUserId: string;
    invitee: { clerkId: string } | null;
  },
): Promise<{ error: typeof INVITE_NEEDS_ADMIN; message: string } | null> {
  if (!isOwnInstallation() || !getPort("auth").localAccounts) return null;
  const inviteeIsPlaceholder = !args.invitee || isPlaceholderClerkId(args.invitee.clerkId);
  if (!inviteeIsPlaceholder) return null;

  const ws = await prisma.workspace.findUnique({
    where: { id: args.workspaceId },
    select: { companyId: true },
  });
  if (!ws) return null;

  if (await isActiveCompanyAdmin(prisma, ws.companyId, args.inviterUserId)) return null;
  if (isMailAvailable()) return null;

  return { error: INVITE_NEEDS_ADMIN, message: INVITE_NEEDS_ADMIN_MESSAGE };
}

/** Community edition: expose the link only when policy allows (installation rules). */
export async function resolveWorkspaceInviteUrlForResponse(
  prisma: PrismaClient,
  args: { workspaceId: string; inviterUserId: string; inviteeUserId: string; token: string },
): Promise<string | undefined> {
  const editionUrl = exposeInviteUrlForEdition(args.token);
  if (!editionUrl) return undefined;
  if (!isOwnInstallation()) return editionUrl;

  const user = await prisma.user.findUnique({
    where: { id: args.inviteeUserId },
    select: { clerkId: true },
  });
  if (!user) return undefined;
  if (!isPlaceholderClerkId(user.clerkId)) return editionUrl;

  const ws = await prisma.workspace.findUnique({
    where: { id: args.workspaceId },
    select: { companyId: true },
  });
  if (!ws) return undefined;
  if (await isActiveCompanyAdmin(prisma, ws.companyId, args.inviterUserId)) return editionUrl;
  return undefined;
}
