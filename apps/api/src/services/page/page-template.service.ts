import type { PrismaClient, Prisma } from "@prisma/client";
import { BLOCK_LOAD_ORDER } from "./block-order.js";
import type { ServiceError, ServiceResult } from "../../lib/service-result.js";
import type {
  PageTemplateDTO,
  PageTemplateVersionDTO,
  CreatePageTemplateInput,
  UpdatePageTemplateInput,
} from "@axon/shared-types";
import { checkPageAccess } from "./page-permission.service.js";
import { readTemplateBlocks } from "./template-blocks.js";

const TEMPLATE_INCLUDE = {
  category: true,
  author: { select: { id: true, name: true } },
} satisfies Prisma.PageTemplateInclude;

type TemplateRow = Prisma.PageTemplateGetPayload<{ include: typeof TEMPLATE_INCLUDE }>;

function versionToDTO(v: {
  id: string;
  templateId: string;
  version: number;
  blocks: unknown;
  variables: unknown;
  actions: unknown;
  conditions: unknown;
  changelog: string | null;
  publishedAt: Date;
}): PageTemplateVersionDTO {
  return {
    id: v.id,
    templateId: v.templateId,
    version: v.version,
    // In the one block format; the stored version is never rewritten (spec 079, T047).
    blocks: readTemplateBlocks(v.blocks),
    variables: v.variables as PageTemplateVersionDTO["variables"],
    actions: v.actions as PageTemplateVersionDTO["actions"],
    conditions: v.conditions as PageTemplateVersionDTO["conditions"],
    changelog: v.changelog,
    publishedAt: v.publishedAt.toISOString(),
  };
}

function templateToDTO(row: TemplateRow, versionData?: PageTemplateVersionDTO): PageTemplateDTO {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    sourcePageId: row.sourcePageId,
    name: row.name,
    description: row.description,
    icon: row.icon,
    coverImageUrl: row.coverImageUrl,
    categoryId: row.categoryId,
    category: row.category
      ? {
          id: row.category.id,
          name: row.category.name,
          nameAr: row.category.nameAr,
          slug: row.category.slug,
          icon: row.category.icon,
          sortOrder: row.category.sortOrder,
          parentId: row.category.parentId,
        }
      : null,
    locale: row.locale,
    visibility: row.visibility,
    status: row.status,
    currentVersion: row.currentVersion,
    installCount: row.installCount,
    tags: row.tags,
    authorId: row.authorId,
    authorName: row.author.name ?? undefined,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    currentVersionData: versionData,
  };
}

/**
 * Read access for one page template (spec 078, §2a): the active-member floor of
 * the owning workspace; a global library template (workspaceId null) is
 * readable by any signed-in caller. Returns the ServiceError to answer with, or
 * null when the caller may proceed.
 *
 * Lives here because the guard's templateId resolver cannot resolve global
 * templates (no owning workspace), so the plugin's read routes are in the
 * guard's `except` and enforce this rule themselves.
 */
export async function assertTemplateReadable(
  prisma: PrismaClient,
  templateId: string,
  userId: string,
): Promise<ServiceError | null> {
  const template = await prisma.pageTemplate.findUnique({
    where: { id: templateId },
    select: { deletedAt: true, workspaceId: true },
  });
  if (!template || template.deletedAt !== null) {
    return { error: "NOT_FOUND", message: "Template not found" };
  }
  if (template.workspaceId === null) return null;

  const member = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId: template.workspaceId, userId } },
    select: {
      isActive: true,
      workspace: { select: { deletedAt: true } },
      user: { select: { deletedAt: true } },
    },
  });
  const active =
    member !== null &&
    member.isActive &&
    member.workspace.deletedAt === null &&
    member.user.deletedAt === null;
  if (!active) return { error: "NOT_FOUND", message: "Template not found" };
  return null;
}

