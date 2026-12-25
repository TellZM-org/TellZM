import type { PrismaClient } from "@prisma/client";
import { asMissing, openProject, type AccessRefusal, type OpenedProject, type Purpose } from "../project-access/index.js";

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

/** One process by its id. It is as open as the project it was made from (spec 086). */
export async function openProcess(
  prisma: PrismaClient,
  processTemplateId: string,
  userId: string,
  purpose: Purpose,
): Promise<OpenedProcess | AccessRefusal> {
  const missing = "Process template not found";
  const process = await prisma.processTemplate.findUnique({ where: { id: processTemplateId }, select: PROCESS_SELECT });
  if (!process) return { error: "NOT_FOUND", message: missing };
  const opened = await openProject(prisma, process.projectId, userId, purpose);
  if ("error" in opened) return asMissing(opened, missing);
  return { process, member: opened.member };
}
