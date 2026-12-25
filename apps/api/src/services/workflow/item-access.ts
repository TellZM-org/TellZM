import type { PrismaClient } from "@prisma/client";
import { whoMayBeTold, type NotificationAbout } from "../notification-about.js";
import type { WorkflowEvent } from "./events.js";

type EventOfItem = Pick<WorkflowEvent, "workspaceId" | "projectId" | "item">;

/** What an event is about, for the messages of its run too (spec 086, R16). */
export function aboutItem({ workspaceId, projectId, item }: EventOfItem): NonNullable<NotificationAbout> {
  if (item.kind === "page" && item.id !== null) return { pageId: item.id };
  if (item.kind === "project") return { workspaceId, projectId: item.id };
  return { workspaceId, projectId, taskId: item.kind === "task" ? item.id : null };
}

/**
 * Whether a person can open what an event is about: the owner of a workflow and the creator of an app wire before
 * anything runs, and the person who asks for a test. A deleted task counts with its project. A thing without a project
 * (a form answer, an entry, a schedule) is open to every active member.
 */
export async function canOpenItem(prisma: PrismaClient, userId: string, event: EventOfItem): Promise<boolean> {
  return (await whoMayBeTold(prisma, [userId], aboutItem(event))).has(userId);
}