export async function createFromPage(
  prisma: PrismaClient,
  sourcePageId: string,
  userId: string,
  workspaceId: string,
  input: CreatePageTemplateInput,
): Promise<ServiceResult<PageTemplateDTO>> {
  const page = await prisma.page.findFirst({
    where: { id: sourcePageId, deletedAt: null },
    include: { blocks: { orderBy: BLOCK_LOAD_ORDER } },
  });
  if (!page) return { error: "NOT_FOUND", message: "Source page not found" };

  // The source page is content copied out — the caller needs read access to it
  // (spec 078 §2 behaviour 5: the body's sourcePageId is checked here, not in
  // the URL guard, which cannot see the body). Uses the existing page access
  // check; refusal is the same NOT_FOUND as a missing page.
  const canReadSource = await checkPageAccess(prisma, sourcePageId, userId, "view");
  if (!canReadSource) return { error: "NOT_FOUND", message: "Source page not found" };

  const blockTree = page.blocks.map((b) => ({
    type: b.type,
    content: b.content,
    props: b.props,
    position: b.position,
    direction: b.direction,
    parentBlockId: b.parentBlockId,
  }));

  const result = await prisma.$transaction(async (tx) => {
    const template = await tx.pageTemplate.create({
      data: {
        workspaceId,
        sourcePageId,
        name: input.name,
        description: input.description ?? null,
        icon: input.icon ?? null,
        categoryId: input.categoryId ?? null,
        locale: input.locale ?? "en",
        tags: input.tags ?? [],
        authorId: userId,
        currentVersion: 1,
      },
      include: TEMPLATE_INCLUDE,
    });

    const version = await tx.pageTemplateVersion.create({
      data: {
        templateId: template.id,
        version: 1,
        blocks: blockTree as unknown as Prisma.InputJsonValue,
        variables: [] as unknown as Prisma.InputJsonValue,
        actions: [] as unknown as Prisma.InputJsonValue,
        conditions: [] as unknown as Prisma.InputJsonValue,
      },
    });

    return { template, version };
  });

  return { data: templateToDTO(result.template, versionToDTO(result.version)) };
}

export async function listTemplates(
  prisma: PrismaClient,
  workspaceId: string,
  filters?: {
    category?: string;
    locale?: string;
    search?: string;
    status?: string;
    cursor?: string;
    limit?: number;
  },
): Promise<ServiceResult<{ items: PageTemplateDTO[]; nextCursor: string | null }>> {
  const limit = Math.min(filters?.limit ?? 50, 200);

  const where: Prisma.PageTemplateWhereInput = {
    deletedAt: null,
    OR: [
      { workspaceId },
      { visibility: "public", status: "published" },
    ],
  };

  if (filters?.category) where.categoryId = filters.category;
  if (filters?.locale) where.locale = filters.locale;
  if (filters?.status) where.status = filters.status;
  if (filters?.search) where.name = { contains: filters.search, mode: "insensitive" };
  if (filters?.cursor) where.id = { gt: filters.cursor };

  const rows = await prisma.pageTemplate.findMany({
    where,
    include: TEMPLATE_INCLUDE,
    orderBy: [{ createdAt: "desc" }],
    take: limit + 1,
  });

  const hasMore = rows.length > limit;
  const items = hasMore ? rows.slice(0, limit) : rows;
  const nextCursor = hasMore ? items[items.length - 1]!.id : null;

  return { data: { items: items.map((r) => templateToDTO(r)), nextCursor } };
}

export async function getTemplate(
  prisma: PrismaClient,
  templateId: string,
): Promise<ServiceResult<PageTemplateDTO>> {
  const template = await prisma.pageTemplate.findFirst({
    where: { id: templateId, deletedAt: null },
    include: TEMPLATE_INCLUDE,
  });
  if (!template) return { error: "NOT_FOUND", message: "Template not found" };

  const version = await prisma.pageTemplateVersion.findUnique({
    where: { templateId_version: { templateId, version: template.currentVersion } },
  });

  return {
    data: templateToDTO(template, version ? versionToDTO(version) : undefined),
  };
}

export async function updateTemplate(
  prisma: PrismaClient,
  templateId: string,
  input: UpdatePageTemplateInput,
): Promise<ServiceResult<PageTemplateDTO>> {
  const existing = await prisma.pageTemplate.findFirst({
    where: { id: templateId, deletedAt: null },
  });
  if (!existing) return { error: "NOT_FOUND", message: "Template not found" };

  const updated = await prisma.pageTemplate.update({
    where: { id: templateId },
    data: {
      ...(input.name !== undefined && { name: input.name }),
      ...(input.description !== undefined && { description: input.description }),
      ...(input.icon !== undefined && { icon: input.icon }),
      ...(input.coverImageUrl !== undefined && { coverImageUrl: input.coverImageUrl }),
      ...(input.categoryId !== undefined && { categoryId: input.categoryId }),
      ...(input.locale !== undefined && { locale: input.locale }),
      ...(input.tags !== undefined && { tags: input.tags }),
      ...(input.visibility !== undefined && { visibility: input.visibility }),
      ...(input.status !== undefined && { status: input.status }),
    },
    include: TEMPLATE_INCLUDE,
  });

  return { data: templateToDTO(updated) };
}

export async function deleteTemplate(
  prisma: PrismaClient,
  templateId: string,
): Promise<ServiceResult<{ deleted: true }>> {
  const template = await prisma.pageTemplate.findFirst({
    where: { id: templateId, deletedAt: null },
  });
  if (!template) return { error: "NOT_FOUND", message: "Template not found" };

  await prisma.pageTemplate.update({
    where: { id: templateId },
    data: { deletedAt: new Date() },
  });

  return { data: { deleted: true } };
}
