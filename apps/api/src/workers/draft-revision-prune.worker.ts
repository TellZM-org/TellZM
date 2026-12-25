import { prisma } from "@axon/db";
import { createWorker } from "../lib/worker-factory.js";
import { pruneOldestPerDraft } from "../services/form-process/draft-revision.service.js";

/**
 * Daily worker that prunes ProcessInstanceDraftRevision rows so each draft
 * keeps only the latest N versions (default 50). Revisions whose `note` is
 * non-null are protected from pruning — that's how users pin a milestone.
 *
 * Schedule: every 24h. The schedule stands in lib/schedules.ts.
 */

const RETAIN_PER_DRAFT = Number.parseInt(process.env["DRAFT_REVISION_RETAIN"] ?? "50", 10);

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

export default worker;
