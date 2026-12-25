import { Prisma, type PrismaClient } from "@prisma/client";
import type { ServiceResult } from "../../lib/service-result.js";
import type { AdvancedSearchInput, AdvancedSearchResult } from "@axon/shared-types";
import { getPageAccess, pageSql } from "../project-access/index.js";

function buildTsQuery(text: string, operators?: string): string {
  const raw = operators ?? text;

  const quoted: string[] = [];
  const stripped = raw.replace(/"([^"]+)"/g, (_match, phrase: string) => {
    quoted.push(phrase.trim().split(/\s+/).join(" <-> "));
    return "";
  });

  const tokens = stripped
    .split(/\s+/)
    .filter((t) => t.length > 0);

  const parts: string[] = [...quoted];

  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i]!;
    const upper = token.toUpperCase();

    if (upper === "AND" || upper === "OR" || upper === "NOT") {
      if (upper === "NOT" && i + 1 < tokens.length) {
        parts.push(`!${tokens[i + 1]!}:*`);
        i++;
      } else if (upper === "OR" && parts.length > 0 && i + 1 < tokens.length) {
        const prev = parts.pop()!;
        parts.push(`(${prev} | ${tokens[i + 1]!}:*)`);
        i++;
      }
      continue;
    }

    parts.push(`${token}:*`);
  }

  return parts.join(" & ") || text.split(/\s+/).map((t) => `${t}:*`).join(" & ");
}

// A block's text is its "plainText" (spec 079: written by every block writer);
// rows that predate it have "plainText" = '' until the conversion fills it and
// are read the way they always were (the content's JSON text).
export async function advancedSearch(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  query: AdvancedSearchInput,
): Promise<ServiceResult<AdvancedSearchResult[]>> {
  const access = await getPageAccess(prisma, userId, workspaceId);
  const tsQuery = buildTsQuery(query.text, query.operators);
  const { filters } = query;

  const conditions = [
    Prisma.sql`p."workspaceId" = ${workspaceId}`,
    Prisma.sql`p."deletedAt" IS NULL`,
    pageSql(access, Prisma.sql`p`),
    Prisma.sql`(to_tsvector('english', coalesce(p."title", '') || ' ' || coalesce(b_agg."blockText", '')) @@ to_tsquery('english', ${tsQuery}))`,
  ];
  if (filters?.ownerId) conditions.push(Prisma.sql`p."ownerId" = ${filters.ownerId}`);
  if (filters?.dateRange) {
    conditions.push(Prisma.sql`p."updatedAt" >= ${new Date(filters.dateRange.from)}`);
    conditions.push(Prisma.sql`p."updatedAt" <= ${new Date(filters.dateRange.to)}`);
  }
  if (filters?.contentType) {
    conditions.push(Prisma.sql`EXISTS (SELECT 1 FROM "PageBlock" pb WHERE pb."pageId" = p.id AND pb."type" = ${filters.contentType})`);
  }
  if (filters?.property) conditions.push(Prisma.sql`p."properties"::jsonb ? ${filters.property}`);

  const sql = Prisma.sql`
    SELECT
      p.id AS "pageId",
      p."title",
      p."icon",
      p."ownerId",
      u."name" AS "ownerName",
      p."updatedAt",
      ts_rank(
        to_tsvector('english', coalesce(p."title", '') || ' ' || coalesce(b_agg."blockText", '')),
        to_tsquery('english', ${tsQuery})
      ) AS rank,
      ts_headline(
        'english',
        coalesce(p."title", '') || ' ' || coalesce(b_agg."blockText", ''),
        to_tsquery('english', ${tsQuery}),
        'StartSel=<<, StopSel=>>, MaxWords=35, MinWords=15'
      ) AS excerpt
    FROM "Page" p
    LEFT JOIN "User" u ON u.id = p."ownerId"
    LEFT JOIN LATERAL (
      SELECT string_agg(
        CASE WHEN pb."plainText" <> '' THEN pb."plainText" ELSE pb."content"::text END,
        ' '
        ORDER BY pb."position", pb."createdAt", pb."id"
      ) AS "blockText"
      FROM "PageBlock" pb
      WHERE pb."pageId" = p.id
    ) b_agg ON true
    WHERE ${Prisma.join(conditions, " AND ")}
    ORDER BY rank DESC
    LIMIT 50
  `;

  const rows = await prisma.$queryRaw<
    Array<{
      pageId: string;
      title: string | null;
      icon: string | null;
      ownerId: string;
      ownerName: string | null;
      updatedAt: Date;
      rank: number;
      excerpt: string;
    }>
  >(sql);

  return {
    data: rows.map((r) => ({
      pageId: r.pageId,
      title: r.title ?? "Untitled",
      icon: r.icon,
      ownerId: r.ownerId,
      ownerName: r.ownerName,
      excerpt: r.excerpt,
      rank: Number(r.rank),
      updatedAt: r.updatedAt.toISOString(),
    })),
  };
}
