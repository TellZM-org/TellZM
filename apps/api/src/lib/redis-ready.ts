import type { Redis } from "ioredis";

/** Spec 078 T231. The longest a boot waits for the first Redis connection. */
export const REDIS_BOOT_WAIT_MS = 2000;

/**
 * Spec 078 T231. With the offline queue off, a command sent before the first
 * connection is up fails at once, so a healthy boot would serve its first
 * requests uncounted and uncached. Wait for that connection, but never longer
 * than the cap: the API still boots while Redis is down.
 */
export function waitForRedisReady(redis: Redis): Promise<void> {
  if (redis.status === "ready") return Promise.resolve();
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      redis.off("ready", done);
      resolve();
    };
    const timer = setTimeout(done, REDIS_BOOT_WAIT_MS);
    redis.once("ready", done);
  });
}
