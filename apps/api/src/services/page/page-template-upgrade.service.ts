import type { PrismaClient } from "@prisma/client";
import type { ServiceError, ServiceResult } from "../../lib/service-result.js";
import { createBlocksRaw } from "./page-block.service.js";
import { checkPageAccess } from "./page-permission.service.js";
import { bumpContentVersion } from "./page-block-row.js";
import { rewritePageAndReset } from "./page-document.service.js";
import { currentLiveDeps } from "./live/registry.js";
import { readTemplateBlocks } from "./template-blocks.js";

type UpgradeStatus = {
  upgradeStatus: string;
  instanceVersion: number;
  latestVersion: number;
  templateName: string;
  diff?: { added: number; removed: number; modified: number };
};

export async function checkUpgrade(
  prisma: PrismaClient,
  pageId: string,
): Promise<ServiceResult<UpgradeStatus>> {
  const instance = await prisma.templateInstance.findUnique({
    where: { pageId },
    include: {
      template: { select: { name: true, currentVersion: true } },
      version: { select: { version: true } },
    },
  });
  if (!instance) return { error: "NOT_FOUND", message: "Page is not a template instance" };

  const result: UpgradeStatus = {
    upgradeStatus: instance.upgradeStatus,
    instanceVersion: instance.version.version,
    latestVersion: instance.template.currentVersion,
    templateName: instance.template.name,
  };

  if (instance.upgradeStatus === "upgrade_available") {
    const latestVersion = await prisma.pageTemplateVersion.findFirst({
      where: { templateId: instance.templateId },
      orderBy: { version: "desc" },
    });
    if (latestVersion) {
      const oldBlocks = instance.version.version;
      const newBlocks = (latestVersion.blocks as unknown[]).length;
      result.diff = { added: Math.max(0, newBlocks - oldBlocks), removed: 0, modified: 0 };
    }
  }

  return { data: result };
}

/** Renewing a page, and putting the hint away, change the page. */
async function refuseReader(prisma: PrismaClient, pageId: string, userId: string): Promise<ServiceError | null> {
  if (await checkPageAccess(prisma, pageId, userId, "edit")) return null;
  return { error: "FORBIDDEN", message: "You can only renew a page that you may edit." };
}

export async function applyUpgrade(
  prisma: PrismaClient,
  pageId: string,
  userId: string,
): Promise<ServiceResult<{ added: number; unchanged: number }>> {
  const refusal = await refuseReader(prisma, pageId, userId);
  if (refusal) return refusal;
  const instance = await prisma.templateInstance.findUnique({
    where: { pageId },
    include: {
      version: true,
      template: {
        include: { versions: { orderBy: { version: "desc" }, take: 1 } },
      },
    },
  });
  if (!instance) return { error: "NOT_FOUND", message: "Page is not a template instance" };
  if (instance.upgradeStatus !== "upgrade_available") {
    return { error: "BAD_REQUEST", message: "No upgrade available" };
  }

  const latestVersion = instance.template.versions[0];
  if (!latestVersion) return { error: "NOT_FOUND", message: "No latest version" };

  const oldCount = Array.isArray(instance.version.blocks) ? instance.version.blocks.length : 0;
  // The new template blocks in the one block format (spec 079, T047), or kept as they are when the package does
  // not recognise them: copies of stored rows. The stored versions are not rewritten.
  const newBlocks = readTemplateBlocks(latestVersion.blocks);

  const toAdd = newBlocks.slice(oldCount);
  let unchanged = 0;
  if (toAdd.length > 0) {
    // Applying a template to a page that may be open is a reset, and stays one (spec 079, phase 8): not a
    // write through the live document. Appended after the page's last block, read under the page lock; the
    // page's live document is projected first, then rebuilt from the rows, and people on the page receive
    // `page:reset` (reason "upgrade"). It is not a caller of `writeBesideLive`.
    await rewritePageAndReset(currentLiveDeps(), pageId, "upgrade", async (tx) => {
      await bumpContentVersion(tx, pageId);
      const existing = await tx.pageBlock.findMany({ where: { pageId }, select: { position: true } });
      unchanged = existing.length;
      const maxPosition = existing.length > 0 ? Math.max(...existing.map((b) => b.position)) : 0;
      const added = toAdd.map((entry, offset) => {
        const block = typeof entry === "object" && entry !== null && !Array.isArray(entry) ? (entry as Record<string, unknown>) : {};
        return {
          type: typeof block.type === "string" ? block.type : "paragraph",
          content: block.content ?? {},
          props: block.props ?? {},
          position: maxPosition + 1 + offset,
          direction: "auto",
        };
      });
      await createBlocksRaw(tx, pageId, added, userId, { onUnrecognised: "keep", bump: false });
    }, prisma);
  } else {
    unchanged = await prisma.pageBlock.count({ where: { pageId } });
  }
  const addedCount = toAdd.length;

  await prisma.templateInstance.update({
    where: { pageId },
    data: {
      versionId: latestVersion.id,
      upgradeStatus: "current",
      dismissedVersion: null,
    },
  });

  return { data: { added: addedCount, unchanged } };
}

export async function dismissUpgrade(
  prisma: PrismaClient,
  pageId: string,
  userId: string,
): Promise<ServiceResult<{ upgradeStatus: string }>> {
  const refusal = await refuseReader(prisma, pageId, userId);
  if (refusal) return refusal;
  const instance = await prisma.templateInstance.findUnique({ where: { pageId } });
  if (!instance) return { error: "NOT_FOUND", message: "Page is not a template instance" };

  const latestVersion = await prisma.pageTemplateVersion.findFirst({
    where: { templateId: instance.templateId },
    orderBy: { version: "desc" },
  });

  await prisma.templateInstance.update({
    where: { pageId },
    data: {
      upgradeStatus: "dismissed",
      dismissedVersion: latestVersion?.version ?? null,
    },
  });

  return { data: { upgradeStatus: "dismissed" } };
}
