import type { PrismaClient } from "@prisma/client";
import type { ServiceResult } from "../../lib/service-result.js";
import type { PageExportJobDTO, CreatePageExportInput } from "@axon/shared-types";
import { pageExportQueue } from "../../lib/queues.js";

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
    const page = await prisma.page.findFirst({
      where: { id: input.pageId, workspaceId, deletedAt: null },
    });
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
 * Export-job status is `self` class (access-control.md §1): when `requesterId`
 * is given, a job requested by anyone else answers the same NOT_FOUND as a
 * missing job, so one user cannot probe another's exports. Callers that have
 * already scoped the actor (workers, MCP) omit the argument.
 */
export async function getExportStatus(
  prisma: PrismaClient,
  jobId: string,
  requesterId?: string,
): Promise<ServiceResult<PageExportJobDTO>> {
  const row = requesterId
    ? await prisma.pageExportJob.findFirst({ where: { id: jobId, userId: requesterId } })
    : await prisma.pageExportJob.findUnique({ where: { id: jobId } });
  if (!row) return { error: "NOT_FOUND", message: "Export job not found" };
  return { data: rowToDTO(row) };
}

export async function listExports(
  prisma: PrismaClient,
  userId: string,
): Promise<ServiceResult<PageExportJobDTO[]>> {
  const rows = await prisma.pageExportJob.findMany({
    where: { userId },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  return { data: rows.map(rowToDTO) };
}
