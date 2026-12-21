/**
 * Awareness in the page room (spec 079 T104, items 1 and 2).
 *
 * A browser's awareness update says who it is (`user: { id, name, color }`) and
 * where its cursor is (`at`). The room does not take the person's word for who
 * they are: every state it relays carries the `id` and the `name` of the
 * authenticated socket, whatever the browser wrote (`stampAwareness`). Bytes it
 * cannot read are not relayed: a receiver reading them would apply what it
 * could read before the error.
 *
 * The room remembers, per page, which socket last spoke for each awareness
 * client and at which clock. When the socket leaves the page (it disconnects,
 * leaves, or loses access), the room tells the others at once that those
 * clients are gone (`removalUpdate`): a `null` state at the clock they last
 * received, which the awareness protocol applies as a removal, instead of the
 * cursor and the avatar staying up to the protocol's 30 s timeout. A client
 * that comes back speaks at a higher clock and is shown again.
 */
import * as Y from "yjs";
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from "y-protocols/awareness";

/** The person the room vouches for. */
export type AwarenessUser = { id: string; name: string };

/** One client named in an update, as the room relays it. */
export type AwarenessEntry = { clientId: number; clock: number; removed: boolean };

export type StampedAwareness = {
  /** The update as relayed: every state with the socket's `user.id` and `user.name`. */
  update: Uint8Array;
  entries: AwarenessEntry[];
  /** The block id of the cursor when a state names one; null when the states name none. */
  at: string | null;
};

/** The longest `at` and the longest colour taken from a browser. */
const MAX_AT_LENGTH = 128;
const MAX_COLOR_LENGTH = 32;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A throwaway awareness, destroyed after `use` (it holds an interval timer). */
function withAwareness<T>(use: (awareness: Awareness, own: number) => T): T {
  const doc = new Y.Doc();
  const awareness = new Awareness(doc);
  try {
    return use(awareness, doc.clientID);
  } finally {
    awareness.destroy();
    doc.destroy();
  }
}

/**
 * The update with every state's `user.id` and `user.name` set to `user` (its
 * colour, when it is a short string, kept); null when the bytes cannot be read
 * or name no client. A state with no clock above 0 is not one any receiver
 * applies, and is left out.
 */
export function stampAwareness(update: Uint8Array, user: AwarenessUser): StampedAwareness | null {
  return withAwareness((awareness, own) => {
    try {
      applyAwarenessUpdate(awareness, update, null);
    } catch {
      return null;
    }
    const ids = [...awareness.meta.keys()].filter((id) => id !== own);
    if (ids.length === 0) return null;
    let at: string | null = null;
    for (const id of ids) {
      const state: unknown = awareness.states.get(id);
      if (!isRecord(state)) continue;
      const claimed = state["user"];
      const color = isRecord(claimed) && typeof claimed["color"] === "string" && claimed["color"].length <= MAX_COLOR_LENGTH ? claimed["color"] : undefined;
      awareness.states.set(id, { ...state, user: { id: user.id, name: user.name, ...(color === undefined ? {} : { color }) } });
      const cursor = state["at"];
      if (typeof cursor === "string" && cursor.length > 0 && cursor.length <= MAX_AT_LENGTH) at = cursor;
    }
    const entries = ids.map((clientId) => ({
      clientId,
      clock: awareness.meta.get(clientId)?.clock ?? 0,
      removed: !awareness.states.has(clientId),
    }));
    return { update: encodeAwarenessUpdate(awareness, ids), entries, at };
  });
}

/** An update that removes these clients from every receiver that holds them at these clocks. */
export function removalUpdate(clients: ReadonlyArray<{ clientId: number; clock: number }>): Uint8Array {
  return withAwareness((awareness) => {
    for (const { clientId, clock } of clients) {
      awareness.states.delete(clientId);
      awareness.meta.set(clientId, { clock, lastUpdated: 0 });
    }
    return encodeAwarenessUpdate(
      awareness,
      clients.map((client) => client.clientId),
    );
  });
}
