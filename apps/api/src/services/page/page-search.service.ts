import { Prisma, type PrismaClient } from "@prisma/client";
import type { ServiceResult } from "../../lib/service-result.js";
import type { PageDTO } from "@axon/shared-types";
import { getPageAccess, pageSql } from "../project-access/index.js";
import { hideClosedPlaces, isOpenProject } from "./page-place.js";

type SearchResult = PageDTO & { excerpt?: string };

// ─── Search Pages ───────────────────────────────────────────

export async function searchPages(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  opts: {
    query: string;
    status?: string;
    ownerId?: string;
    projectId?: string;
    limit?: number;
  },
): Promise<ServiceResult<SearchResult[]>> {
  // Verify membership
  const member = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId }, isActive: true, workspace: { deletedAt: null } },
  });
  if (!member) return { error: "FORBIDDEN", message: "Not a workspace member" };

  const limit = Math.min(opts.limit ?? 20, 100);
  const searchTerm = opts.query.trim();
  if (!searchTerm) return { data: [] };
  const access = await getPageAccess(prisma, userId, workspaceId);
  if (opts.projectId && !isOpenProject(access, opts.projectId)) return { data: [] };

  // Use ILIKE for a pragmatic search (no tsvector column exists).
  // A block's text is its "plainText" (written by every block writer, spec 079);
  // rows that predate it have "plainText" = '' until the conversion fills it and
  // are read the way they always were (string content, or the "text" of each run).
  const pattern = `%${searchTerm}%`;
  const conditions = [
    Prisma.sql`p."workspaceId" = ${workspaceId}`,
    Prisma.sql`p."deletedAt" IS NULL`,
    pageSql(access, Prisma.sql`p`),
    Prisma.sql`(p."title" ILIKE ${pattern} OR b_agg."blockText" ILIKE ${pattern})`,
  ];
  if (opts.status) conditions.push(Prisma.sql`p."status" = ${opts.status}`);
  if (opts.ownerId) conditions.push(Prisma.sql`p."ownerId" = ${opts.ownerId}`);
  if (opts.projectId) conditions.push(Prisma.sql`p."projectId" = ${opts.projectId}`);

  const sql = Prisma.sql`
    SELECT
      p."id", p."workspaceId", p."parentPageId", p."projectId", p."spaceId",
      p."title", p."icon", p."coverImageUrl", p."ownerId",
      p."status", p."properties", p."sortOrder", p."assignedToCompanyId",
      p."createdAt", p."updatedAt", p."deletedAt", p."deletedById", p."contentVersion",
      u."name" AS "ownerName", u."avatarUrl" AS "ownerAvatarUrl"
    FROM "Page" p
    LEFT JOIN "User" u ON u."id" = p."ownerId"
    LEFT JOIN LATERAL (
      SELECT string_agg(
        CASE
          WHEN b."plainText" <> '' THEN b."plainText"
          WHEN jsonb_typeof(b."content") = 'string' THEN b."content"::text
          WHEN jsonb_typeof(b."content") = 'array' THEN (
            SELECT string_agg(elem->>'text', ' ' ORDER BY elem_index)
            FROM jsonb_array_elements(b."content") WITH ORDINALITY AS runs(elem, elem_index)
            WHERE elem->>'text' IS NOT NULL
          )
          ELSE ''
        END,
        ' '
        ORDER BY b."position", b."createdAt", b."id"
      ) AS "blockText"
      FROM "PageBlock" b WHERE b."pageId" = p."id"
    ) b_agg ON TRUE
    WHERE ${Prisma.join(conditions, " AND ")}
    ORDER BY
      CASE WHEN p."title" ILIKE ${pattern} THEN 0 ELSE 1 END,
      p."updatedAt" DESC
    LIMIT ${limit}
  `;

  const rows = await prisma.$queryRaw<Array<{
    id: string;
    workspaceId: string;
    parentPageId: string | null;
    projectId: string | null;
    spaceId: string | null;
    title: string;
    icon: string | null;
    coverImageUrl: string | null;
    ownerId: string;
    status: string;
    properties: Record<string, unknown>;
    sortOrder: number;
    assignedToCompanyId: string | null;
    createdAt: Date;
    updatedAt: Date;
    deletedAt: Date | null;
    deletedById: string | null;
    contentVersion: number;
    ownerName: string | null;
    ownerAvatarUrl: string | null;
  }>>(sql);

  const results: SearchResult[] = rows.map((row) => ({
    id: row.id,
    workspaceId: row.workspaceId,
    parentPageId: row.parentPageId,
    projectId: row.projectId,
    spaceId: row.spaceId,
    title: row.title,
    icon: row.icon,
    coverImageUrl: row.coverImageUrl,
    ownerId: row.ownerId,
    status: row.status,
    properties: row.properties ?? {},
    sortOrder: row.sortOrder,
    assignedToCompanyId: row.assignedToCompanyId,
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
    updatedAt: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : String(row.updatedAt),
    deletedAt: null,
    deletedById: null,
    contentVersion: row.contentVersion,
    ownerName: row.ownerName ?? undefined,
    ownerAvatarUrl: row.ownerAvatarUrl ?? undefined,
  }));

  return { data: await hideClosedPlaces(prisma, access, results) };
}
