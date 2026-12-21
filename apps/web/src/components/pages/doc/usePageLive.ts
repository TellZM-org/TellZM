/**
 * Whether the page is edited live or through REST, and the live provider when
 * it is (spec 079, T041).
 *
 * - "live" when `NEXT_PUBLIC_REALTIME_ENABLED` is "true", the caller allows it
 *   (`enabled`: the page's REST saver has nothing left to store) and the socket
 *   exists; the provider is made for the signed-in person and joins.
 * - "rest" when the flag is off, when no socket comes within `SOCKET_WAIT_MS`,
 *   when the first join is not answered within `FIRST_JOIN_MS` (the live layer
 *   of the server is off), when the socket is gone for good, when a live page
 *   with nothing unacknowledged stays disconnected for `LIVE_GIVE_UP_MS` (not
 *   while the server refuses the sign-in: the page stays on the screen with
 *   the session-ended message, T101), when nobody is signed in, and
 *   after a refused join: `limit` and `full` open the page read-only with their
 *   message, a bare refusal falls back to the REST load (which answers 404, or
 *   403 with the enrol link).
 * - "pending" in between: the page is not shown editable yet.
 *
 * Time alone never ends live while this tab has changes the server has not
 * acknowledged (C3): the page stays Offline with the text on the screen,
 * leaving asks, and the reconnect merges. When the page leaves live with such
 * changes (the socket gone for good, or a refused re-join), they are handed to
 * the caller as `carry`: the document as it was the last time nothing was
 * unacknowledged, and as it is now. The REST host puts only the blocks changed
 * between the two onto a read made then (`liveCarry.ts`).
 *
 * An editor that closes with changes the server has not acknowledged releases
 * its provider, which goes on sending them. An editor of the same page that
 * opens while that provider is still there (same connection, same person)
 * takes it up again instead of making another: the document with the unsent
 * text is the one on the screen, and one provider is in the page's room
 * (T084, fourth round: a page whose editor left the screen while the API
 * restarted, and came back).
 *
 * The provider belongs to the person who was signed in when it was made: a sign
 * out or another person destroys it before anything else is sent (trap 10).
 * When nobody is signed in any more, what the server had not acknowledged is
 * first handed to a REST saver (`liveHandover.ts`), which waits for the same
 * person and is dropped for another; the page then shows that saver's text
 * through REST (batch A fix round 1).
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { yDocToDoc } from "@axon/page-doc";
import { getSocket } from "../../../lib/socket";
import { socketAuthRefused, useSocketReady, useSocketRefused } from "../../../lib/socket-store";
import { onSessionOwnerChange, sessionOwner } from "../../../lib/session-owner";
import { api } from "../../../lib/api-client";
import { registerUnsavedWork } from "../../../lib/unsaved-work";
import { PageLiveProvider } from "./PageLiveProvider";
import type { LivePeer, LiveState } from "./PageLiveProvider";
import { presenceColor } from "./presenceColor";
import type { LiveCarry } from "./liveCarry";
import { handOverToSaver } from "./liveHandover";

export const SOCKET_WAIT_MS = 3_000;
export const FIRST_JOIN_MS = 5_000;
export const LIVE_GIVE_UP_MS = 30_000;

export type PageLiveMode = "pending" | "live" | "rest";

export type PageLive = {
  mode: PageLiveMode;
  provider: PageLiveProvider | null;
  state: LiveState | null;
  peers: LivePeer[];
  /** A refused join: `limit` or `full` open the page read-only; no reason means the REST load decides. */
  refused: { reason?: "limit" | "full" } | null;
  /** Live changes the server had not acknowledged when the page left live; for the REST host. */
  carry: LiveCarry | null;
};

/** Every provider not closed yet, the editor's and those released with changes still to acknowledge. */
const openProviders = new Set<PageLiveProvider>();
/** Providers whose unacknowledged changes went to a REST saver when nobody was signed in any more. */
const handedOver = new WeakSet<PageLiveProvider>();
let unloadGuard = false;

