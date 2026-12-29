import type { PrismaClient } from "@prisma/client";
import { DEFAULT_PMO_SECTIONS, type ProjectDocumentSection } from "@axon/shared-types";
import type { ServiceResult } from "../lib/service-result.js";
import { openProject } from "./project-access/index.js";

// The document of a project: purpose, scope, risks and so on. Until somebody writes it, it has the standard sections.

export type ProjectDocument = { projectId: string; projectName: string; sections: ProjectDocumentSection[] };

export async function getProjectDocument(prisma: PrismaClient, projectId: string, userId: string): Promise<ServiceResult<ProjectDocument>> {
  const access = await openProject(prisma, projectId, userId, "read");
  if ("error" in access) return access;
  return { data: await readDocument(prisma, projectId) };
}

async function readDocument(prisma: PrismaClient, projectId: string): Promise<ProjectDocument> {
  const { name, documentSections } = await prisma.project.findUniqueOrThrow({
    where: { id: projectId },
    select: { name: true, documentSections: true },
  });
  const stored = documentSections as ProjectDocumentSection[] | null;
  const sections = Array.isArray(stored) && stored.length > 0 ? stored : DEFAULT_PMO_SECTIONS;
  return { projectId, projectName: name, sections };
}

export async function replaceProjectDocument(
  prisma: PrismaClient,
  projectId: string,
  userId: string,
  sections: ProjectDocumentSection[],
): Promise<ServiceResult<{ sections: ProjectDocumentSection[] }>> {
  const access = await openProject(prisma, projectId, userId, "edit_projects");
  if ("error" in access) return access;
  await prisma.project.update({ where: { id: projectId }, data: { documentSections: sections } });
  return { data: { sections } };
}

/** Changes one section, or adds it at the end when the document has none with this key. */
export async function setProjectDocumentSection(
  prisma: PrismaClient,
  projectId: string,
  userId: string,
  section: { key: string; content: string; title?: string | undefined },
): Promise<ServiceResult<{ sections: ProjectDocumentSection[]; created: boolean }>> {
  const access = await openProject(prisma, projectId, userId, "edit_projects");
  if ("error" in access) return access;
  const { key, content, title } = section;
  const { sections: current } = await readDocument(prisma, projectId);
  const created = !current.some((one) => one.key === key);
  const sections = created
    ? [...current, { key, title: title ?? key, content }]
    : current.map((one) => (one.key === key ? { ...one, content, ...(title ? { title } : {}) } : one));
  await prisma.project.update({ where: { id: projectId }, data: { documentSections: sections } });
  return { data: { sections, created } };
}
