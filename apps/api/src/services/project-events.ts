import type { PrismaClient } from "@prisma/client";
import { getRealtimeSocketService } from "../lib/realtime-slot.js";
import { reportError } from "../lib/instrument.js";
import { projectAccessChanged } from "./project-access/index.js";

// Live events about a project itself (spec 086, contracts/realtime.md): after the commit, to the people who can open it.
// They never fail the write they follow.

function send(workspaceId: string, projectId: string, event: string, payload: unknown): void {
  try {
    getRealtimeSocketService()?.emitToProject(workspaceId, { projectId }, event, payload);
  } catch (err) {
    reportError(err, { tags: { area: "project-events", event, projectId } });
  }
}

/**
 * Projects are there: new, copied, or back from the bin. They are open to their members and, by the setting of a role,
 * to the teammates of those, so everybody's live rooms are looked at first.
 */
export async function publishProjectsCreated(prisma: PrismaClient, workspaceId: string, projectIds: readonly string[]): Promise<void> {
  if (projectIds.length === 0) return;
  await projectAccessChanged({ workspaceId });
  if (!getRealtimeSocketService()) return;
  try {
    const projects = await prisma.project.findMany({
      where: { id: { in: [...projectIds] }, workspaceId, deletedAt: null },
      include: { _count: { select: { sections: true, tasks: true } } },
    });
    for (const project of projects) send(workspaceId, project.id, "project:created", { project });
  } catch (err) {
    reportError(err, { tags: { area: "project-events", event: "project:created", workspaceId } });
  }
}

export function publishProjectUpdated(project: { id: string; workspaceId: string }, changes: Record<string, unknown>): void {
  send(project.workspaceId, project.id, "project:updated", { projectId: project.id, changes });
}

export async function publishProjectDeleted(project: { id: string; workspaceId: string }): Promise<void> {
  send(project.workspaceId, project.id, "project:deleted", { projectId: project.id });
  await projectAccessChanged({ workspaceId: project.workspaceId });
}
