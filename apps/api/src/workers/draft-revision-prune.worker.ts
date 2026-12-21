import { prisma } from "@axon/db";
import { draftRevisionPruneQueue } from "../lib/queues.js";
import { createWorker } from "../lib/worker-factory.js";
import { pruneOldestPerDraft } from "../services/form-process/draft-revision.service.js";

/**
 * Daily worker that prunes ProcessInstanceDraftRevision rows so each draft
 * keeps only the latest N versions (default 50). Revisions whose `note` is
 * non-null are protected from pruning — that's how users pin a milestone.
 *
 * Schedule: every 24h on the `draft-revision-prune` queue. The queue is
 * created in apps/api/src/lib/queues.ts; importing this worker module on
 * boot from index.ts is enough to start the loop.
 */

const RETAIN_PER_DRAFT = Number.parseInt(process.env["DRAFT_REVISION_RETAIN"] ?? "50", 10);
const REPEAT_EVERY_MS = 24 * 60 * 60 * 1000;

const worker = createWorker(
  "draft-revision-prune",
  async (job) => {
    const result = await pruneOldestPerDraft(prisma, RETAIN_PER_DRAFT);
    if (result.purged > 0) {
      // eslint-disable-next-line no-console
      console.log(
        `[draft-revision-prune] job=${job.id} purged=${result.purged} retain=${RETAIN_PER_DRAFT}`,
      );
    }
    return result;
  },
);

void (async () => {
  try {
    await draftRevisionPruneQueue.add(
      "draft-revision-prune-daily",
      { kind: "prune-sweep" },
      {
        jobId: "draft-revision-prune-daily",
        repeat: { every: REPEAT_EVERY_MS },
        removeOnComplete: 100,
        removeOnFail: 100,
      },
    );
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error("[draft-revision-prune] failed to schedule repeatable job:", e);
  }
})();

export default worker;
