/**
 * The Redis fence that makes one process the owner of a page's live document
 * (spec 079, sections 7.1 and 7.6).
 *
 * Key `page-live:<pageId>`, value the owning process id, TTL 15 s, renewed
 * every 5 s while the document is held. Every operation is one Lua script, so
 * "set if absent", "renew if mine" and "delete if mine" are each atomic in
 * Redis: no GET-then-DEL window in which another process's fence is deleted.
 *
 * A Redis error or a call that does not answer within the timeout is the
 * answer "error"; the caller treats it as not owning the page.
 */
import type { Redis } from "ioredis";

export const FENCE_TTL_MS = 15_000;
export const FENCE_RENEW_EVERY_MS = 5_000;
/** How long one fence call may take before it counts as an error. */
export const FENCE_TIMEOUT_MS = 2_000;

export type FenceScheduler = (run: () => void, afterMs: number) => () => void;
export type FenceOptions = { schedule: FenceScheduler; timeoutMs?: number };

export function fenceKey(pageId: string): string {
  return `page-live:${pageId}`;
}

// SET NX PX; when the key is already ours (a process acquiring a page it held
// before its fence expired), the TTL is refreshed instead.
const ACQUIRE = `
if redis.call('SET', KEYS[1], ARGV[1], 'NX', 'PX', ARGV[2]) then return 1 end
if redis.call('GET', KEYS[1]) == ARGV[1] then
  redis.call('PEXPIRE', KEYS[1], ARGV[2])
  return 1
end
return 0`;

const RENEW = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  redis.call('PEXPIRE', KEYS[1], ARGV[2])
  return 1
end
return 0`;

const RELEASE = `
if redis.call('GET', KEYS[1]) == ARGV[1] then
  redis.call('DEL', KEYS[1])
  return 1
end
return 0`;

const TIMEOUT = Symbol("timeout");

/** The script's answer, or "error" when Redis failed or did not answer in time. */
async function run(redis: Redis, script: string, pageId: string, args: string[], opts: FenceOptions): Promise<number | "error"> {
  let cancel: () => void = () => undefined;
  const timeout = new Promise<typeof TIMEOUT>((resolve) => {
    cancel = opts.schedule(() => resolve(TIMEOUT), opts.timeoutMs ?? FENCE_TIMEOUT_MS);
  });
  try {
    const call = redis.eval(script, 1, fenceKey(pageId), ...args);
    call.catch(() => undefined); // a late failure after the timeout is not unhandled
    const answer = await Promise.race([call, timeout]);
    if (answer === TIMEOUT) return "error";
    return typeof answer === "number" ? answer : "error";
  } catch {
    return "error";
  } finally {
    cancel();
  }
}

export async function acquireFence(
  redis: Redis,
  pageId: string,
  processId: string,
  opts: FenceOptions,
): Promise<"owned" | "held" | "error"> {
  const answer = await run(redis, ACQUIRE, pageId, [processId, String(FENCE_TTL_MS)], opts);
  if (answer === "error") return "error";
  return answer === 1 ? "owned" : "held";
}

export async function renewFence(
  redis: Redis,
  pageId: string,
  processId: string,
  opts: FenceOptions,
): Promise<"owned" | "lost" | "error"> {
  const answer = await run(redis, RENEW, pageId, [processId, String(FENCE_TTL_MS)], opts);
  if (answer === "error") return "error";
  return answer === 1 ? "owned" : "lost";
}

/** Deletes the fence only if this process still holds it. */
export async function releaseFence(
  redis: Redis,
  pageId: string,
  processId: string,
  opts: FenceOptions,
): Promise<"released" | "not_owner" | "error"> {
  const answer = await run(redis, RELEASE, pageId, [processId], opts);
  if (answer === "error") return "error";
  return answer === 1 ? "released" : "not_owner";
}

/** The process id holding a page's fence, or null. Throws on a Redis error. */
export async function fenceHolder(redis: Redis, pageId: string): Promise<string | null> {
  return redis.get(fenceKey(pageId));
}
