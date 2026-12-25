import { reportSnapshotsQueue } from "../../../lib/queues.js";
import { reportError } from "../../../lib/instrument.js";

export type SnapshotJobData = { kind: "tick" } | { kind: "report"; reportId: string };

export const SNAPSHOT_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: "exponential", delay: 30_000 },
  removeOnComplete: true,
  removeOnFail: 500,
} as const;

/**
 * A report has at most one waiting job an hour: a failed job keeps its id, so a report that cannot be calculated is
 * tried again every hour of its day and not at every tick.
 */
export function snapshotJobId(reportId: string, now: Date): string {
  return `snapshot_${reportId}_${now.toISOString().slice(0, 13)}`;
}

/** Saves a report as soon as a worker is free. A queue that cannot be reached is no failure: the tick finds the report. */
export async function enqueueReport(reportId: string): Promise<void> {
  try {
    await reportSnapshotsQueue.add("report", { kind: "report", reportId }, SNAPSHOT_JOB_OPTIONS);
  } catch (err) {
    reportError(err, { tags: { area: "report-snapshots" }, extra: { reportId } });
  }
}
