import type { PrismaClient } from "@prisma/client";
import { deepEqual } from "@axon/page-doc";
import type { ServiceError, ServiceResult } from "../../lib/service-result.js";
import { readTemplateBlocks } from "./template-blocks.js";
import { BlockContentError, refuseLargeInterpretedContent } from "./page-block-row.js";
import { actionProjectRefusal, actionTableRefusal } from "./page-place.js";
import { refusePublishing, refuseTemplateChange } from "./page-template.service.js";

/**
 * Both URL version ids must belong to the URL's template (spec 078 §2 item 4).
 * diffVersions resolves versions by their own ids, so without this a member of
 * workspace B could pair their own templateId with another workspace's version
 * ids and read its block contents. The route calls this before diffVersions;
 * refusal is the same NOT_FOUND as a missing version.
 */
export async function assertVersionsBelongToTemplate(
  prisma: PrismaClient,
  templateId: string,
  v1Id: string,
  v2Id: string,
): Promise<ServiceError | null> {
  const rows = await prisma.pageTemplateVersion.findMany({
    where: { id: { in: [v1Id, v2Id] } },
    select: { id: true, templateId: true },
  });
  const bothFoundAndOwned =
    rows.length === 2 && rows.every((r) => r.templateId === templateId);
  if (!bothFoundAndOwned) return { error: "NOT_FOUND", message: "Version not found" };
  return null;
}

export async function publishVersion(
  prisma: PrismaClient,
  templateId: string,
  userId: string,
  input: { blocks: unknown[]; variables: unknown[]; actions: unknown[]; conditions: unknown[]; changelog?: string },
): Promise<ServiceResult<{ id: string; version: number }>> {
  const template = await prisma.pageTemplate.findFirst({
    where: { id: templateId, deletedAt: null },
    include: { versions: { orderBy: { version: "desc" }, take: 1, select: { actions: true } } },
  });
  if (!template) return { error: "NOT_FOUND", message: "Template not found" };
  const refusal =
    (await refuseTemplateChange(prisma, template, userId)) ??
    (template.visibility === "public" ? await refusePublishing(prisma, template.workspaceId, userId) : null);
  if (refusal) return refusal;

  if (template.workspaceId !== null) {
    const saver = { workspaceId: template.workspaceId, userId };
    const stored = template.versions[0]?.actions;
    const closed =
      (await actionProjectRefusal(prisma, saver, input.actions, stored)) ?? (await actionTableRefusal(prisma, saver, input.actions, stored));
    if (closed) return closed;
  }

  // Every page made from this version reads its blocks: text or rows too large to read are refused here (T076 C1).
  for (const [index, block] of input.blocks.entries()) {
    if (typeof block !== "object" || block === null || !("type" in block) || typeof block.type !== "string") continue;
    try {
      refuseLargeInterpretedContent(block.type, "content" in block ? block.content : undefined);
    } catch (error) {
      if (error instanceof BlockContentError) return { error: "VALIDATION", message: error.atIndex(index).message };
      throw error;
    }
  }

  const nextVersion = template.currentVersion + 1;

  const version = await prisma.$transaction(async (tx) => {
    const v = await tx.pageTemplateVersion.create({
      data: {
        templateId,
        version: nextVersion,
        blocks: input.blocks as object,
        variables: input.variables as object,
        actions: input.actions as object,
        conditions: input.conditions as object,
        changelog: input.changelog,
      },
    });

    await tx.pageTemplate.update({
      where: { id: templateId },
      data: { currentVersion: nextVersion, status: "published" },
    });

    await tx.templateInstance.updateMany({
      where: { templateId, upgradeStatus: { not: "dismissed" } },
      data: { upgradeStatus: "upgrade_available" },
    });

    return v;
  });

  return { data: { id: version.id, version: version.version } };
}

export async function listVersions(
  prisma: PrismaClient,
  templateId: string,
): Promise<ServiceResult<unknown[]>> {
  const versions = await prisma.pageTemplateVersion.findMany({
    where: { templateId },
    orderBy: { version: "desc" },
    select: { id: true, version: true, changelog: true, publishedAt: true, createdAt: true },
  });
  return { data: versions };
}

export async function getVersion(
  prisma: PrismaClient,
  versionId: string,
): Promise<ServiceResult<unknown>> {
  const v = await prisma.pageTemplateVersion.findUnique({ where: { id: versionId } });
  if (!v) return { error: "NOT_FOUND", message: "Version not found" };
  return { data: v };
}

type BlockDiff = { position: number; type: string; content?: unknown };

/** A stored entry that is not a block reads as a block with nothing in it. */
function asRecord(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

export async function diffVersions(
  prisma: PrismaClient,
  v1Id: string,
  v2Id: string,
): Promise<ServiceResult<{ added: BlockDiff[]; removed: BlockDiff[]; modified: BlockDiff[] }>> {
  const [v1, v2] = await Promise.all([
    prisma.pageTemplateVersion.findUnique({ where: { id: v1Id } }),
    prisma.pageTemplateVersion.findUnique({ where: { id: v2Id } }),
  ]);
  if (!v1 || !v2) return { error: "NOT_FOUND", message: "Version not found" };

  // Both sides in the one block format (spec 079, T047): a block stored in an older shape and its canonical
  // twin are the same block. Compared by structure, not by JSON text (key order is not kept, R-B9).
  const blocks1 = readTemplateBlocks(v1.blocks).map(asRecord);
  const blocks2 = readTemplateBlocks(v2.blocks).map(asRecord);

  const added: BlockDiff[] = [];
  const removed: BlockDiff[] = [];
  const modified: BlockDiff[] = [];

  const maxLen = Math.max(blocks1.length, blocks2.length);
  for (let i = 0; i < maxLen; i++) {
    const b1 = blocks1[i];
    const b2 = blocks2[i];

    if (!b1 && b2) {
      added.push({ position: i, type: b2.type as string, content: b2.content });
    } else if (b1 && !b2) {
      removed.push({ position: i, type: b1.type as string, content: b1.content });
    } else if (b1 && b2) {
      if (!deepEqual(b1.content, b2.content) || b1.type !== b2.type) {
        modified.push({ position: i, type: b2.type as string, content: b2.content });
      }
    }
  }

  return { data: { added, removed, modified } };
}
