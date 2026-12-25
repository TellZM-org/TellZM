import type { PrismaClient } from "@prisma/client";
import type { ServiceResult } from "../../lib/service-result.js";
import type { PageExportJobDTO, CreatePageExportInput } from "@axon/shared-types";
import { pageExportQueue } from "../../lib/queues.js";
import { getPageAccess, pageWhere } from "../project-access/index.js";
import { checkPageAccess } from "./page-permission.service.js";

type ExportRow = {
  id: string;
  pageId: string | null;
  wikiId: string | null;
  workspaceId: string;
  userId: string;
  format: string;
  status: string;
  resultUrl: string | null;
  errorMessage: string | null;
  createdAt: Date;
  completedAt: Date | null;
};

function rowToDTO(row: ExportRow): PageExportJobDTO {
  return {
    id: row.id,
    pageId: row.pageId,
    wikiId: row.wikiId,
    workspaceId: row.workspaceId,
    userId: row.userId,
    format: row.format,
    status: row.status,
    resultUrl: row.resultUrl,
    errorMessage: row.errorMessage,
    createdAt: row.createdAt.toISOString(),
    completedAt: row.completedAt?.toISOString() ?? null,
  };
}

/**
 * Whether the person who asked for the export may (still) read what is in it. Asked at the request, when the file is
 * made and when it is fetched, because access can end in between. A wiki is open to every member; the file itself has to
 * leave out the pages that are closed to this person.
 */
export async function exportOpens(prisma: PrismaClient, job: Pick<ExportRow, "pageId" | "wikiId" | "workspaceId" | "userId">): Promise<boolean> {
  if (job.pageId) return checkPageAccess(prisma, job.pageId, job.userId, "view", { allowDeleted: true });
  if (!job.wikiId) return false;
  const access = await getPageAccess(prisma, job.userId, job.workspaceId);
  return access.all || access.member;
}

export async function requestExport(
  prisma: PrismaClient,
  userId: string,
  workspaceId: string,
  input: CreatePageExportInput,
): Promise<ServiceResult<PageExportJobDTO>> {
  if (!input.pageId && !input.wikiId) {
    return { error: "BAD_REQUEST", message: "Either pageId or wikiId is required" };
  }

  if (input.pageId) {
    const access = await getPageAccess(prisma, userId, workspaceId);
    const page = await prisma.page.findFirst({ where: pageWhere(access, { id: input.pageId, deletedAt: null }), select: { id: true } });
    if (!page) return { error: "NOT_FOUND", message: "Page not found" };
  }

  if (input.wikiId) {
    const wiki = await prisma.wiki.findFirst({
      where: { id: input.wikiId, workspaceId },
    });
    if (!wiki) return { error: "NOT_FOUND", message: "Wiki not found" };
  }

  const row = await prisma.pageExportJob.create({
    data: {
      pageId: input.pageId ?? null,
      wikiId: input.wikiId ?? null,
      workspaceId,
      userId,
      format: input.format,
    },
  });

  await pageExportQueue.add("export", {
    jobId: row.id,
    pageId: input.pageId,
    wikiId: input.wikiId,
    format: input.format,
    workspaceId,
  });

  return { data: rowToDTO(row) };
}

/**
 * Export-job status is `self` class (access-control.md §1): a job requested by
 * anyone else, or of a page that has closed since, answers the same NOT_FOUND
 * as a missing job.
 */
export async function getExportStatus(
  prisma: PrismaClient,
  jobId: string,
  requesterId: string,
): Promise<ServiceResult<PageExportJobDTO>> {
  const row = await prisma.pageExportJob.findFirst({ where: { id: jobId, userId: requesterId } });
  if (!row || !(await exportOpens(prisma, row))) return { error: "NOT_FOUND", message: "Export job not found" };
  return { data: rowToDTO(row) };
}
