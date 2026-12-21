import { Queue } from "bullmq";

const redisUrl = process.env["REDIS_URL"] ?? "redis://localhost:6379";

function parseRedisUrl(url: string): { host: string; port: number; username?: string; password?: string } {
  const parsed = new URL(url);
  return { host: parsed.hostname, port: Number(parsed.port) || 6379, username: parsed.username || undefined, password: parsed.password || undefined };
}

const connection = parseRedisUrl(redisUrl);

export const workflowRulesQueue = new Queue("workflow-rules", { connection });
export const emailsQueue = new Queue("emails", { connection });
export const webhooksQueue = new Queue("webhooks", { connection });
export const recurringTasksQueue = new Queue("recurring-tasks", { connection });
export const integrationSyncQueue = new Queue("integration-sync", { connection });
export const integrationScheduleQueue = new Queue("integration-schedule", { connection });
export const webhookProcessorQueue = new Queue("webhook-processor", { connection });
export const mcpRetentionQueue = new Queue("mcp-retention", { connection });
export const googleSheetsSyncQueue = new Queue("google-sheets-sync", { connection });
export const processMetricsQueue = new Queue("process-metrics", { connection });
export const softDeletePurgeQueue = new Queue("soft-delete-purge", { connection });
export const pageScheduleQueue = new Queue("page-schedule", { connection });
export const wikiStalenessQueue = new Queue("wiki-staleness", { connection });
export const pageExportQueue = new Queue("page-export", { connection });
export const processSlaQueue = new Queue("process-sla", { connection });
export const draftRevisionPruneQueue = new Queue("draft-revision-prune", { connection });
// Feature 060 — n8n nodes: outbound-events worker delivers platform events to
// n8n's webhook URL with HMAC signing + retry. One job per (subscription, event).
export const outboundEventsQueue = new Queue("outbound-events", { connection });
/** Edition-specific queues (e.g. cloud billing) register a closer here. */
const editionQueueClosers: Array<() => Promise<void>> = [];

export function registerEditionQueueCloser(fn: () => Promise<void>): void {
  editionQueueClosers.push(fn);
}
// Feature 078 T113 — background-processing liveness (FR-016): the worker
// pings WORKER_HEARTBEAT_URL every five minutes; the hosted monitor alerts
// when two beats are missed.
export const heartbeatQueue = new Queue("heartbeat", { connection });
// Feature 078 T130 — data export (R31): one archive per export job.
export const dataExportQueue = new Queue("data-export", { connection });
// Feature 078 T144 — daily sweep of expired invites (R34).
export const inviteExpiryQueue = new Queue("invite-expiry", { connection });
// Spec 081 — daily sweep of built-in sign-in short-lived rows.
export const authCleanupQueue = new Queue("auth-cleanup", { connection });
// Spec 080 T058 — the workflow schedule tick (every 60 s): scheduled rules, due-soon and
// overdue scans, and the sweep of stale runs.
export const workflowScheduleQueue = new Queue("workflow-schedule", { connection });
export { connection as redisConnection };

/**
 * Close every queue's Redis connection (spec 078 T104, research R18 — the
 * shutdown path calls this before exiting so the process drains cleanly
 * instead of leaking BullMQ connections into SIGKILL). A queue that fails
 * to close is logged and skipped — one bad connection must not hang the
 * shutdown of the rest.
 */
const ALL_QUEUES = [
  workflowRulesQueue,
  emailsQueue,
  webhooksQueue,
  recurringTasksQueue,
  integrationSyncQueue,
  integrationScheduleQueue,
  webhookProcessorQueue,
  mcpRetentionQueue,
  googleSheetsSyncQueue,
  processMetricsQueue,
  softDeletePurgeQueue,
  pageScheduleQueue,
  wikiStalenessQueue,
  pageExportQueue,
  processSlaQueue,
  draftRevisionPruneQueue,
  outboundEventsQueue,
  heartbeatQueue,
  dataExportQueue,
  inviteExpiryQueue,
  authCleanupQueue,
  workflowScheduleQueue,
];

export async function closeAllQueues(): Promise<void> {
  await Promise.all(
    ALL_QUEUES.map(async (queue) => {
      try {
        await queue.close();
      } catch (err) {
        console.error(`[queues] failed to close queue "${queue.name}":`, err);
      }
    }),
  );
  await Promise.all(
    editionQueueClosers.map(async (close) => {
      try {
        await close();
      } catch (err) {
        console.error("[queues] failed to close edition queues:", err);
      }
    }),
  );
}
