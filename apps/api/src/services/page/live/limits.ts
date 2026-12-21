/**
 * Limits of the page room (spec 079, task 9 fix round 1). Every number lives
 * here; the room reads them from `PageRoomLimits` so a test can lower one.
 * All of them are per socket except `maxSocketsPerPage`, which is per page in
 * this process. Time comes from an injected clock, never from the system.
 */

export type PageRoomLimits = {
  /** Pages one socket may have joined (joins in flight count). */
  maxPagesPerSocket: number;
  /** Sockets one page's room may hold in this process. */
  maxSocketsPerPage: number;
  /** `page:join` requests per window per socket. */
  joinsPerWindow: number;
  joinWindowMs: number;
  /** `page:update` token bucket: refilled per second, holds at most the burst. */
  updatesPerSecond: number;
  updateBurst: number;
  /** `page:update` payload bytes per window per socket. */
  updateBytesPerWindow: number;
  updateBytesWindowMs: number;
  /** `page:awareness` token bucket. */
  awarenessPerSecond: number;
  awarenessBurst: number;
  /** An access question that has not answered by then fails closed (a join is refused, a member is evicted). */
  accessTimeoutMs: number;
};

export const PAGE_ROOM_LIMITS: PageRoomLimits = {
  maxPagesPerSocket: 20,
  maxSocketsPerPage: 100,
  joinsPerWindow: 30,
  joinWindowMs: 60_000,
  updatesPerSecond: 60,
  updateBurst: 120,
  updateBytesPerWindow: 8 * 1024 * 1024,
  updateBytesWindowMs: 10_000,
  awarenessPerSecond: 30,
  awarenessBurst: 60,
  accessTimeoutMs: 10_000,
};

/** Refills continuously at `perSecond`, holds at most `burst`; starts full. */
export class TokenBucket {
  private tokens: number;
  private last: number | null = null;

  constructor(
    private readonly perSecond: number,
    private readonly burst: number,
  ) {
    this.tokens = burst;
  }

  private refill(now: number): void {
    if (this.last !== null && now > this.last) {
      this.tokens = Math.min(this.burst, this.tokens + ((now - this.last) / 1000) * this.perSecond);
    }
    this.last = now;
  }

  /** Whether `cost` tokens are there; nothing is taken. */
  has(now: number, cost = 1): boolean {
    this.refill(now);
    return this.tokens >= cost;
  }

  /** Takes `cost` tokens when they are there. */
  take(now: number, cost = 1): boolean {
    if (!this.has(now, cost)) return false;
    this.tokens -= cost;
    return true;
  }
}

/** At most `limit` units in any window of `windowMs`; refused requests are not counted. */
export class SlidingWindow {
  private events: Array<{ at: number; amount: number }> = [];
  private total = 0;

  constructor(
    private readonly limit: number,
    private readonly windowMs: number,
  ) {}

  private expire(now: number): void {
    let drop = 0;
    while (drop < this.events.length && this.events[drop]!.at <= now - this.windowMs) {
      this.total -= this.events[drop]!.amount;
      drop += 1;
    }
    if (drop > 0) this.events.splice(0, drop);
  }

  /** Whether `amount` more would still fit; nothing is recorded. */
  fits(now: number, amount = 1): boolean {
    this.expire(now);
    return this.total + amount <= this.limit;
  }

  /** Records `amount` at `now` (after `fits` said yes). */
  record(now: number, amount = 1): void {
    this.events.push({ at: now, amount });
    this.total += amount;
  }

  /** `fits` then `record`. */
  take(now: number, amount = 1): boolean {
    if (!this.fits(now, amount)) return false;
    this.record(now, amount);
    return true;
  }
}
