/**
 * Keeps a draw.io canvas and the stored diagram together while several people
 * draw. Two rules:
 *   - a change made here is remembered until a stored version contains it, so
 *     bringing in someone else's version can never lose it;
 *   - a version is stored only on top of the one this canvas already contains.
 *     Any other is refused by the server, and then fetched and merged first.
 *
 * No React and no DOM: DrawioEditor passes the messages in both directions.
 */
export type SaveState = "saved" | "saving" | "unsaved";

export type DrawioSyncIo = {
  /** To the draw.io frame. */
  send: (message: Record<string, unknown>) => void;
  /** Opens this diagram in the frame, in place of what it shows. */
  load: (xml: string) => void;
  /** Stores the diagram on top of `revision`. */
  save: (diagram: { xml: string; revision: number }) => Promise<{ revision: number }>;
  fetch: () => Promise<{ xml: string; revision: number }>;
  onState: (state: SaveState) => void;
  onStored: () => void;
  /** Someone else has stored a version since `revision`. */
  isStale: (err: unknown) => boolean;
  /** The same save would be refused again. */
  isFinal: (err: unknown) => boolean;
};

/** While people draw, the whole diagram is stored at least this often… */
export const SAVE_AT_LATEST_MS = 3000;
/** …and this long after the last change. */
export const SAVE_QUIET_MS = 1000;
export const SAVE_RETRY_MS = 10_000;
const SAVE_TRIES = 5;
const FRAME_ANSWER_MS = 5000;

type Snapshot = { xml: string; revision: number; edits: number };
type FrameAnswer = "loaded" | "merged" | "exported";

export class DrawioSync {
  /** Changes made here, with their number, that no stored version contains yet. */
  private own: Array<{ edit: number; patch: unknown }> = [];
  private edits = 0;
  private storedEdits = 0;
  /** The diagram as the frame last gave it, and the version it is based on. */
  private latest: Snapshot | null = null;
  private storedXml: string | null = null;
  private isLoaded = false;
  private early: unknown[] = [];
  /** Patches the frame has not answered yet: an export from before that lacks them. */
  private applying = 0;
  private due = false;
  private saving: Snapshot | null = null;
  private again = false;
  private closed = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private waitingSince: number | null = null;
  private lastSaveAt = 0;
  private catching: Promise<void> | null = null;
  /** What was announced while a version was being fetched: that one may be too old. */
  private announced: { revision: number; isReplaced: boolean } | null = null;
  private readonly waiters = new Map<FrameAnswer, Array<(ok: boolean) => void>>();

  constructor(
    private readonly io: DrawioSyncIo,
    private revision: number,
  ) {}

  private get isClean(): boolean {
    return this.edits === this.storedEdits;
  }

  /** React may take the same editor away and bring it back. */
  start(): void {
    this.closed = false;
  }

  // ─── From the frame ────────────────────────────────────────────

  /** The frame starts anew with this stored version. */
  open(xml: string, revision: number): void {
    this.revision = revision; // also when it is an older one: the two belong together
    this.storedXml = xml;
    this.load(xml);
  }

  loaded(): void {
    this.isLoaded = true;
    this.applying = 0;
    const patches = [...this.early, ...this.own.map(({ patch }) => patch)];
    this.early = [];
    for (const patch of patches) this.remote(patch);
    this.answer("loaded", true);
  }

  /** The person changed something. `patch` while several people draw, else the whole diagram. */
  edited(change: { patch?: unknown; xml?: string }): void {
    this.edits += 1;
    if (change.patch !== undefined) this.own.push({ edit: this.edits, patch: change.patch });
    this.io.onState("unsaved");
    if (change.xml !== undefined) {
      this.due = true;
      this.exported(change.xml);
    } else if (!this.schedule()) this.pull(); // so that leaving the page now loses nothing
  }

