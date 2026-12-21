import type { PrismaClient } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { publishWorkflowEvents } from "./events.js";

// `member.joined` (spec 080, T116). A person became an active member of a workspace: an invite was accepted,
// a sign-up accepted a pending invite, or a template action added them directly. The item is the WorkspaceMember
// row (lib/workflow/context.ts loads it by that id); the person is in `data.userId`.
//
// Publish only after the membership is committed. A pending invite (issued, not yet accepted) is not a join.

export type MemberJoin = {
  /** The WorkspaceMember row's id: the event's item. */
  memberId: string;
  workspaceId: string;
  /** The person who joined. */
  userId: string;
  /** Who made the join: the joiner for an accept, the person who ran the action for a direct add. */
  actorId: string;
};

/** Publishes one `member.joined` event per join. Call after the caller's transaction has committed. */
export async function publishMemberJoined(prisma: PrismaClient, joins: readonly MemberJoin[]): Promise<void> {
  if (joins.length === 0) return;
  await publishWorkflowEvents(
    prisma,
    joins.map((join) => ({
      eventId: randomUUID(),
      type: "member.joined" as const,
      workspaceId: join.workspaceId,
      projectId: null,
      actorId: join.actorId,
      item: { kind: "member" as const, id: join.memberId },
      data: { userId: join.userId },
    })),
  );
}
