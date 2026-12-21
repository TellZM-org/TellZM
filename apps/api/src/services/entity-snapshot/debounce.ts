/**
 * In-process debounce table for snapshot writes.
 *
 * The version-history feature must avoid one snapshot per keystroke. We
 * batch writes per (entityKind:entityId) with two timers:
 *
 *   - `quietMs`   — fires after N ms of inactivity for that key.
 *   - `ceilingMs` — fires regardless of activity, capping how long a
 *                   stream of edits can run before we persist a snapshot.
 *
 * Whichever timer fires first wins. The pending entry is removed on fire
 * and re-created on the next `touch()`.
 *
 * Author changes are flush points: if the author of the pending entry
 * changes, the previous author's snapshot is flushed immediately and a
 * new debounce starts keyed to the new author. This keeps "who saved
 * this version" attribution faithful even when two people edit in quick
 * succession.
 *
 * No persistence — the table lives in the Fastify process. A restart
 * loses pending entries; the next edit re-starts the debounce. That's
 * acceptable per the design spec because Axon runs as a single API
 * process per service.
 */
import type { SnapshotSource } from "@axon/shared-types";
import { fireAndForget } from "../../lib/fire-and-forget.js";

export type DebounceTouch = {
  key: string;
  authorId: string | null;
  source: SnapshotSource;
};

export type DebounceConfig = {
  quietMs: number;
  ceilingMs: number;
  flush: (entry: DebounceTouch) => Promise<void>;
};

type DebounceEntry = DebounceTouch & {
  ceilingAt: number;
  timer: NodeJS.Timeout;
};

export class DebounceTable {
  private entries = new Map<string, DebounceEntry>();

  constructor(private cfg: DebounceConfig) {}

  /**
   * Record a touch on (key). The flush callback runs after `quietMs` of
   * inactivity OR `ceilingMs` since the first touch — whichever comes
   * first.
   *
   * If the author changes while a debounce is pending, the previous
   * author's pending snapshot is flushed immediately and a new debounce
   * is started keyed to the new author.
   */
  touch(input: DebounceTouch): void {
    const existing = this.entries.get(input.key);
    if (existing) {
      // Author change → flush previous, then re-key with new author.
      if (existing.authorId !== input.authorId) {
        clearTimeout(existing.timer);
        this.entries.delete(input.key);
        fireAndForget(this.cfg.flush({
          key: existing.key,
          authorId: existing.authorId,
          source: existing.source,
        }), "entity-snapshot:debounced-flush");
        this.scheduleNew(input);
        return;
      }
      // Same author → reset quiet timer; ceiling unchanged.
      clearTimeout(existing.timer);
      const remaining = existing.ceilingAt - Date.now();
      const fireIn = Math.min(this.cfg.quietMs, Math.max(remaining, 0));
      existing.timer = setTimeout(() => this.fire(input.key), fireIn);
      this.entries.set(input.key, existing);
      return;
    }
    this.scheduleNew(input);
  }

  /**
   * Clear pending entry without flushing. Used when a forced snapshot
   * supersedes the pending debounced one.
   */
  clear(key: string): void {
    const entry = this.entries.get(key);
    if (entry) {
      clearTimeout(entry.timer);
      this.entries.delete(key);
    }
  }

  private scheduleNew(input: DebounceTouch): void {
    const now = Date.now();
    const ceilingAt = now + this.cfg.ceilingMs;
    const fireIn = Math.min(this.cfg.quietMs, this.cfg.ceilingMs);
    const timer = setTimeout(() => this.fire(input.key), fireIn);
    this.entries.set(input.key, { ...input, ceilingAt, timer });
  }

  private fire(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.entries.delete(key);
    fireAndForget(this.cfg.flush({
      key: entry.key,
      authorId: entry.authorId,
      source: entry.source,
    }), "entity-snapshot:debounced-flush");
  }
}
