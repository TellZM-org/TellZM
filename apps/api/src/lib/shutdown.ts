/**
 * The live-page step of the API's shutdown (spec 079 T061), bounded.
 *
 * A drain that hangs would block every deploy: the platform would wait for its
 * kill signal on each release. `drainWithin` gives the drain an upper limit
 * and then lets the shutdown go on whatever the drain is doing; the process
 * exits at the end of the shutdown, which ends anything still waiting.
 */
import { FLUSH_TOTAL_MS } from "../services/page/live/registry.js";

/** The drain's own bound (`FLUSH_TOTAL_MS`) plus room to release fences and log; the shutdown goes on after it. */
export const LIVE_DRAIN_LIMIT_MS = FLUSH_TOTAL_MS + 5_000;

export type DrainOutcome = "drained" | "failed" | "timed_out";

export async function drainWithin(
  drain: () => Promise<void>,
  limitMs: number,
  log: { error: (obj: Record<string, unknown>, msg: string) => void },
): Promise<DrainOutcome> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<"timed_out">((resolve) => {
    timer = setTimeout(() => resolve("timed_out"), limitMs);
  });
  const work = (async (): Promise<DrainOutcome> => {
    try {
      await drain();
      return "drained";
    } catch (err) {
      log.error({ err }, "Live page drain failed — continuing shutdown");
      return "failed";
    }
  })();
  try {
    const outcome = await Promise.race([work, limit]);
    if (outcome === "timed_out") log.error({ limitMs }, "Live page drain did not finish in time — continuing shutdown");
    return outcome;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** How often connections that went idle are closed while the server closes. */
const IDLE_SWEEP_MS = 100;

/**
 * Closes the HTTP server without waiting on connections that only stay open (spec 079 T084, fourth round).
 *
 * `close()` closes the connections that are idle at that moment and waits for the rest. A connection that was
 * answering a request then goes idle afterwards and nothing closes it: a browser or a proxy keeps its connections
 * open for many seconds, so the close waited for them (3.5 s, 5.4 s and 6.7 s in three of sixteen restarts on a local
 * stack with two tabs; after this, at most 0.14 s in thirty-nine), and requests could still arrive on them at a server
 * that is closing. They are closed as they go
 * idle; a request that is being answered is never cut.
 */
export async function closeServerPromptly(app: { close: () => Promise<unknown>; server: { closeIdleConnections?: () => void } }): Promise<void> {
  const sweep = setInterval(() => app.server.closeIdleConnections?.(), IDLE_SWEEP_MS);
  try {
    await app.close();
  } finally {
    clearInterval(sweep);
  }
}
