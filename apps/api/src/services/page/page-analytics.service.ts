import type { PrismaClient } from "@prisma/client";
import type { ServiceResult } from "../../lib/service-result.js";
import type { PageViewDTO } from "@axon/shared-types";
import { getPageAccess, pageWhere } from "../project-access/index.js";

export async function recordView(
  prisma: PrismaClient,
  pageId: string,
  workspaceId: string,
  viewerId: string | undefined,
  isPublic: boolean,
  meta: {
    referrer?: string;
    searchQuery?: string;
    userAgent?: string;
    duration?: number;
    scrollDepth?: number;
    viewerHash?: string;
  },
): Promise<ServiceResult<PageViewDTO>> {
  const row = await prisma.pageView.create({
    data: {
      pageId,
      workspaceId,
      viewerId: viewerId ?? null,
      viewerHash: meta.viewerHash ?? null,
      isPublic,
      referrer: meta.referrer ?? null,
      searchQuery: meta.searchQuery ?? null,
      userAgent: meta.userAgent ?? null,
      duration: meta.duration ?? null,
      scrollDepth: meta.scrollDepth ?? null,
    },
  });

  return {
    data: {
      id: row.id,
      pageId: row.pageId,
      workspaceId: row.workspaceId,
      viewerId: row.viewerId,
      isPublic: row.isPublic,
      referrer: row.referrer,
      searchQuery: row.searchQuery,
      duration: row.duration,
      scrollDepth: row.scrollDepth,
      createdAt: row.createdAt.toISOString(),
    },
  };
}

type PageStats = {
  uniqueViewers: number;
  totalViews: number;
  avgDuration: number | null;
  avgScrollDepth: number | null;
  topReferrers: { referrer: string; count: number }[];
  topSearchQueries: { query: string; count: number }[];
};

export async function getPageStats(
  prisma: PrismaClient,
  pageId: string,
  dateRange?: { from: Date; to: Date },
): Promise<ServiceResult<PageStats>> {
  const where = {
    pageId,
    ...(dateRange
      ? { createdAt: { gte: dateRange.from, lte: dateRange.to } }
      : {}),
  };

  const [aggregate, views] = await Promise.all([
    prisma.pageView.aggregate({
      where,
      _count: true,
      _avg: { duration: true, scrollDepth: true },
    }),
    prisma.pageView.findMany({
      where,
      select: { viewerId: true, viewerHash: true, referrer: true, searchQuery: true },
    }),
  ]);

  const uniqueIds = new Set(
    views
      .map((v) => v.viewerId ?? v.viewerHash)
      .filter(Boolean),
  );

  const referrerCounts = new Map<string, number>();
  const queryCounts = new Map<string, number>();

  for (const v of views) {
    if (v.referrer) referrerCounts.set(v.referrer, (referrerCounts.get(v.referrer) ?? 0) + 1);
    if (v.searchQuery) queryCounts.set(v.searchQuery, (queryCounts.get(v.searchQuery) ?? 0) + 1);
  }

  const topReferrers = [...referrerCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([referrer, count]) => ({ referrer, count }));

  const topSearchQueries = [...queryCounts.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
    .map(([query, count]) => ({ query, count }));

  return {
    data: {
      uniqueViewers: uniqueIds.size,
      totalViews: aggregate._count,
      avgDuration: aggregate._avg.duration,
      avgScrollDepth: aggregate._avg.scrollDepth,
      topReferrers,
      topSearchQueries,
    },
  };
}

type WorkspaceStats = {
  topViewedPages: { pageId: string; title: string; views: number }[];
  stalestPages: { pageId: string; title: string; updatedAt: string }[];
  mostCommentedPages: { pageId: string; title: string; commentCount: number }[];
};

export async function getWorkspaceStats(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  dateRange?: { from: Date; to: Date },
): Promise<ServiceResult<WorkspaceStats>> {
  const access = await getPageAccess(prisma, userId, workspaceId);
  const viewWhere = {
    workspaceId,
    page: pageWhere(access),
    ...(dateRange
      ? { createdAt: { gte: dateRange.from, lte: dateRange.to } }
      : {}),
  };

  const viewsByPage = await prisma.pageView.groupBy({
    by: ["pageId"],
    where: viewWhere,
    _count: true,
    orderBy: { _count: { pageId: "desc" } },
    take: 10,
  });

  const topPageIds = viewsByPage.map((v) => v.pageId);
  const topPages = topPageIds.length
    ? await prisma.page.findMany({
        where: { id: { in: topPageIds } },
        select: { id: true, title: true },
      })
    : [];
  const titleMap = new Map(topPages.map((p) => [p.id, p.title ?? "Untitled"]));

  const topViewedPages = viewsByPage.map((v) => ({
    pageId: v.pageId,
    title: titleMap.get(v.pageId) ?? "Untitled",
    views: v._count,
  }));

  const stalestPages = await prisma.page.findMany({
    where: pageWhere(access, { deletedAt: null }),
    orderBy: { updatedAt: "asc" },
    take: 10,
    select: { id: true, title: true, updatedAt: true },
  });

  const commentsByPage = await prisma.pageComment.groupBy({
    by: ["pageId"],
    where: { page: pageWhere(access) },
    _count: true,
    orderBy: { _count: { pageId: "desc" } },
    take: 10,
  });

  const commentPageIds = commentsByPage.map((c) => c.pageId);
  const commentPages = commentPageIds.length
    ? await prisma.page.findMany({
        where: { id: { in: commentPageIds } },
        select: { id: true, title: true },
      })
    : [];
  const commentTitleMap = new Map(commentPages.map((p) => [p.id, p.title ?? "Untitled"]));

  return {
    data: {
      topViewedPages,
      stalestPages: stalestPages.map((p) => ({
        pageId: p.id,
        title: p.title ?? "Untitled",
        updatedAt: p.updatedAt.toISOString(),
      })),
      mostCommentedPages: commentsByPage.map((c) => ({
        pageId: c.pageId,
        title: commentTitleMap.get(c.pageId) ?? "Untitled",
        commentCount: c._count,
      })),
    },
  };
}
