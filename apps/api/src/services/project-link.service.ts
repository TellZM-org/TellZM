import type { PrismaClient } from "@prisma/client";

export async function createProjectLink(
  prisma: PrismaClient,
  data: {
    parentProjectId: string;
    childProjectId: string;
    componentKey?: string;
    linkType: "TEMPLATE_COMPONENT" | "MANUAL" | "DEPENDENCY";
    templateInstanceId?: string;
  },
) {
  if (data.parentProjectId === data.childProjectId) {
    return { error: "BAD_REQUEST" as const, message: "Cannot link a project to itself" };
  }

  const link = await prisma.projectLink.create({
    data: {
      parentProjectId: data.parentProjectId,
      childProjectId: data.childProjectId,
      linkType: data.linkType,
      componentKey: data.componentKey,
      templateInstanceId: data.templateInstanceId,
    },
  });

  return { data: link };
}

export async function getChildLinks(prisma: PrismaClient, projectId: string) {
  const links = await prisma.projectLink.findMany({
    where: { parentProjectId: projectId },
    include: {
      child: { select: { id: true, name: true, color: true } },
    },
  });

  return { data: links };
}

export async function getParentLink(prisma: PrismaClient, projectId: string) {
  const link = await prisma.projectLink.findFirst({
    where: { childProjectId: projectId },
    include: {
      parent: { select: { id: true, name: true, color: true } },
    },
  });

  return { data: link };
}
