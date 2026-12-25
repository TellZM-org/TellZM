import { createHash } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { ServiceResult } from "../../lib/service-result.js";
import { getPageAccess, pageWhere } from "../project-access/index.js";

/**
 * A page's fingerprint changes whenever its content may have changed, without
 * reading the content. It hashes `Page.updatedAt` and `Page.contentVersion`:
 * every write of the page's blocks (create, edit, move, delete, a live-edit
 * projection) increments `contentVersion` in the same transaction as the write
 * (spec 079), so the fingerprint changes on every block write by itself, and
 * `updatedAt` covers a change to the page row. `blockCount` and
 * `lastBlockUpdatedAt` are reported for the caller's convenience and are not
 * part of the hash. Clients that keep a local summary of a page (the
 * vibecoding skills' reference cache) compare fingerprints to know when to
 * read the page again.
 */
export interface PageFingerprint {
  pageId: string;
  title: string;
  updatedAt: string;
  blockCount: number;
  lastBlockUpdatedAt: string | null;
  fingerprint: string;
}

export interface MissingPage {
  pageId: string;
  missing: true;
}

export const MAX_FINGERPRINT_PAGES = 50;

export function computeFingerprint(pageUpdatedAt: Date, contentVersion: number): string {
  return createHash("sha256")
    .update(`${pageUpdatedAt.toISOString()}|${contentVersion}`)
    .digest("hex")
    .slice(0, 16);
}

export async function getPageFingerprints(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  pageIds: string[],
): Promise<ServiceResult<{ items: Array<PageFingerprint | MissingPage> }>> {
  const member = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId }, isActive: true, workspace: { deletedAt: null } },
  });
  if (!member) return { error: "FORBIDDEN", message: "Not a workspace member" };

  const ids = [...new Set(pageIds)];
  if (ids.length === 0) return { error: "VALIDATION_ERROR", message: "pageIds must not be empty" };
  if (ids.length > MAX_FINGERPRINT_PAGES) {
    return { error: "VALIDATION_ERROR", message: `At most ${MAX_FINGERPRINT_PAGES} pageIds per call` };
  }

  // A page closed to the person reads as missing.
  const pages = await prisma.page.findMany({
    where: pageWhere(await getPageAccess(prisma, userId, workspaceId), { id: { in: ids }, deletedAt: null }),
    select: { id: true, title: true, updatedAt: true, contentVersion: true },
  });
  const found = new Set(pages.map((p) => p.id));
  const stats = found.size
    ? await prisma.pageBlock.groupBy({
        by: ["pageId"],
        where: { pageId: { in: [...found] } },
        _count: { _all: true },
        _max: { updatedAt: true },
      })
    : [];
  const byPage = new Map(stats.map((s) => [s.pageId, s]));
  const pageById = new Map(pages.map((p) => [p.id, p]));

  const items = ids.map((id): PageFingerprint | MissingPage => {
    const page = pageById.get(id);
    if (!page) return { pageId: id, missing: true };
    const s = byPage.get(id);
    const blockCount = s?._count._all ?? 0;
    const last = s?._max.updatedAt ?? null;
    return {
      pageId: id,
      title: page.title,
      updatedAt: page.updatedAt.toISOString(),
      blockCount,
      lastBlockUpdatedAt: last ? last.toISOString() : null,
      fingerprint: computeFingerprint(page.updatedAt, page.contentVersion),
    };
  });
  return { data: { items } };
}
