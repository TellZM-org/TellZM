import type { PrismaClient, Prisma } from "@prisma/client";
import type { ServiceResult } from "../../lib/service-result.js";
import type { PagePinDTO } from "@axon/shared-types";
import { getPageAccess, pageWhere } from "../project-access/index.js";

const PIN_INCLUDE = {
  page: { select: { title: true, icon: true } },
} satisfies Prisma.PagePinInclude;

type PinRow = Prisma.PagePinGetPayload<{ include: typeof PIN_INCLUDE }>;

function pinToDTO(row: PinRow): PagePinDTO {
  return {
    id: row.id,
    userId: row.userId,
    pageId: row.pageId,
    pageTitle: row.page.title ?? "Untitled",
    pageIcon: row.page.icon,
    createdAt: row.createdAt.toISOString(),
  };
}

/** The pages this person may read, in all their workspaces. Pins, visits and reviews stay stored when access ends. */
async function readablePages(prisma: PrismaClient, userId: string): Promise<Prisma.PageWhereInput> {
  const memberships = await prisma.workspaceMember.findMany({
    where: { userId, isActive: true, workspace: { deletedAt: null } },
    select: { workspaceId: true },
  });
  return { OR: await Promise.all(memberships.map(async ({ workspaceId }) => pageWhere(await getPageAccess(prisma, userId, workspaceId)))) };
}

export async function pinPage(
  prisma: PrismaClient,
  userId: string,
  pageId: string,
): Promise<ServiceResult<PagePinDTO>> {
  const page = await prisma.page.findFirst({
    where: { id: pageId, deletedAt: null },
  });
  if (!page) return { error: "NOT_FOUND", message: "Page not found" };

  const existing = await prisma.pagePin.findUnique({
    where: { userId_pageId: { userId, pageId } },
  });
  if (existing) return { error: "CONFLICT", message: "Page already pinned" };

  const row = await prisma.pagePin.create({
    data: { userId, pageId },
    include: PIN_INCLUDE,
  });

  return { data: pinToDTO(row) };
}

export async function unpinPage(
  prisma: PrismaClient,
  userId: string,
  pageId: string,
): Promise<ServiceResult<{ deleted: true }>> {
  const existing = await prisma.pagePin.findUnique({
    where: { userId_pageId: { userId, pageId } },
  });
  if (!existing) return { error: "NOT_FOUND", message: "Pin not found" };

  await prisma.pagePin.delete({ where: { id: existing.id } });
  return { data: { deleted: true } };
}

export async function listPins(
  prisma: PrismaClient,
  userId: string,
): Promise<ServiceResult<PagePinDTO[]>> {
  const rows = await prisma.pagePin.findMany({
    where: { userId, page: await readablePages(prisma, userId) },
    include: PIN_INCLUDE,
    orderBy: { createdAt: "desc" },
  });
  return { data: rows.map(pinToDTO) };
}

type RecentPage = {
  pageId: string;
  title: string;
  icon: string | null;
  lastVisited: string;
};

export async function getRecentlyVisited(
  prisma: PrismaClient,
  userId: string,
  limit: number = 20,
): Promise<ServiceResult<RecentPage[]>> {
  const cap = Math.min(limit, 50);

  const views = await prisma.pageView.findMany({
    where: { viewerId: userId, page: await readablePages(prisma, userId) },
    orderBy: { createdAt: "desc" },
    distinct: ["pageId"],
    take: cap,
    select: { pageId: true, createdAt: true },
  });

  if (!views.length) return { data: [] };

  const pages = await prisma.page.findMany({
    where: { id: { in: views.map((v) => v.pageId) }, deletedAt: null },
    select: { id: true, title: true, icon: true },
  });
  const pageMap = new Map(pages.map((p) => [p.id, p]));

  const result: RecentPage[] = [];
  for (const v of views) {
    const p = pageMap.get(v.pageId);
    if (p) {
      result.push({
        pageId: p.id,
        title: p.title ?? "Untitled",
        icon: p.icon,
        lastVisited: v.createdAt.toISOString(),
      });
    }
  }

  return { data: result };
}

type OwnedPage = {
  id: string;
  title: string;
  icon: string | null;
  status: string;
  updatedAt: string;
};

export async function getMyPages(
  prisma: PrismaClient,
  userId: string,
  workspaceId: string,
): Promise<ServiceResult<OwnedPage[]>> {
  const pages = await prisma.page.findMany({
    where: pageWhere(await getPageAccess(prisma, userId, workspaceId), { ownerId: userId, deletedAt: null }),
    orderBy: { updatedAt: "desc" },
    select: { id: true, title: true, icon: true, status: true, updatedAt: true },
  });

  return {
    data: pages.map((p) => ({
      id: p.id,
      title: p.title ?? "Untitled",
      icon: p.icon,
      status: p.status,
      updatedAt: p.updatedAt.toISOString(),
    })),
  };
}

export async function getSharedWithMe(
  prisma: PrismaClient,
  userId: string,
  workspaceId: string,
): Promise<ServiceResult<OwnedPage[]>> {
  // The share itself opens the page, also when its project is closed.
  const permissions = await prisma.pagePermission.findMany({
    where: { subjectType: "user", subjectId: userId, page: { workspaceId, deletedAt: null, ownerId: { not: userId } } },
    include: {
      page: { select: { id: true, title: true, icon: true, status: true, updatedAt: true } },
    },
    orderBy: { createdAt: "desc" },
  });

  return {
    data: permissions.map((perm) => ({
      id: perm.page.id,
      title: perm.page.title ?? "Untitled",
      icon: perm.page.icon,
      status: perm.page.status,
      updatedAt: perm.page.updatedAt.toISOString(),
    })),
  };
}

type AwaitingReviewPage = {
  wikiPageId: string;
  wikiId: string;
  wikiName: string;
  pageId: string;
  pageTitle: string;
  lastReviewedAt: string | null;
  daysSinceReview: number;
};

export async function getAwaitingReview(
  prisma: PrismaClient,
  userId: string,
): Promise<ServiceResult<AwaitingReviewPage[]>> {
  const wikiPages = await prisma.wikiPage.findMany({
    where: { expertOwnerId: userId, page: await readablePages(prisma, userId) },
    include: {
      wiki: { select: { id: true, name: true, reviewCadenceDays: true } },
      page: { select: { title: true } },
    },
  });

  const now = new Date();
  const result: AwaitingReviewPage[] = [];

  for (const wp of wikiPages) {
    const cadence = wp.reviewCadenceOverride ?? wp.wiki.reviewCadenceDays;
    if (!cadence) continue;

    const lastReview = wp.lastReviewedAt ?? wp.createdAt;
    const daysSince = Math.floor((now.getTime() - lastReview.getTime()) / 86400000);

    if (daysSince >= cadence) {
      result.push({
        wikiPageId: wp.id,
        wikiId: wp.wikiId,
        wikiName: wp.wiki.name,
        pageId: wp.pageId,
        pageTitle: wp.page.title ?? "Untitled",
        lastReviewedAt: wp.lastReviewedAt?.toISOString() ?? null,
        daysSinceReview: daysSince,
      });
    }
  }

  result.sort((a, b) => b.daysSinceReview - a.daysSinceReview);
  return { data: result };
}
