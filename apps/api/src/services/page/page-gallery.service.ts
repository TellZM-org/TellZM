import type { PrismaClient, Prisma } from "@prisma/client";
import { blockPlainText } from "@axon/page-doc";
import { PRODUCT_NAME } from "@axon/shared-types";
import type { ServiceResult } from "../../lib/service-result.js";

export async function listCategories(
  prisma: PrismaClient,
): Promise<ServiceResult<unknown[]>> {
  const categories = await prisma.pageTemplateCategory.findMany({
    orderBy: { sortOrder: "asc" },
    include: { _count: { select: { templates: true } } },
  });

  return {
    data: categories.map(c => ({
      id: c.id,
      name: c.name,
      nameAr: c.nameAr,
      slug: c.slug,
      icon: c.icon,
      sortOrder: c.sortOrder,
      parentId: c.parentId,
      templateCount: c._count.templates,
    })),
  };
}

export async function listGalleryTemplates(
  prisma: PrismaClient,
  filters?: { category?: string; locale?: string; search?: string; cursor?: string; limit?: number },
): Promise<ServiceResult<{ items: unknown[]; nextCursor: string | null }>> {
  const limit = Math.min(filters?.limit ?? 50, 100);

  const where: Prisma.PageTemplateWhereInput = {
    deletedAt: null,
    status: "published",
    OR: [
      { visibility: "public" },
      { workspaceId: null },
    ],
  };

  if (filters?.category) {
    where.category = { slug: filters.category };
  }
  if (filters?.locale) {
    where.locale = filters.locale;
  }
  if (filters?.search) {
    where.name = { contains: filters.search, mode: "insensitive" };
  }

  const templates = await prisma.pageTemplate.findMany({
    where,
    orderBy: [{ installCount: "desc" }, { createdAt: "desc" }],
    take: limit + 1,
    ...(filters?.cursor && { cursor: { id: filters.cursor }, skip: 1 }),
    include: {
      category: { select: { id: true, name: true, nameAr: true, slug: true, icon: true } },
      author: { select: { name: true } },
    },
  });

  const hasMore = templates.length > limit;
  const items = hasMore ? templates.slice(0, limit) : templates;

  return {
    data: {
      items: items.map(t => ({
        id: t.id,
        name: t.name,
        description: t.description,
        icon: t.icon,
        coverImageUrl: t.coverImageUrl,
        category: t.category,
        locale: t.locale,
        tags: t.tags,
        installCount: t.installCount,
        authorName: t.workspaceId === null ? PRODUCT_NAME : t.author.name,
        createdAt: t.createdAt.toISOString(),
      })),
      nextCursor: hasMore ? items[items.length - 1]!.id : null,
    },
  };
}

export async function getTemplatePreview(
  prisma: PrismaClient,
  templateId: string,
): Promise<ServiceResult<unknown>> {
  const template = await prisma.pageTemplate.findFirst({
    where: { id: templateId, deletedAt: null },
    include: {
      versions: { orderBy: { version: "desc" }, take: 1 },
      category: true,
      author: { select: { name: true } },
    },
  });
  if (!template) return { error: "NOT_FOUND", message: "Template not found" };

  const version = template.versions[0];
  const blocks = version ? (version.blocks as Record<string, unknown>[]) : [];
  const variables = version ? (version.variables as unknown[]) : [];

  return {
    data: {
      id: template.id,
      name: template.name,
      description: template.description,
      icon: template.icon,
      category: template.category,
      locale: template.locale,
      tags: template.tags,
      installCount: template.installCount,
      authorName: template.workspaceId === null ? PRODUCT_NAME : template.author.name,
      sectionOutline: blocks
        .filter((b) => b.type === "heading")
        .map((b) => ({
          level: (b.props as Record<string, unknown>)?.level ?? 1,
          text: blockPlainText({ id: String(b.id ?? ""), type: "heading", content: b.content, props: b.props }),
        })),
      variables,
      blockCount: blocks.length,
    },
  };
}