/** Leaving the tab asks first while a live page has changes the server has not acknowledged. */
function guardUnload(): void {
  if (unloadGuard || typeof window === "undefined") return;
  unloadGuard = true;
  window.addEventListener("beforeunload", (event) => {
    for (const provider of openProviders) {
      if (provider.hasUnconfirmedChanges()) {
        event.preventDefault();
        event.returnValue = "";
        return;
      }
    }
  });
  // Another person, or nobody, signed in: nothing of the earlier person is sent any more (trap 10). With nobody,
  // what the server had not acknowledged waits in a REST saver for the same person (batch A fix round 1).
  onSessionOwnerChange((next, lastUser) => {
    for (const provider of Array.from(openProviders)) {
      if (next === null && handOverToSaver(provider, lastUser ?? undefined)) handedOver.add(provider);
      provider.destroy();
    }
  });
}

/** Whether a live page of this tab has changes the server has not acknowledged. */
export function anyLiveUnconfirmed(): boolean {
  for (const provider of openProviders) if (provider.hasUnconfirmedChanges()) return true;
  return false;
}

// The app's sign-out asks first while a live page has such changes; a yes drops them, so leaving asks nothing more (T104).
registerUnsavedWork({
  pending: anyLiveUnconfirmed,
  discard: () => {
    for (const provider of Array.from(openProviders)) if (provider.hasUnconfirmedChanges()) provider.destroy();
  },
});

function realtimeEnabled(): boolean {
  return process.env["NEXT_PUBLIC_REALTIME_ENABLED"] === "true";
}

function subscribeOwner(onChange: () => void): () => void {
  return onSessionOwnerChange(() => onChange());
}

type Me = { id: string; email?: string; name?: string | null };

type Ended = { refused: PageLive["refused"]; carry: LiveCarry | null };

