import { Queue } from "bullmq";
import { prisma } from "@axon/db";
import { createWorker, registerForShutdown } from "../lib/worker-factory.js";
import { redisConnection } from "../lib/queues.js";

const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;

const worker = createWorker(
  "wiki-staleness",
  async () => {
    const wikis = await prisma.wiki.findMany({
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

      const ownerIds = new Set(
        overduePages.map((wp) => wp.expertOwnerId).filter(Boolean) as string[],
      );

      for (const ownerId of ownerIds) {
        const ownerPages = overduePages.filter((wp) => wp.expertOwnerId === ownerId);
        const titles = ownerPages.map((wp) => wp.page.title || "Untitled").join(", ");
        await prisma.notification.create({
          data: {
            userId: ownerId,
            type: "wiki_staleness",
            title: `${ownerPages.length} page(s) in "${wiki.name}" need review`,
            body: `Overdue: ${titles}`,
            data: { wikiId: wiki.id, pageIds: ownerPages.map((wp) => wp.pageId) },
          },
        });
      }
    }
  },
);

const queue = new Queue("wiki-staleness", { connection: redisConnection });
queue.add("check-staleness", {}, { repeat: { every: CHECK_INTERVAL_MS } });

// The wiki-staleness queue is created here (not in lib/queues.ts), so its
// close is registered locally (T101 — the factory covers lib/queues queues).
registerForShutdown(() => queue.close());

export default worker;
