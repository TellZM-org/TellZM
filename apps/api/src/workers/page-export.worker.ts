import { prisma } from "@axon/db";
import { createWorker } from "../lib/worker-factory.js";
import { createNotification } from "../services/notification.service.js";
import { exportOpens } from "../services/page/page-export.service.js";

const worker = createWorker(
  "page-export",
  async (job) => {
    const { jobId } = job.data as { jobId: string };

    const exportJob = await prisma.pageExportJob.findUnique({ where: { id: jobId } });
    if (!exportJob) return;

    await prisma.pageExportJob.update({
      where: { id: jobId },
      data: { status: "processing" },
    });

    try {
      if (!(await exportOpens(prisma, exportJob))) throw new Error("Page not found");
      let resultUrl: string;

      switch (exportJob.format) {
        case "pdf":
          resultUrl = await exportPdf(exportJob.pageId, exportJob.wikiId);
          break;
        case "docx":
          resultUrl = await exportDocx(exportJob.pageId, exportJob.wikiId);
          break;
        case "markdown":
          resultUrl = await exportMarkdown(exportJob.pageId, exportJob.wikiId);
          break;
        case "html":
          resultUrl = await exportHtml(exportJob.pageId, exportJob.wikiId);
          break;
        default:
          throw new Error(`Unknown format: ${exportJob.format}`);
      }

      await prisma.pageExportJob.update({
        where: { id: jobId },
        data: { status: "complete", resultUrl, completedAt: new Date() },
      });

      await createNotification(prisma, {
        userIds: [exportJob.userId],
        type: "export_complete",
        title: `Export complete: ${exportJob.format.toUpperCase()}`,
        body: "Your export is ready for download",
        data: { jobId, resultUrl },
        about: exportJob.pageId === null ? null : { pageId: exportJob.pageId },
      });
    } catch (err) {
      await prisma.pageExportJob.update({
        where: { id: jobId },
        data: { status: "failed", errorMessage: (err as Error).message, completedAt: new Date() },
      });
    }
  },
  { concurrency: 2 },
);

async function exportPdf(_pageId: string | null, _wikiId: string | null): Promise<string> {
  // TODO: Implement with Playwright when dependency is added
  return `/exports/pdf-${Date.now()}.pdf`;
}

async function exportDocx(_pageId: string | null, _wikiId: string | null): Promise<string> {
  return `/exports/docx-${Date.now()}.docx`;
}

async function exportMarkdown(_pageId: string | null, _wikiId: string | null): Promise<string> {
  return `/exports/md-${Date.now()}.zip`;
}

async function exportHtml(_pageId: string | null, _wikiId: string | null): Promise<string> {
  return `/exports/html-${Date.now()}.zip`;
}

// Worker-level error reporting lives in the worker factory (T101).

export default worker;
