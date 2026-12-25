import { prisma } from "@axon/db";
import type { PrismaClient } from "@prisma/client";
import { createWorker } from "../lib/worker-factory.js";
import { createNotification } from "../services/notification.service.js";
import { whoCanReadPage } from "../services/page/page-permission.service.js";

/** Tells the experts of wiki pages which of them are due for a review. */
export async function remindExperts(client: PrismaClient): Promise<void> {
  const wikis = await client.wiki.findMany({
    where: { reviewCadenceDays: { not: null } },
    include: {
      pages: {
        include: {
          page: { select: { title: true } },
          expertOwner: { select: { id: true, name: true, email: true } },
        },
      },
    },
  });

  for (const wiki of wikis) {
    const cadence = wiki.reviewCadenceDays!;
    const now = new Date();
    const overduePages = wiki.pages.filter((wp) => {
      if (!wp.verified) return true;
      const lastReview = wp.lastReviewedAt ?? wp.verifiedAt ?? wp.createdAt;
      const daysElapsed = (now.getTime() - lastReview.getTime()) / (1000 * 60 * 60 * 24);
      return daysElapsed > (wp.reviewCadenceOverride ?? cadence);
    });

    if (overduePages.length === 0) continue;

    // Each expert hears of the pages they can read (spec 086).
    const pagesOf = new Map<string, typeof overduePages>();
    for (const wp of overduePages) {
      const { expertOwnerId } = wp;
      if (expertOwnerId === null || !(await whoCanReadPage(client, wp.pageId, [expertOwnerId])).has(expertOwnerId)) continue;
      pagesOf.set(expertOwnerId, [...(pagesOf.get(expertOwnerId) ?? []), wp]);
    }

    for (const [ownerId, ownerPages] of pagesOf) {
      const titles = ownerPages.map((wp) => wp.page.title || "Untitled").join(", ");
      await createNotification(client, {
        userIds: [ownerId],
        type: "wiki_staleness",
        title: `${ownerPages.length} page(s) in "${wiki.name}" need review`,
        body: `Overdue: ${titles}`,
        data: { wikiId: wiki.id, pageIds: ownerPages.map((wp) => wp.pageId) },
        about: { workspaceId: wiki.workspaceId },
      });
    }
  }
}

const worker = createWorker("wiki-staleness", () => remindExperts(prisma));

// The schedule stands in lib/schedules.ts.

export default worker;