export function usePageLive(pageId: string, enabled: boolean): PageLive {
  const flag = realtimeEnabled();
  const ready = useSocketReady();
  const socketRefusedForGood = useSocketRefused();
  const socket = flag && ready ? getSocket() : null;
  const owner = useSyncExternalStore(subscribeOwner, sessionOwner, () => undefined);
  const qc = useQueryClient();
  // The same query as `useMe`, asked only when the page may go live: with the flag off nothing more is read.
  const me = useQuery<Me>({ queryKey: ["me"], queryFn: () => api.get<Me>("/users/me"), enabled: flag && enabled });
  const [provider, setProvider] = useState<PageLiveProvider | null>(null);
  const [state, setState] = useState<LiveState | null>(null);
  const [peers, setPeers] = useState<LivePeer[]>([]);
  /** Why live ended for this page: set once, it stays REST until the page is opened again. */
  const [ended, setEnded] = useState<Ended | null>(null);
  const [socketTimedOut, setSocketTimedOut] = useState(false);
  /** The provider whose document has had the server's state once: from then on the page is live. */
  const [liveProvider, setLiveProvider] = useState<PageLiveProvider | null>(null);
  /** When the signed-in person last changed: an answer of `me` older than that is the earlier person's. */
  const ownerChangedAt = useRef(0);
  const lastOwner = useRef(owner);
  if (lastOwner.current !== owner) {
    if (lastOwner.current !== undefined) ownerChangedAt.current = Date.now();
    lastOwner.current = owner;
  }

  useEffect(() => {
    if (ownerChangedAt.current > 0) void qc.invalidateQueries({ queryKey: ["me"] });
  }, [owner, qc]);

  const wanted = flag && enabled && ended === null;

  // No socket within the wait: the page is edited through REST.
  useEffect(() => {
    if (!wanted || socket !== null) return;
    const timer = setTimeout(() => setSocketTimedOut(true), SOCKET_WAIT_MS);
    return () => clearTimeout(timer);
  }, [wanted, socket]);

  const person = me.data;
  const user =
    person !== undefined && typeof person.id === "string" && me.dataUpdatedAt >= ownerChangedAt.current && typeof owner === "string"
      ? { id: person.id, name: (typeof person.name === "string" ? person.name.trim() : "") || person.email || "Someone", color: presenceColor(person.id) }
      : null;
  const userKey = user === null ? null : `${user.id}\u0000${user.name}`;
  const userRef = useRef(user);
  userRef.current = user;

  useEffect(() => {
    const person = userRef.current;
    if (!wanted || socket === null || person === null || typeof owner !== "string") return;
    // A provider an earlier editor of this page released, still holding changes to send, is taken up again.
    let resumed: PageLiveProvider | null = null;
    for (const open of openProviders) {
      if (open.canResume(socket, pageId, person.id)) resumed = open;
    }
    const made = resumed ?? new PageLiveProvider(socket, pageId, person);
    guardUnload();
    if (resumed === null) {
      openProviders.add(made);
      made.onClose(() => openProviders.delete(made));
    } else {
      resumed.resume(person);
    }
    let ended = false;
    /** Set when the signed-in person changed: nothing of theirs is handed on (trap 10). */
    let ownerGone = false;
    /** Ends live for this page, handing over what the server did not acknowledge. */
    const end = (refused: PageLive["refused"]) => {
      if (ended) return;
      ended = true;
      let carry: LiveCarry | null = null;
      const changes = made.unconfirmedChanges();
      if (changes !== null) {
        try {
          carry = { base: yDocToDoc(changes.before), mine: yDocToDoc(changes.now) };
        } catch {
          carry = null;
        }
        changes.before.destroy();
        changes.now.destroy();
      }
      setEnded({ refused, carry });
    };
    // The wait for a first join is for a provider that has not had the server's state: one taken up again has.
    let firstJoin: ReturnType<typeof setTimeout> | null =
      resumed !== null
        ? null
        : setTimeout(() => {
            firstJoin = null;
            if (made.getState().phase !== "live") end(null);
          }, FIRST_JOIN_MS);
    let offlineSince: ReturnType<typeof setTimeout> | null = null;
    const watch = (next: LiveState) => {
      setState(next);
      if (next.synced) setLiveProvider(made);
      if (next.phase === "refused") end(next.refusal ?? {});
      if (next.phase === "offline" && firstJoin === null && offlineSince === null) {
        // Only a page with nothing unacknowledged goes to REST by time; with changes it waits for the reconnect.
        // An ended sign-in waits too: a read through REST would be refused, and the text would leave the screen (T101).
        const giveUp = () => {
          if (made.hasUnconfirmedChanges() || socketAuthRefused()) offlineSince = setTimeout(giveUp, LIVE_GIVE_UP_MS);
          else end(null);
        };
        offlineSince = setTimeout(giveUp, LIVE_GIVE_UP_MS);
      } else if (next.phase !== "offline" && offlineSince !== null) {
        clearTimeout(offlineSince);
        offlineSince = null;
      }
      if (next.phase === "live" && firstJoin !== null) {
        clearTimeout(firstJoin);
        firstJoin = null;
      }
    };
    const offState = made.onState(watch);
    const offPeers = made.onPeers(setPeers);
    setProvider(made);
    setPeers(made.getPeers());
    if (resumed === null) {
      setState(made.getState());
      void made.connect();
    } else {
      // Already joined once: where it stands now decides, as any later state would.
      watch(made.getState());
    }
    // Another person, or nobody, signed in: this provider sends nothing more. Its unacknowledged changes, if any,
    // were handed to a REST saver just before (the listener of `guardUnload`, registered earlier): the page shows it.
    const offOwner = onSessionOwnerChange(() => {
      ownerGone = true;
      made.destroy();
      if (handedOver.has(made)) end(null);
    });
    return () => {
      offOwner();
      offState();
      offPeers();
      if (firstJoin !== null) clearTimeout(firstJoin);
      if (offlineSince !== null) clearTimeout(offlineSince);
      // The socket went (another workspace, the flag) while changes were not acknowledged: they go to REST.
      if (!ended && !ownerGone && made.hasUnconfirmedChanges() && getSocket() !== socket) {
        end(null);
        made.destroy();
      } else if (ended || ownerGone) {
        made.destroy();
      } else {
        // The editor closed (another page, a rebuild): what is not acknowledged yet is still sent.
        made.release();
      }
      setProvider((current) => (current === made ? null : current));
      setState(null);
      setPeers([]);
    };
    // `userKey` stands for the person; the provider is made again only when they change.
  }, [wanted, socket, pageId, owner, userKey]);

  let mode: PageLiveMode;
  if (!flag || ended !== null) mode = "rest";
  else if (!enabled) mode = "rest";
  // Nobody signed in any more: no provider is made; the REST editor shows the page and says the session ended (T101).
  else if (owner === null) mode = "rest";
  // No socket: REST after the wait, or at once when the server refused it for good (T076 M4).
  else if (socket === null) mode = socketTimedOut || socketRefusedForGood ? "rest" : "pending";
  else if (provider === null || state === null || liveProvider !== provider) mode = "pending";
  else mode = "live";

  return {
    mode,
    provider: mode === "live" ? provider : null,
    state: mode === "live" ? state : null,
    peers: mode === "live" ? peers : [],
    refused: ended?.refused ?? null,
    carry: ended?.carry ?? null,
  };
}
