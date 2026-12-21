/**
 * Background-processing liveness worker (spec 078 T113, FR-016, research R20).
 *
 * A repeatable job fires every five minutes and sends a GET to
 * WORKER_HEARTBEAT_URL when that variable is set (unset = disabled). The
 * hosted external monitor treats each ping as a heartbeat and alerts when
 * two beats are missed — so a crashed or hung worker loop raises an alert
 * through a channel independent of production.
 *
 * The ping goes through `safeRequest` (lib/safe-fetch.ts): the URL is
 * operator-configured, and safeRequest judges the resolved ADDRESS (SSRF
 * guard), honours OUTBOUND_ALLOWED_HOSTS (an operator may legitimately point
 * the heartbeat at a self-hosted monitor on the private network), returns
 * any HTTP status for interpretation, and enforces one 10-second deadline.
 *
 * A failed ping THROWS so BullMQ marks the job failed — the factory's
 * failure report (T101) makes the miss visible in logs and the error
 * reporter, on top of the monitor's missed-beat alert.
 */
import { heartbeatQueue } from "../lib/queues.js";
import { createWorker } from "../lib/worker-factory.js";
import { safeRequest } from "../lib/safe-fetch.js";

export const HEARTBEAT_INTERVAL_MS = 5 * 60 * 1000;
const HEARTBEAT_TIMEOUT_MS = 10_000;
const HEARTBEAT_MAX_BYTES = 16 * 1024;

export type HeartbeatJobResult =
  | { skipped: true; reason: "WORKER_HEARTBEAT_URL not set" }
  | { skipped: false; ok: true; status?: number }
  | { skipped: false; ok: false; reason: string };

/**
 * One heartbeat ping. Exported for tests (they mock safe-fetch — the suite
 * never touches the network).
 */
export async function sendHeartbeat(rawUrl: string): Promise<HeartbeatJobResult> {
  const result = await safeRequest(rawUrl, {
    method: "GET",
    maxBytes: HEARTBEAT_MAX_BYTES,
    timeoutMs: HEARTBEAT_TIMEOUT_MS,
  });
  if (!result.ok) {
    return { skipped: false, ok: false, reason: `${result.reason}: ${result.message}` };
  }
  if (result.status >= 300) {
    return { skipped: false, ok: false, reason: `heartbeat endpoint returned ${result.status}` };
  }
  return { skipped: false, ok: true, status: result.status };
}

/**
 * The job body: env-gated dispatch of one ping. Exported for tests.
 */
export async function runHeartbeatJob(): Promise<HeartbeatJobResult> {
  const url = process.env["WORKER_HEARTBEAT_URL"];
  if (!url) {
    return { skipped: true, reason: "WORKER_HEARTBEAT_URL not set" };
  }
  return sendHeartbeat(url);
}

/**
 * The processor BullMQ runs. Exported for tests: a failed ping rejects so
 * BullMQ marks the job failed (the factory's failure report surfaces it).
 */
export async function processHeartbeatJob(): Promise<HeartbeatJobResult> {
  const result = await runHeartbeatJob();
  if (result.skipped) return result;
  if (!result.ok) {
    throw new Error(`Background heartbeat failed: ${result.reason}`);
  }
  return result;
}

const worker = createWorker(
  "heartbeat",
  async () => {
    return processHeartbeatJob();
  },
);

// Schedule the repeatable beat. BullMQ dedupes via jobId, so restarting the
// process re-registers the same schedule instead of duplicating it.
void (async () => {
  try {
    await heartbeatQueue.add(
      "heartbeat-tick",
      { kind: "ping" },
      {
        jobId: "heartbeat-tick",
        repeat: { every: HEARTBEAT_INTERVAL_MS },
        removeOnComplete: 100,
        removeOnFail: 100,
      },
    );
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error("[heartbeat] failed to schedule repeatable job:", e);
  }
})();

export default worker;
