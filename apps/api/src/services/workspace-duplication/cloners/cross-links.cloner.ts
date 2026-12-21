import type { Prisma } from "@prisma/client";
import type { ClonerModule } from "../types.js";
import { cloners } from "../run.js";

// Stage 3 cross-entity link rewriter. Walks CrossEntityLink rows from the
// source workspace; for each row, rewrites both endpoints via the registry
// if available, or drops the link otherwise.
const mod: ClonerModule = {
  name: "cross_links",
  // No create — only Stage 3 work
  async create() {
    /* nothing in stage 2 */
  },
  async rewrite(tx, req, registry, newWorkspaceId, report) {
    const t = tx as Prisma.TransactionClient & {
      crossEntityLink?: {
        findMany: (args: unknown) => Promise<Array<{
          id: string;
          sourceWorkspaceId: string;
          targetWorkspaceId: string;
          sourceEntityId: string;
          targetEntityId: string;
          linkType: string;
        }>>;
        create: (args: unknown) => Promise<{ id: string }>;
      };
    };
    if (!t.crossEntityLink?.findMany) return;

    const links = await t.crossEntityLink.findMany({
      where: {
        OR: [
          { sourceWorkspaceId: req.sourceWorkspaceId },
          { targetWorkspaceId: req.sourceWorkspaceId },
        ],
      },
    });
    for (const link of links) {
      const newSourceEntityId = registry.get(link.sourceEntityId);
      const newTargetEntityId = registry.get(link.targetEntityId);
      // Only intra-source-workspace links (both ends moved) are rewritten.
      // Cross-workspace links involving the source workspace are dropped
      // because the new workspace has no peer relationship with whatever
      // the other end is.
      if (
        link.sourceWorkspaceId === req.sourceWorkspaceId &&
        link.targetWorkspaceId === req.sourceWorkspaceId &&
        newSourceEntityId &&
        newTargetEntityId
      ) {
        await t.crossEntityLink.create({
          data: {
            sourceWorkspaceId: newWorkspaceId,
            targetWorkspaceId: newWorkspaceId,
            sourceEntityId: newSourceEntityId,
            targetEntityId: newTargetEntityId,
            linkType: link.linkType,
          },
        });
      } else {
        report.droppedLinks.push({
          linkType: link.linkType,
          sourceId: link.sourceEntityId,
          reason: "one_or_both_endpoints_not_in_duplicate",
        });
      }
    }
  },
};
cloners.push(mod);
export default mod;
