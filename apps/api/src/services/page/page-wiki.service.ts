import type { PrismaClient, Prisma } from "@prisma/client";
import type { ServiceError, ServiceResult } from "../../lib/service-result.js";
import type { WikiDTO, WikiDetailDTO, WikiPageDTO, CreateWikiInput, AddWikiPageInput } from "@axon/shared-types";
import { getPageAccess, pageWhere, type PageAccess } from "../project-access/index.js";
import { refuseNotMaker } from "../administrators.js";
import { checkPageAccess } from "./page-permission.service.js";

// A wiki belongs to the workspace; its pages follow their projects (spec 086 R15). Each reader gets the pages they may
// open, and counts of those. Changing a wiki, its pages included, is for its maker, an owner or an admin (spec 088).

function refuseWikiChange(prisma: PrismaClient, wiki: { workspaceId: string; createdById: string }, userId: string): Promise<ServiceError | null> {
  return refuseNotMaker(prisma, { workspaceId: wiki.workspaceId, userId, makerId: wiki.createdById, what: "wiki" });
}

/** The expert of a page answers for it as if they had made the wiki. */
function refuseVerifying(
  prisma: PrismaClient,
  entry: { wiki: { workspaceId: string; createdById: string }; expertOwnerId: string | null },
  userId: string,
): Promise<ServiceError | null> {
  return refuseWikiChange(prisma, entry.expertOwnerId === userId ? { ...entry.wiki, createdById: userId } : entry.wiki, userId);
}

const wikiInclude = (access: PageAccess) =>
  ({ _count: { select: { pages: { where: { page: pageWhere(access) } } } } }) satisfies Prisma.WikiInclude;

type WikiRow = Prisma.WikiGetPayload<{ include: ReturnType<typeof wikiInclude> }>;

async function wikisToDTO(prisma: PrismaClient, access: PageAccess, rows: WikiRow[]): Promise<WikiDTO[]> {
  const open = await prisma.page.findMany({ where: pageWhere(access, { id: { in: rows.map((row) => row.homePageId) } }), select: { id: true } });
  const openIds = new Set(open.map((page) => page.id));
  return rows.map((row) => ({
    id: row.id,
    workspaceId: row.workspaceId,
    name: row.name,
    description: row.description,
    homePageId: openIds.has(row.homePageId) ? row.homePageId : null,
    reviewCadenceDays: row.reviewCadenceDays,
    createdById: row.createdById,
    pageCount: row._count.pages,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }));
}

const WIKI_PAGE_INCLUDE = {
  page: { select: { title: true, updatedAt: true } },
} satisfies Prisma.WikiPageInclude;

type WikiPageRow = Prisma.WikiPageGetPayload<{ include: typeof WIKI_PAGE_INCLUDE }>;

