/**
 * Whether a page's saved live state holds changes no projection stored (spec 079, fix round 3 of phases 10-11,
 * R2). `PageCollabState` records only the version the rows were projected at; once another writer moves the rows,
 * a saved state is not usable and the next build starts from the rows. When that state held unprojected changes,
 * the build keeps it as a page version first; this mark is how it knows, without a schema change.
 *
 * A Redis key `page-live-unprojected:<pageId>`, set BEFORE a state with unprojected changes is written and deleted
 * AFTER a state without them is written: it can say "unprojected" when the state is clean (a version that was not
 * needed), never the other way round while Redis keeps its data. Every Redis call is bounded (2 s); an error is
 * thrown to the caller (a state write then fails and is tried again; a build reads an error as "unprojected").
 */
import type { Redis } from "ioredis";

const MARK_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const CALL_TIMEOUT_MS = 2_000;

export function unprojectedKey(pageId: string): string {
  return `page-live-unprojected:${pageId}`;
}

function bounded<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error("redis did not answer")), CALL_TIMEOUT_MS);
    timer.unref?.();
  });
  return Promise.race([work, timeout]).finally(() => clearTimeout(timer));
}

export async function markUnprojected(redis: Redis, pageId: string): Promise<void> {
  await bounded(redis.set(unprojectedKey(pageId), "1", "PX", MARK_TTL_MS));
}

export async function clearUnprojected(redis: Redis, pageId: string): Promise<void> {
  await bounded(redis.del(unprojectedKey(pageId)));
}

/** True when marked, and when Redis cannot tell (a version that was not needed is the safe side). */
export async function isMarkedUnprojected(redis: Redis, pageId: string): Promise<boolean> {
  try {
    return (await bounded(redis.exists(unprojectedKey(pageId)))) === 1;
  } catch {
    return true;
  }
}
