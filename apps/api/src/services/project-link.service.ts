import type { PrismaClient } from "@prisma/client";
import { getProjectAccess, projectWhere } from "./project-access/index.js";

/** The projects below a project, as far as they are open to the person. */
export async function getChildLinks(prisma: PrismaClient, project: { id: string; workspaceId: string }, userId: string) {
  const access = await getProjectAccess(prisma, userId, project.workspaceId);
  const links = await prisma.projectLink.findMany({
    where: { parentProjectId: project.id, child: projectWhere(access) },
    include: {
      child: { select: { id: true, name: true, color: true } },
    },
  });

  return { data: links };
}