  exported(xml: string): void {
    if (this.applying > 0) return; // `answered` asks again
    this.latest = { xml, revision: this.revision, edits: this.edits };
    this.answer("exported", true);
    if (!this.due) return;
    this.due = false;
    void this.store();
  }

  answered(): void {
    this.applying = Math.max(0, this.applying - 1);
    if (this.applying === 0 && (this.due || !this.isClean)) this.pull();
  }

  merged(ok: boolean): void {
    this.answer("merged", ok);
  }

  // ─── From the others ───────────────────────────────────────────

  remote(patch: unknown): void {
    if (!this.isLoaded) {
      this.early.push(patch);
      return;
    }
    this.applying += 1;
    this.io.send({ action: "patch", patch });
  }

  /** Someone else stored a version. `isHere`: this canvas already has everything in it. */
  othersStored(revision: number | undefined, isHere: boolean): void {
    if (revision !== undefined && revision <= this.revision) return;
    // A number left out is a version that never arrived here.
    if (!isHere || revision !== this.revision + 1) {
      this.catchUpQuietly(false, revision);
      return;
    }
    this.revision = revision;
    this.storedXml = null;
    if (!this.isClean) this.pull();
  }

  /** Written past the open editors, as a whole: by an assistant, or a version that was restored. */
  replaced(): void {
    this.catchUpQuietly(true);
  }

  // ─── Leaving ───────────────────────────────────────────────────

  /** The tab goes to the background. */
  hide(): void {
    if (!this.isClean) this.saveNow();
  }

  /** The tab closes: no time to ask the frame. */
  leave(): void {
    if (!this.latest || this.latest.edits <= (this.saving?.edits ?? this.storedEdits)) return;
    this.io.save(this.latest).catch(() => {});
  }

  /** The page goes on without this editor. */
  close(): void {
    this.closed = true;
    this.clearTimer();
    if (this.latest && this.latest.edits > this.storedEdits) void this.store();
  }

  /**
   * Store what draw.io has reported, now, and wait until the server has it (or `maxMs` passes).
   * The editor stays open: used while the browser's Back is held.
   */
  async storeNow(maxMs = 1500): Promise<void> {
    if (!this.isClean) this.saveNow();
    await new Promise<void>((resolve) => {
      const deadline = Date.now() + maxMs;
      const tick = () => {
        if ((this.isClean && !this.saving) || Date.now() >= deadline) {
          resolve();
          return;
        }
        setTimeout(tick, 16);
      };
      tick();
    });
  }

  /**
   * Snapshot/commit any open label, wait briefly for draw.io to export, then close.
   * Used when the browser navigates away while the iframe still holds focus.
   */
  async gracefulClose(triggerSnapshot?: () => void, maxMs = 500): Promise<void> {
    triggerSnapshot?.();
    await this.storeNow(maxMs);
    this.close();
  }

  // ───────────────────────────────────────────────────────────────

  private pull(): void {
    if (!this.closed) this.io.send({ action: "export", format: "xml" });
  }

  private load(xml: string): void {
    this.isLoaded = false;
    this.io.load(xml);
  }

  private clearTimer(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }

  private saveNow(): void {
    this.clearTimer();
    this.waitingSince = null;
    this.lastSaveAt = Date.now();
    this.due = true;
    this.pull();
  }

  /** The first change after a pause is stored at once. Returns whether it is. */
  private schedule(): boolean {
    const now = Date.now();
    if (this.waitingSince === null && now - this.lastSaveAt >= SAVE_AT_LATEST_MS) {
      this.saveNow();
      return true;
    }
    this.waitingSince ??= now;
    this.clearTimer();
    const left = this.waitingSince + SAVE_AT_LATEST_MS - now;
    this.timer = setTimeout(() => this.saveNow(), Math.max(0, Math.min(SAVE_QUIET_MS, left)));
    return false;
  }