function wikiPageToDTO(row: WikiPageRow, cadenceDays?: number | null): WikiPageDTO {
  const effectiveCadence = row.reviewCadenceOverride ?? cadenceDays;
  const lastReview = row.lastReviewedAt ?? row.createdAt;
  const isStale = effectiveCadence
    ? new Date().getTime() - lastReview.getTime() > effectiveCadence * 86400000
    : false;

  return {
    id: row.id,
    wikiId: row.wikiId,
    pageId: row.pageId,
    pageTitle: row.page.title ?? "Untitled",
    expertOwnerId: row.expertOwnerId,
    verified: row.verified,
    verifiedById: row.verifiedById,
    verifiedAt: row.verifiedAt?.toISOString() ?? null,
    lastReviewedAt: row.lastReviewedAt?.toISOString() ?? null,
    reviewCadenceOverride: row.reviewCadenceOverride,
    sortOrder: row.sortOrder,
    isStale,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function createWiki(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  input: CreateWikiInput,
): Promise<ServiceResult<WikiDTO>> {
  const access = await getPageAccess(prisma, userId, workspaceId);
  const page = await prisma.page.findFirst({ where: pageWhere(access, { id: input.homePageId, deletedAt: null }), select: { id: true } });
  if (!page) return { error: "NOT_FOUND", message: "Home page not found" };

  const row = await prisma.$transaction(async (tx) => {
    const wiki = await tx.wiki.create({
      data: {
        workspaceId,
        name: input.name,
        description: input.description,
        homePageId: input.homePageId,
        reviewCadenceDays: input.reviewCadenceDays,
        createdById: userId,
      },
    });
    await tx.wikiPage.create({
      data: { wikiId: wiki.id, pageId: input.homePageId, sortOrder: 0 },
    });
    return tx.wiki.findUniqueOrThrow({ where: { id: wiki.id }, include: wikiInclude(access) });
  });

  const [created] = await wikisToDTO(prisma, access, [row]);
  return { data: created! };
}

export async function getWiki(
  prisma: PrismaClient,
  wikiId: string,
  userId: string,
): Promise<ServiceResult<WikiDetailDTO>> {
  const wiki = await prisma.wiki.findUnique({ where: { id: wikiId }, select: { workspaceId: true } });
  if (!wiki) return { error: "NOT_FOUND", message: "Wiki not found" };
  const access = await getPageAccess(prisma, userId, wiki.workspaceId);
  const row = await prisma.wiki.findUniqueOrThrow({
    where: { id: wikiId },
    include: {
      ...wikiInclude(access),
      pages: { where: { page: pageWhere(access) }, include: WIKI_PAGE_INCLUDE, orderBy: { sortOrder: "asc" } },
    },
  });

  const [shown] = await wikisToDTO(prisma, access, [row]);
  return {
    data: {
      ...shown!,
      mayChange: (await refuseWikiChange(prisma, row, userId)) === null,
      pages: row.pages.map((p) => wikiPageToDTO(p, row.reviewCadenceDays)),
    },
  };
}

export async function listWikis(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
): Promise<ServiceResult<WikiDTO[]>> {
  const access = await getPageAccess(prisma, userId, workspaceId);
  const rows = await prisma.wiki.findMany({
    where: { workspaceId },
    include: wikiInclude(access),
    orderBy: { createdAt: "desc" },
  });
  return { data: await wikisToDTO(prisma, access, rows) };
}

export async function updateWiki(
  prisma: PrismaClient,
  wikiId: string,
  userId: string,
  input: Partial<Pick<CreateWikiInput, "name" | "description" | "reviewCadenceDays">>,
): Promise<ServiceResult<WikiDTO>> {
  const existing = await prisma.wiki.findUnique({ where: { id: wikiId } });
  if (!existing) return { error: "NOT_FOUND", message: "Wiki not found" };
  const refusal = await refuseWikiChange(prisma, existing, userId);
  if (refusal) return refusal;

  const access = await getPageAccess(prisma, userId, existing.workspaceId);
  const row = await prisma.wiki.update({
    where: { id: wikiId },
    data: {
      name: input.name,
      description: input.description,
      reviewCadenceDays: input.reviewCadenceDays,
    },
    include: wikiInclude(access),
  });

  const [updated] = await wikisToDTO(prisma, access, [row]);
  return { data: updated! };
}

export async function deleteWiki(
  prisma: PrismaClient,
  wikiId: string,
  userId: string,
): Promise<ServiceResult<{ deleted: true }>> {
  const existing = await prisma.wiki.findUnique({ where: { id: wikiId } });
  if (!existing) return { error: "NOT_FOUND", message: "Wiki not found" };
  const refusal = await refuseWikiChange(prisma, existing, userId);
  if (refusal) return refusal;

  await prisma.wiki.delete({ where: { id: wikiId } });
  return { data: { deleted: true } };
}

export async function addPage(
  prisma: PrismaClient,
  wikiId: string,
  userId: string,
  input: AddWikiPageInput,
): Promise<ServiceResult<WikiPageDTO>> {
  const wiki = await prisma.wiki.findUnique({ where: { id: wikiId } });
  if (!wiki) return { error: "NOT_FOUND", message: "Wiki not found" };
  const refusal = await refuseWikiChange(prisma, wiki, userId);
  if (refusal) return refusal;

  const page = await prisma.page.findFirst({
    where: { id: input.pageId, workspaceId: wiki.workspaceId, deletedAt: null },
    select: { id: true },
  });
  if (!page || !(await checkPageAccess(prisma, page.id, userId, "view"))) return { error: "NOT_FOUND", message: "Page not found" };

  const existing = await prisma.wikiPage.findUnique({
    where: { wikiId_pageId: { wikiId, pageId: input.pageId } },
  });
  if (existing) return { error: "CONFLICT", message: "Page already in wiki" };

  const maxSort = await prisma.wikiPage.aggregate({
    where: { wikiId },
    _max: { sortOrder: true },
  });

  const row = await prisma.wikiPage.create({
    data: {
      wikiId,
      pageId: input.pageId,
      expertOwnerId: input.expertOwnerId,
      sortOrder: input.sortOrder ?? (maxSort._max.sortOrder ?? 0) + 1,
    },
    include: WIKI_PAGE_INCLUDE,
  });

  return { data: wikiPageToDTO(row, wiki.reviewCadenceDays) };
}

/**
 * URL-guard helper (`belongs`) for /wikis/:wikiId/pages/:pageId. The child
 * `:pageId` param carries two different row kinds on this route family: the
 * DELETE route addresses the Page row (service removes the WikiPage join by
 * composite key), while the verify route's `:pageId` is the WikiPage ROW id
 * (route quirk — verifyPage expects a wikiPageId). True when pageId names a
 * live page in the wiki's workspace OR a WikiPage row attached to this wiki.
 */
export async function wikiPageChildBelongsToWiki(
  prisma: PrismaClient,
  wikiId: string | undefined,
  workspaceId: string,
  pageId: string,
): Promise<boolean> {
  if (!wikiId) return false;
  const page = await prisma.page.findFirst({
    where: { id: pageId, workspaceId, deletedAt: null },
    select: { id: true },
  });
  if (page) return true;
  const wikiPage = await prisma.wikiPage.findFirst({
    where: { id: pageId, wikiId },
    select: { id: true },
  });
  return wikiPage !== null;
}

/** `opens` of the guard, for the same two kinds of id: a closed page answers like a page that is not in the wiki. */
export async function wikiPageInUrlOpens(
  prisma: PrismaClient,
  params: Record<string, string | undefined>,
  userId: string,
): Promise<boolean> {
  const id = params["pageId"];
  if (id === undefined) return true;
  const row = await prisma.wikiPage.findUnique({ where: { id }, select: { pageId: true } });
  return checkPageAccess(prisma, row?.pageId ?? id, userId, "view", { allowDeleted: true });
}

export async function removePage(
  prisma: PrismaClient,
  wikiId: string,
  pageId: string,
  userId: string,
): Promise<ServiceResult<{ deleted: true }>> {
  const wp = await prisma.wikiPage.findUnique({
    where: { wikiId_pageId: { wikiId, pageId } },
    include: { wiki: true },
  });
  if (!wp) return { error: "NOT_FOUND", message: "Wiki page not found" };
  const refusal = await refuseWikiChange(prisma, wp.wiki, userId);
  if (refusal) return refusal;

  await prisma.wikiPage.delete({ where: { id: wp.id } });
  return { data: { deleted: true } };
}

export async function verifyPage(
  prisma: PrismaClient,
  wikiPageId: string,
  userId: string,
): Promise<ServiceResult<WikiPageDTO>> {
  const wp = await prisma.wikiPage.findUnique({
    where: { id: wikiPageId },
    include: { wiki: true },
  });
  if (!wp) return { error: "NOT_FOUND", message: "Wiki page not found" };
  const refusal = await refuseVerifying(prisma, wp, userId);
  if (refusal) return refusal;

  const row = await prisma.wikiPage.update({
    where: { id: wikiPageId },
    data: {
      verified: true,
      verifiedById: userId,
      verifiedAt: new Date(),
      lastReviewedAt: new Date(),
    },
    include: WIKI_PAGE_INCLUDE,
  });

  return { data: wikiPageToDTO(row, wp.wiki.reviewCadenceDays) };
}

export async function unverifyPage(
  prisma: PrismaClient,
  wikiPageId: string,
  userId: string,
): Promise<ServiceResult<WikiPageDTO>> {
  const wp = await prisma.wikiPage.findUnique({
    where: { id: wikiPageId },
    include: { wiki: true },
  });
  if (!wp) return { error: "NOT_FOUND", message: "Wiki page not found" };
  const refusal = await refuseVerifying(prisma, wp, userId);
  if (refusal) return refusal;

  const row = await prisma.wikiPage.update({
    where: { id: wikiPageId },
    data: {
      verified: false,
      verifiedById: null,
      verifiedAt: null,
    },
    include: WIKI_PAGE_INCLUDE,
  });

  return { data: wikiPageToDTO(row, wp.wiki.reviewCadenceDays) };
}

export async function getStaleness(
  prisma: PrismaClient,
  wikiId: string,
  userId: string,
): Promise<ServiceResult<WikiPageDTO[]>> {
  const wiki = await prisma.wiki.findUnique({ where: { id: wikiId } });
  if (!wiki) return { error: "NOT_FOUND", message: "Wiki not found" };

  const pages = await prisma.wikiPage.findMany({
    where: { wikiId, page: pageWhere(await getPageAccess(prisma, userId, wiki.workspaceId)) },
    include: WIKI_PAGE_INCLUDE,
    orderBy: { lastReviewedAt: "asc" },
  });

  const stale = pages
    .map((p) => wikiPageToDTO(p, wiki.reviewCadenceDays))
    .filter((p) => p.isStale);

  return { data: stale };
}
