import type { Prisma, PrismaClient } from "@prisma/client";

// Cancels waiting runs (spec 080, T121, R10). A run that waits for a wait step's time is WAITING with no lease and no
// job in hand, so the only writer that can move it is a cancel: the hooks where an item is deleted or a rule or
// workflow is switched off or removed call this with the reason, and the sweep of the schedule tick uses it for runs
// that were missed.
//
// The write is conditional on WAITING, so a resume that claimed the run first (WAITING → RUNNING, run.service
// claimWaitingRun) is not overwritten: that run is left to its job. Only the runs still waiting are counted.
//
// A cancelled waiting run never acted, so it does not move the workflow's run count (finishRun counts only the
// statuses that acted). The module imports no workflow service, so the services that call it do not form a cycle.

/** The client a cancel writes through: the app's client, or a transaction client of it. */
export type WaitingRunDb = Pick<PrismaClient, "workflowRun">;

/**
 * Cancels the WAITING runs that match `where`, each with `reason` as its stored error. Returns how many were
 * cancelled. Each run's duration is worked out from its own start, as finishRun does.
 */
export async function cancelWaitingRuns(
  db: WaitingRunDb,
  where: Prisma.WorkflowRunWhereInput,
  reason: string,
  now: Date = new Date(),
): Promise<number> {
  const waiting = await db.workflowRun.findMany({
    where: { ...where, status: "WAITING" },
    select: { id: true, startedAt: true },
  });
  let cancelled = 0;
  for (const run of waiting) {
    const result = await db.workflowRun.updateMany({
      where: { id: run.id, status: "WAITING" },
      data: {
        status: "CANCELLED",
        completedAt: now,
        durationMs: now.getTime() - run.startedAt.getTime(),
        error: reason,
        resumeAt: null,
        stepPointer: null,
      },
    });
    cancelled += result.count;
  }
  return cancelled;
}
