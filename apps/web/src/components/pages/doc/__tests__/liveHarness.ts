/**
 * A socket that answers as contracts/page-room.md says the server does, and
 * documents to answer with: for the live provider's tests (spec 079, Phase 7).
 */
import * as Y from "yjs";
import { Awareness, encodeAwarenessUpdate } from "y-protocols/awareness";
import { docToYDoc } from "@axon/page-doc";
import type { PageDocJSON } from "@axon/page-doc";
import type { PageRoomSocket } from "../PageLiveProvider";

export type Emitted = { event: string; payload: Record<string, unknown>; ack: ((answer: unknown) => void) | null };

export class FakeSocket implements PageRoomSocket {
  connected = true;
  private handlers = new Map<string, Set<(...args: unknown[]) => void>>();
  emitted: Emitted[] = [];

  on(event: string, listener: (...args: unknown[]) => void): this {
    const set = this.handlers.get(event) ?? new Set();
    set.add(listener);
    this.handlers.set(event, set);
    return this;
  }

  off(event: string, listener: (...args: unknown[]) => void): this {
    this.handlers.get(event)?.delete(listener);
    return this;
  }

  emit(event: string, ...args: unknown[]): this {
    const payload = args[0];
    const last = args[args.length - 1];
    this.emitted.push({
      event,
      payload: typeof payload === "object" && payload !== null ? (payload as Record<string, unknown>) : {},
      ack: typeof last === "function" ? (answer: unknown) => (last as (answer: unknown) => void)(answer) : null,
    });
    return this;
  }

  /** The server sends an event to this socket. */
  serve(event: string, payload: unknown): void {
    for (const listener of Array.from(this.handlers.get(event) ?? [])) (listener as (payload: unknown) => void)(payload);
  }

  drop(): void {
    this.connected = false;
    this.serve("disconnect", "transport close");
  }

  reconnect(): void {
    this.connected = true;
    this.serve("connect", undefined);
  }

  of(event: string): Emitted[] {
    return this.emitted.filter((e) => e.event === event);
  }

  last(event: string): Emitted {
    const all = this.of(event);
    const found = all[all.length - 1];
    if (found === undefined) throw new Error(`nothing emitted as ${event}`);
    return found;
  }

  listeners(): number {
    let n = 0;
    for (const set of this.handlers.values()) n += set.size;
    return n;
  }
}

/** The server's document: a paragraph "hello" in the fragment. */
export function serverDoc(text = "hello"): Y.Doc {
  const doc = new Y.Doc();
  const fragment = doc.getXmlFragment("default");
  const p = new Y.XmlElement("paragraph");
  p.setAttribute("blockId", "b1");
  p.insert(0, [new Y.XmlText(text)]);
  fragment.insert(0, [p]);
  return doc;
}

export function textOf(doc: Y.Doc): string {
  return doc.getXmlFragment("default").toString();
}

/** The server's numbers of its in-memory document (fix round 1, C1): `inc`, updates applied and saved. */
export const INC = "i1";
const counters = new WeakMap<FakeSocket, { applied: number; saved: number }>();
function countersOf(socket: FakeSocket): { applied: number; saved: number } {
  let c = counters.get(socket);
  if (!c) {
    c = { applied: 0, saved: 0 };
    counters.set(socket, c);
  }
  return c;
}

/** The join answer as the server gives it; by default everything applied is saved. */
export function joinAck(server: Y.Doc, opts: { epoch?: string; canEdit?: boolean; inc?: string; applied?: number; saved?: number } = {}) {
  return {
    ok: true,
    canEdit: opts.canEdit ?? true,
    epoch: opts.epoch ?? "e1",
    version: 1,
    state: Y.encodeStateAsUpdate(server),
    inc: opts.inc ?? INC,
    applied: opts.applied ?? 0,
    saved: opts.saved ?? opts.applied ?? 0,
  };
}

export function joinOk(socket: FakeSocket, server: Y.Doc, opts: { epoch?: string; canEdit?: boolean } = {}): void {
  const c = countersOf(socket);
  socket.last("page:join").ack?.(joinAck(server, { ...opts, applied: c.applied, saved: c.saved }));
}

/** The answer to one update: applied as number `n` (the next) of `INC`; with `save` (default) a save holds it at once. */
export function ackUpdate(socket: FakeSocket, sent: Emitted, opts: { save?: boolean } = {}): number {
  const c = countersOf(socket);
  c.applied += 1;
  const n = c.applied;
  sent.ack?.({ ok: true, inc: INC, n });
  if (opts.save !== false) saveUpTo(socket, n);
  return n;
}

/** The server's committed state save: `page:saved` up to `n` (default: everything applied). */
export function saveUpTo(socket: FakeSocket, n?: number, pageId = "page-1"): void {
  const c = countersOf(socket);
  c.saved = n ?? c.applied;
  socket.serve("page:saved", { pageId, inc: INC, upTo: c.saved });
}


// ─── Editor-level helpers ──────────────────────────────────────────────────────


/** The server's live document of a page, built the way the server builds it from the rows' document. */
export function serverFromDoc(doc: PageDocJSON): Y.Doc {
  return docToYDoc(doc);
}

/**
 * Another person's edit: a second client of the server's document makes it with
 * plain Yjs operations, and the update reaches this socket as `page:update`.
 */
export function remoteEdit(socket: FakeSocket, server: Y.Doc, edit: (fragment: Y.XmlFragment) => void, pageId = "page-1"): void {
  const other = new Y.Doc();
  Y.applyUpdate(other, Y.encodeStateAsUpdate(server));
  const before = Y.encodeStateVector(other);
  other.transact(() => edit(other.getXmlFragment("default")));
  const update = Y.encodeStateAsUpdate(other, before);
  Y.applyUpdate(server, update);
  socket.serve("page:update", { pageId, update });
}

/** A paragraph as the shared document holds it. */
export function yParagraph(blockId: string, text: string): Y.XmlElement {
  const element = new Y.XmlElement("paragraph");
  element.setAttribute("blockId", blockId);
  element.setAttribute("dir", "auto");
  element.insert(0, [new Y.XmlText(text)]);
  return element;
}

/**
 * The server's side of every update this client sent so far: applied to the
 * server's document and acknowledged, one at a time as they come (one is in
 * flight at a time). Returns how many were acknowledged.
 */
export function ackAll(socket: FakeSocket, server: Y.Doc): number {
  let acked = 0;
  for (;;) {
    const open = socket.of("page:update").filter((sent) => !ackedUpdates.has(sent));
    if (open.length === 0) return acked;
    for (const sent of open) {
      ackedUpdates.add(sent);
      const update = sent.payload["update"];
      if (update instanceof Uint8Array) Y.applyUpdate(server, update);
      ackUpdate(socket, sent);
      acked += 1;
    }
  }
}

const ackedUpdates = new WeakSet<Emitted>();

/** Applies what this client sent (every `page:update` so far, or from `from`) to the server's document. */
export function applySent(socket: FakeSocket, server: Y.Doc, from = 0): void {
  for (const sent of socket.of("page:update").slice(from)) {
    const update = sent.payload["update"];
    if (update instanceof Uint8Array) Y.applyUpdate(server, update);
  }
}

/** Another tab's awareness reaching this socket. */
export function peerArrives(socket: FakeSocket, user: { id: string; name: string; color: string }, at: string | null = null, pageId = "page-1"): void {
  const doc = new Y.Doc();
  const awareness = new Awareness(doc);
  awareness.setLocalState({ user, at });
  socket.serve("page:awareness", { pageId, update: encodeAwarenessUpdate(awareness, [doc.clientID]) });
  awareness.destroy();
}