  private async store(): Promise<void> {
    if (this.saving) {
      this.again = true;
      return;
    }
    try {
      for (let tries = 1; this.latest; tries++) {
        const sent = this.latest;
        if (sent.xml === this.storedXml && sent.revision === this.revision) {
          this.stored(sent, sent.revision); // the change was undone in the meantime
          break;
        }
        this.saving = sent;
        this.io.onState("saving");
        try {
          const { revision } = await this.io.save(sent);
          this.stored(sent, revision);
          this.io.onStored();
          break;
        } catch (err) {
          if (!this.io.isStale(err) || tries >= SAVE_TRIES || this.closed) throw err;
          await this.catchUp(false);
        }
      }
      this.saving = null;
      this.io.onState(this.isClean ? "saved" : "unsaved");
    } catch (err) {
      this.saving = null;
      // eslint-disable-next-line no-console
      console.error("The diagram could not be saved:", err);
      this.io.onState("unsaved");
      if (!this.closed && !this.io.isFinal(err)) this.timer ??= setTimeout(() => this.saveNow(), SAVE_RETRY_MS);
      return;
    }
    const again = this.again;
    this.again = false;
    if (!again || this.isClean) return;
    if (this.closed) await this.store();
    else this.saveNow();
  }

  private stored(sent: Snapshot, revision: number): void {
    this.storedEdits = Math.max(this.storedEdits, sent.edits);
    this.own = this.own.filter(({ edit }) => edit > sent.edits);
    this.storedXml = sent.xml;
    // What the frame gave since then was drawn on top of this version.
    if (this.latest && this.latest.revision === sent.revision) this.latest = { ...this.latest, revision };
    this.revision = Math.max(this.revision, revision);
  }

  /** Brings the stored version onto the canvas and puts the changes made here back on top. */
  private catchUp(isReplaced: boolean): Promise<void> {
    this.catching ??= (async () => {
      const fresh = await this.io.fetch();
      if (this.closed) return;
      if (isReplaced && fresh.revision === this.revision) return; // announced twice, or meanwhile fetched
      // Replaced as a whole and nothing to keep: shown as it is. Merging would
      // leave shapes standing that are not in it.
      const merged = !(isReplaced && this.isClean) && this.isLoaded && (await this.ask("merged", () => this.io.send({ action: "merge", xml: fresh.xml })));
      if (merged) for (const { patch } of this.own) this.remote(patch);
      else await this.ask("loaded", () => this.load(fresh.xml));
      this.revision = Math.max(this.revision, fresh.revision);
      this.storedXml = null;
      if (!this.isClean) await this.ask("exported", () => this.applying === 0 && this.pull());
    })().finally(() => {
      this.catching = null;
      const next = this.announced;
      this.announced = null;
      if (next && !this.closed && (next.isReplaced || next.revision > this.revision)) this.catchUpQuietly(next.isReplaced);
    });
    return this.catching;
  }

  private catchUpQuietly(isReplaced: boolean, revision = 0): void {
    if (this.catching) {
      this.announced = {
        revision: Math.max(this.announced?.revision ?? 0, revision),
        isReplaced: isReplaced || (this.announced?.isReplaced ?? false),
      };
      return;
    }
    // When this fails, the next save is refused and fetches the version itself.
    // eslint-disable-next-line no-console
    this.catchUp(isReplaced).catch((err: unknown) => console.warn("The diagram could not be refreshed:", err));
  }

  private ask(answer: FrameAnswer, send: () => unknown): Promise<boolean> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(false), FRAME_ANSWER_MS);
      const waiter = (ok: boolean) => {
        clearTimeout(timer);
        resolve(ok);
      };
      this.waiters.set(answer, [...(this.waiters.get(answer) ?? []), waiter]);
      send();
    });
  }

  private answer(answer: FrameAnswer, ok: boolean): void {
    const waiting = this.waiters.get(answer) ?? [];
    this.waiters.delete(answer);
    for (const waiter of waiting) waiter(ok);
  }
}
