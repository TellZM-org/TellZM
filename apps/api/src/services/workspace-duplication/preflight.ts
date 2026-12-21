import type { PrismaClient } from "@prisma/client";
import type { DetailedError } from "../../lib/service-result.js";
import {
  assertCanCreate,
  countTables,
  type BillingResource,
} from "../../edition/entitlements.js";
import type { DuplicateRequest } from "./types.js";

type ResourceAdds = Partial<Record<BillingResource, number>>;

/**
 * Counts billable resources the selected duplication entity options will create
 * in the destination workspace (mirrors cloner behaviour; forms only when their
 * backing table is copied).
 */
export async function computeDuplicationResourceAdds(
  prisma: PrismaClient,
  req: DuplicateRequest,
): Promise<ResourceAdds> {
  const adds: ResourceAdds = { workspace: 1 };
  const srcId = req.sourceWorkspaceId;

  if (req.entities.projects !== "skip") {
    adds.project = await prisma.project.count({
      where: { workspaceId: srcId, deletedAt: null },
    });
  }

  if (req.entities.pages !== "skip") {
    adds.page = await prisma.page.count({
      where: { workspaceId: srcId, deletedAt: null },
    });
  }

  if (req.entities.tables !== "skip") {
    adds.table = await countTables(prisma, [srcId]);
  }

  if (req.entities.forms !== "skip" && req.entities.tables !== "skip") {
    const userTables = await prisma.baseTable.findMany({
      where: {
        workspaceId: srcId,
        deletedAt: null,
        isSystemGtd: false,
        space: null,
        forms: { none: {} },
        NOT: [{ name: { startsWith: "__system_" } }],
      },
      select: { id: true },
    });
    const tableIds = userTables.map((t) => t.id);
    adds.form =
      tableIds.length === 0
        ? 0
        : await prisma.form.count({
            where: {
              workspaceId: srcId,
              deletedAt: null,
              tableId: { in: tableIds },
            },
          });
  }

  if (req.entities.workflows !== "skip") {
    adds.workflow = await prisma.workflow.count({
      where: { workspaceId: srcId },
    });
  }

  return adds;
}

const PREFLIGHT_RESOURCES: BillingResource[] = [
  "workspace",
  "project",
  "page",
  "table",
  "form",
  "workflow",
];

export async function assertDuplicationPreflight(
  prisma: PrismaClient,
  req: DuplicateRequest,
  actorUserId: string,
): Promise<{ ok: true } | { ok: false; error: DetailedError }> {
  const adds = await computeDuplicationResourceAdds(prisma, req);
  const companyId = req.targetCompanyId;

  for (const resource of PREFLIGHT_RESOURCES) {
    const adding = adds[resource];
    if (adding === undefined || adding <= 0) continue;

    const gate = await assertCanCreate(
      prisma,
      { companyId },
      resource,
      { adding, actorUserId },
    );
    if (!gate.ok) return gate;
  }

  return { ok: true };
}
