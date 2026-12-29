import type { PrismaClient } from "@prisma/client";
import { hasCapability } from "../permission-resolver.service.js";
import { asMissing, openProject, type AccessRefusal, type OpenedProject, type ProjectPurpose } from "../project-access/index.js";

const PROCESS_SELECT = {
  id: true,
  workspaceId: true,
  projectId: true,
  ownerTeamId: true,
  responsibleUserId: true,
  slaHours: true,
} as const;

export type OpenedProcess = {
  process: {
    id: string;
    workspaceId: string;
    projectId: string;
    ownerTeamId: string;
    responsibleUserId: string;
    slaHours: number;
  };
  member: OpenedProject["member"];
};

/** One process by its id: for people who may view processes, and as open as the project it was made from (spec 086). */
export async function openProcess(
  prisma: PrismaClient,
  processTemplateId: string,
  userId: string,
  purpose: ProjectPurpose,
): Promise<OpenedProcess | AccessRefusal> {
  const missing = "Process template not found";
  const process = await prisma.processTemplate.findUnique({ where: { id: processTemplateId }, select: PROCESS_SELECT });
  if (!process || !(await hasCapability(prisma, userId, process.workspaceId, "view_processes"))) {
    return { error: "NOT_FOUND", message: missing };
  }
  const opened = await openProject(prisma, process.projectId, userId, purpose);
  if ("error" in opened) return asMissing(opened, missing);
  return { process, member: opened.member };
}
