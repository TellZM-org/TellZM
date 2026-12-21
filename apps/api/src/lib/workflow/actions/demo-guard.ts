import type { PrismaClient } from "@prisma/client";
import { isDemoWorkspace, isDemoUser } from "../../../edition/demo.js";

// Spec 078 T067, carried into the action modules. The outbound steps (email, webhook) never run
// for work done on behalf of a demo sandbox. This is the check the old executor
// (action-executor.ts, demoSandboxBlocked) made, copied so that file is not imported. The
// workspace decides; the owner who acts and the person who made the change are checked too.

export async function demoSandboxBlocked(
  prisma: PrismaClient,
  input: { workspaceId: string; ownerId: string; actorId: string | null },
  label: string,
): Promise<boolean> {
  if (await isDemoWorkspace(prisma, input.workspaceId)) {
    // eslint-disable-next-line no-console
    console.info(`[workflow-action] ${label} skipped: demo sandbox workspace=${input.workspaceId}`);
    return true;
  }
  if (await isDemoUser(prisma, input.ownerId)) {
    // eslint-disable-next-line no-console
    console.info(`[workflow-action] ${label} skipped: owner is a demo user owner=${input.ownerId}`);
    return true;
  }
  if (input.actorId !== null && (await isDemoUser(prisma, input.actorId))) {
    // eslint-disable-next-line no-console
    console.info(`[workflow-action] ${label} skipped: actor is a demo user actor=${input.actorId}`);
    return true;
  }
  return false;
}
