import type { PrismaClient } from "@prisma/client";
import { recordSecurityEvent } from "../services/auth/security-event.service.js";

export async function recordInvitationLinkCreated(
  db: PrismaClient,
  input: { actorId: string | null; subjectUserId: string | null; ipAddress: string | null },
): Promise<void> {
  await recordSecurityEvent(db, {
    type: "invitation_link_created",
    actorId: input.actorId,
    subjectUserId: input.subjectUserId,
    ipAddress: input.ipAddress,
  });
}
