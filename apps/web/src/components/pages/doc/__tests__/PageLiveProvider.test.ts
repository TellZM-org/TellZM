/**
 * T038: the page's live provider against a fake socket that answers as
 * contracts/page-room.md says the server does.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Y from "yjs";
import { Awareness, applyAwarenessUpdate, encodeAwarenessUpdate } from "y-protocols/awareness";
import { PageLiveProvider, JOIN_ANSWER_MS, JOIN_RETRY_MS, REJOIN_EVERY_MS, STATUS_CHECK_MS, deleteRangeUpdate } from "../PageLiveProvider";
import { LIVE_UPDATE_MAX_BYTES } from "@axon/shared-types";
import type { LiveState } from "../PageLiveProvider";
import { FakeSocket, ackUpdate, joinAck, joinOk, peerArrives, saveUpTo, serverDoc, textOf } from "./liveHarness";

const PAGE = "page-1";
const USER = { id: "user-1", name: "Amal", color: "#7C6FF7" };

/** Types into the provider's document as the editor would (a local transaction). */
function typeLocally(provider: PageLiveProvider, text: string): void {
  const p = provider.doc.getXmlFragment("default").get(0);
  if (!(p instanceof Y.XmlElement)) throw new Error("no paragraph");
  const t = p.get(0);
  if (!(t instanceof Y.XmlText)) throw new Error("no text");
  provider.doc.transact(() => t.insert(t.length, text));
}

let socket: FakeSocket;
let states: LiveState[];

function make(): PageLiveProvider {
  const provider = new PageLiveProvider(socket, PAGE, USER);
  provider.onState((s) => states.push(s));
  return provider;
}

beforeEach(() => {
  vi.useFakeTimers();
  socket = new FakeSocket();
  states = [];
});

afterEach(() => {
  vi.useRealTimers();
});

describe("PageLiveProvider (T038)", () => {
  it("joins and applies the server's state, sending nothing by itself", async () => {
    const provider = make();
    const result = provider.connect();
    expect(socket.last("page:join").payload).toEqual({ pageId: PAGE });
    const server = serverDoc();
    joinOk(socket, server);
    await expect(result).resolves.toEqual({ canEdit: true });
    expect(textOf(provider.doc)).toBe(textOf(server));
    expect(socket.of("page:update")).toHaveLength(0);
    expect(provider.getState()).toMatchObject({ save: "saved", canEdit: true, phase: "live" });
    provider.destroy();
  });

  it("sends a local edit with the epoch; saving, then saved on the acknowledgement", () => {
    const provider = make();
    void provider.connect();
    const server = serverDoc();
    joinOk(socket, server, { epoch: "e7" });
    typeLocally(provider, " world");
    const sent = socket.last("page:update");
    expect(sent.payload["pageId"]).toBe(PAGE);
    expect(sent.payload["epoch"]).toBe("e7");
    expect(provider.getState().save).toBe("saving");
    Y.applyUpdate(server, sent.payload["update"] as Uint8Array);
    expect(textOf(server)).toContain("hello world");
    // Acknowledged is applied in the server's memory, not stored: still "saving" until a state save holds it (C1).
    const n = ackUpdate(socket, sent, { save: false });
    expect(provider.getState().save).toBe("saving");
    expect(provider.hasUnconfirmedChanges()).toBe(true);
    saveUpTo(socket, n);
    expect(provider.getState().save).toBe("saved");
    expect(states.map((s) => s.save)).toEqual(expect.arrayContaining(["saving", "saved"]));
    provider.destroy();
  });

  it("applies a remote page:update and never sends it back", () => {
    const provider = make();
    void provider.connect();
    const server = serverDoc();
    joinOk(socket, server);
    const before = Y.encodeStateVector(server);
    const t = (server.getXmlFragment("default").get(0) as Y.XmlElement).get(0) as Y.XmlText;
    t.insert(5, "!");
    socket.serve("page:update", { pageId: PAGE, update: Y.encodeStateAsUpdate(server, before) });
    expect(textOf(provider.doc)).toContain("hello!");
    expect(socket.of("page:update")).toHaveLength(0);
    // An update for another page is not applied.
    socket.serve("page:update", { pageId: "other", update: Y.encodeStateAsUpdate(serverDoc("other")) });
    expect(textOf(provider.doc)).not.toContain("other");
    provider.destroy();
  });

  it("is offline while disconnected and sends an offline edit after re-joining under the same epoch", () => {
    const provider = make();
    void provider.connect();
    const server = serverDoc();
    joinOk(socket, server);
    socket.drop();
    expect(provider.getState().save).toBe("offline");
    expect(provider.getState().canEdit).toBe(true);
    typeLocally(provider, " offline");
    expect(socket.of("page:update")).toHaveLength(0);
    expect(provider.getState().save).toBe("offline");
    socket.reconnect();
    expect(socket.of("page:join")).toHaveLength(2);
    joinOk(socket, server);
    const sent = socket.last("page:update");
    expect(sent.payload["epoch"]).toBe("e1");
    Y.applyUpdate(server, sent.payload["update"] as Uint8Array);
    expect(textOf(server)).toContain("hello offline");
    ackUpdate(socket, sent);
    expect(provider.getState().save).toBe("saved");
    provider.destroy();
  });

  it("an update in flight when the connection dropped is sent again after the re-join", () => {
    const provider = make();
    void provider.connect();
    const server = serverDoc();
    joinOk(socket, server);
    typeLocally(provider, " lost?");
    expect(socket.of("page:update")).toHaveLength(1);
    socket.drop();
    socket.reconnect();
    joinOk(socket, server);
    expect(socket.of("page:update")).toHaveLength(2);
    Y.applyUpdate(server, socket.last("page:update").payload["update"] as Uint8Array);
    expect(textOf(server)).toContain("hello lost?");
    provider.destroy();
  });

  it("a re-join under a new epoch discards the local content, reports epoch and never sends the old update", () => {
    const provider = make();
    void provider.connect();
    joinOk(socket, serverDoc(), { epoch: "e1" });
    const firstDoc = provider.doc;
    socket.drop();
    typeLocally(provider, " never");
    socket.reconnect();
    const rebuilt = serverDoc("rebuilt");
    joinOk(socket, rebuilt, { epoch: "e2" });
    expect(provider.doc).not.toBe(firstDoc);
    expect(textOf(provider.doc)).toBe(textOf(rebuilt));
    expect(textOf(provider.doc)).not.toContain("never");
    expect(provider.getState()).toMatchObject({ resetReason: "epoch", generation: 1, save: "saved" });
    expect(socket.of("page:update")).toHaveLength(0);
    provider.destroy();
  });

  it("a join answered retry is asked again every second and ends connected", async () => {
    const provider = make();
    const result = provider.connect();
    socket.last("page:join").ack?.({ ok: false, retry: true });
    expect(provider.getState().message).toBe("reconnecting");
    vi.advanceTimersByTime(JOIN_RETRY_MS - 1);
    expect(socket.of("page:join")).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(socket.of("page:join")).toHaveLength(2);
    socket.last("page:join").ack?.({ ok: false, retry: true });
    vi.advanceTimersByTime(JOIN_RETRY_MS);
    expect(socket.of("page:join")).toHaveLength(3);
    joinOk(socket, serverDoc());
    await expect(result).resolves.toEqual({ canEdit: true });
    expect(provider.getState().message).toBeUndefined();
    expect(provider.getState().phase).toBe("live");
    provider.destroy();
  });

  it("a join the server never answered is asked again (an event sent right on connecting can be dropped)", async () => {
    const provider = make();
    const result = provider.connect();
    vi.advanceTimersByTime(JOIN_ANSWER_MS - 1);
    expect(socket.of("page:join")).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(socket.of("page:join")).toHaveLength(2);
    joinOk(socket, serverDoc());
    await expect(result).resolves.toEqual({ canEdit: true });
    vi.advanceTimersByTime(JOIN_ANSWER_MS * 3);
    expect(socket.of("page:join")).toHaveLength(2);
    // After a reconnect too.
    socket.drop();
    socket.reconnect();
    expect(socket.of("page:join")).toHaveLength(3);
    vi.advanceTimersByTime(JOIN_ANSWER_MS);
    expect(socket.of("page:join")).toHaveLength(4);
    joinOk(socket, serverDoc());
    expect(provider.getState().phase).toBe("live");
    provider.destroy();
  });

  it("a slow join: the first answer of the attempt is taken, even after re-asks; later answers are not", async () => {
    const provider = make();
    const result = provider.connect();
    const first = socket.last("page:join");
    // The server is slow: the re-asks are answered retry while the first join runs.
    for (let i = 0; i < 4; i++) {
      vi.advanceTimersByTime(JOIN_ANSWER_MS);
      socket.last("page:join").ack?.({ ok: false, retry: true });
    }
    const asked = socket.of("page:join").length;
    expect(asked).toBeGreaterThan(1);
    first.ack?.(joinAck(serverDoc("from the first")));
    await expect(result).resolves.toEqual({ canEdit: true });
    expect(provider.getState().phase).toBe("live");
    expect(textOf(provider.doc)).toContain("from the first");
    // A later ok of the same attempt changes nothing (its state is not applied), and nothing is asked again. A later
    // answer that is not ok is another matter: see "review round 1", I1.
    socket.of("page:join")[1]?.ack?.(joinAck(serverDoc("from a later one")));
    expect(provider.getState().phase).toBe("live");
    expect(textOf(provider.doc)).not.toContain("from a later one");
    vi.advanceTimersByTime(JOIN_ANSWER_MS * 3);
    expect(socket.of("page:join")).toHaveLength(asked);
    provider.destroy();
  });

  it("an answer to a join from before a disconnect is not taken", () => {
    const provider = make();
    void provider.connect();
    const before = socket.last("page:join");
    socket.drop();
    socket.reconnect();
    before.ack?.(joinAck(serverDoc("stale")));
    expect(provider.getState().phase).toBe("joining");
    joinOk(socket, serverDoc("current"));
    expect(textOf(provider.doc)).toContain("current");
    expect(textOf(provider.doc)).not.toContain("stale");
    provider.destroy();
  });

  it("what is not acknowledged comes with the document as it was when nothing was (C3)", () => {
    const provider = make();
    void provider.connect();
    const server = serverDoc("hello");
    joinOk(socket, server);
    expect(provider.unconfirmedChanges()).toBeNull();
    typeLocally(provider, " one");
    let changes = provider.unconfirmedChanges();
    expect(changes).not.toBeNull();
    expect(textOf(changes!.before)).toContain(">hello<");
    expect(textOf(changes!.now)).toContain("hello one");
    // A second change while the first is out keeps the same starting point.
    typeLocally(provider, " two");
    changes = provider.unconfirmedChanges();
    expect(textOf(changes!.before)).toContain(">hello<");
    expect(textOf(changes!.now)).toContain("hello one two");
    // Acknowledged: nothing is left, and the next change starts from there.
    ackUpdate(socket, socket.last("page:update"));
    ackUpdate(socket, socket.last("page:update"));
    expect(provider.unconfirmedChanges()).toBeNull();
    typeLocally(provider, " three");
    changes = provider.unconfirmedChanges();
    expect(textOf(changes!.before)).toContain("hello one two<");
    expect(textOf(changes!.now)).toContain("hello one two three");
    provider.destroy();
  });

  it("page:access turns editing off and on", () => {
    const provider = make();
    void provider.connect();
    joinOk(socket, serverDoc());
    socket.serve("page:access", { pageId: PAGE, canEdit: false });
    expect(provider.getState()).toMatchObject({ canEdit: false, save: "readonly" });
    socket.serve("page:access", { pageId: PAGE, canEdit: true });
    expect(provider.getState()).toMatchObject({ canEdit: true, save: "saved" });
    provider.destroy();
  });

  it("page:access with canView false leaves the room", () => {
    const provider = make();
    void provider.connect();
    joinOk(socket, serverDoc());
    socket.serve("page:access", { pageId: PAGE, canEdit: false, canView: false });
    expect(provider.getState()).toMatchObject({ phase: "gone", canEdit: false });
    expect(socket.last("page:leave").payload).toEqual({ pageId: PAGE });
    provider.destroy();
  });

  it("page:reset rebuilds the document with its reason and joins again", () => {
    for (const reason of ["restore", "upgrade", "external"] as const) {
      socket = new FakeSocket();
      const provider = make();
      void provider.connect();
      joinOk(socket, serverDoc());
      const before = provider.doc;
      socket.serve("page:reset", { pageId: PAGE, epoch: "e2", reason });
      expect(provider.doc).not.toBe(before);
      expect(provider.getState()).toMatchObject({ resetReason: reason, canEdit: false });
      expect(socket.of("page:join")).toHaveLength(2);
      const rebuilt = serverDoc(`after ${reason}`);
      joinOk(socket, rebuilt, { epoch: "e2" });
      expect(textOf(provider.doc)).toBe(textOf(rebuilt));
      // The re-join after a reset is not a second, "epoch" reset.
      expect(provider.getState()).toMatchObject({ resetReason: reason, canEdit: true });
      provider.destroy();
    }
  });

  describe("join refusals", () => {
    it("rate_limited is retried with a growing wait", async () => {
      const provider = make();
      const result = provider.connect();
      socket.last("page:join").ack?.({ ok: false, reason: "rate_limited" });
      vi.advanceTimersByTime(999);
      expect(socket.of("page:join")).toHaveLength(1);
      vi.advanceTimersByTime(1);
      expect(socket.of("page:join")).toHaveLength(2);
      socket.last("page:join").ack?.({ ok: false, reason: "rate_limited" });
      vi.advanceTimersByTime(1999);
      expect(socket.of("page:join")).toHaveLength(2);
      vi.advanceTimersByTime(1);
      expect(socket.of("page:join")).toHaveLength(3);
      joinOk(socket, serverDoc());
      await expect(result).resolves.toEqual({ canEdit: true });
      provider.destroy();
    });

    it("limit and full are refusals with their reason; the page opens read-only", async () => {
      for (const reason of ["limit", "full"] as const) {
        socket = new FakeSocket();
        const provider = make();
        const result = provider.connect();
        socket.last("page:join").ack?.({ ok: false, reason });
        await expect(result).resolves.toEqual({ refused: true, reason });
        expect(provider.getState()).toMatchObject({ phase: "refused", refusal: { reason }, canEdit: false, save: "readonly" });
        vi.advanceTimersByTime(60_000);
        expect(socket.of("page:join")).toHaveLength(1);
        provider.destroy();
      }
    });

    it("a bare refusal is treated as no access", async () => {
      const provider = make();
      const result = provider.connect();
      socket.last("page:join").ack?.({ ok: false });
      await expect(result).resolves.toEqual({ refused: true });
      expect(provider.getState()).toMatchObject({ phase: "refused", refusal: {}, canEdit: false });
      provider.destroy();
    });
  });

  describe("update refusals", () => {
    function joined(): { provider: PageLiveProvider; server: Y.Doc } {
      const provider = make();
      void provider.connect();
      const server = serverDoc();
      joinOk(socket, server);
      return { provider, server };
    }

    it("rate_limited sends the same update again after a wait", () => {
      const { provider, server } = joined();
      typeLocally(provider, " x");
      const first = socket.last("page:update");
      first.ack?.({ ok: false, reason: "rate_limited" });
      expect(provider.getState().save).toBe("saving");
      vi.advanceTimersByTime(999);
      expect(socket.of("page:update")).toHaveLength(1);
      vi.advanceTimersByTime(1);
      const again = socket.last("page:update");
      expect(socket.of("page:update")).toHaveLength(2);
      Y.applyUpdate(server, again.payload["update"] as Uint8Array);
      expect(textOf(server)).toContain("hello x");
      ackUpdate(socket, again);
      expect(provider.getState().save).toBe("saved");
      provider.destroy();
    });

    it("too_large is not sent again: the change is taken back on this screen and the person is told (T084)", () => {
      const { provider, server } = joined();
      const firstDoc = provider.doc;
      typeLocally(provider, " huge");
      const refused = socket.last("page:update");
      refused.ack?.({ ok: false, reason: "too_large" });
      expect(provider.getState().message).toBe("too_large");
      // Taken back in place: the same document, no re-join.
      expect(provider.doc).toBe(firstDoc);
      expect(socket.of("page:join")).toHaveLength(1);
      expect(textOf(provider.doc)).not.toContain("huge");
      // What goes instead holds the clocks of the change, its content collected; the server applies it.
      const instead = socket.last("page:update");
      expect(instead).not.toBe(refused);
      Y.applyUpdate(server, instead.payload["update"] as Uint8Array);
      ackUpdate(socket, instead);
      expect(textOf(server)).not.toContain("huge");
      expect(provider.getState().save).toBe("saved");
      vi.advanceTimersByTime(60_000);
      expect(socket.of("page:update").filter((e) => e === refused)).toHaveLength(1);
      provider.destroy();
    });

    it("T104/T084: too_large with text typed after the refused change: that text is kept and saved", () => {
      const { provider, server } = joined();
      typeLocally(provider, " huge");
      // Typed while the refused change was on its way.
      typeLocally(provider, " after");
      expect(socket.of("page:update")).toHaveLength(1);
      socket.last("page:update").ack?.({ ok: false, reason: "too_large" });
      expect(provider.getState().message).toBe("too_large");
      expect(textOf(provider.doc)).toContain("hello after");
      expect(textOf(provider.doc)).not.toContain("huge");
      for (const sent of socket.of("page:update").slice(1)) Y.applyUpdate(server, sent.payload["update"] as Uint8Array);
      expect(textOf(server)).toContain("hello after");
      expect(textOf(server)).not.toContain("huge");
      provider.clearReset();
      expect(provider.getState().message).toBeUndefined();
      provider.destroy();
    });

    it("forbidden turns editing off and joins once again", () => {
      const { provider, server } = joined();
      typeLocally(provider, " no");
      socket.last("page:update").ack?.({ ok: false, reason: "forbidden" });
      expect(provider.getState().canEdit).toBe(false);
      expect(socket.of("page:join")).toHaveLength(2);
      // The join says editing is still allowed: what was refused goes again.
      joinOk(socket, server, { canEdit: true });
      expect(socket.of("page:update")).toHaveLength(2);
      socket.last("page:update").ack?.({ ok: false, reason: "forbidden" });
      // Only once: the second refusal leaves it read-only, with the text said to be unsent.
      expect(socket.of("page:join")).toHaveLength(2);
      expect(provider.getState()).toMatchObject({ canEdit: false, save: "offline", message: "unsent" });
      provider.destroy();
    });

    it("forbidden, then a join that says read-only: the text stays and is said not to be stored", () => {
      const { provider, server } = joined();
      typeLocally(provider, " no");
      socket.last("page:update").ack?.({ ok: false, reason: "forbidden" });
      joinOk(socket, server, { canEdit: false });
      expect(textOf(provider.doc)).toContain("hello no");
      expect(provider.getState()).toMatchObject({ canEdit: false, save: "offline", message: "unsent" });
      provider.destroy();
    });

    it("epoch and invalid re-join three times in a row, then once every ten seconds", () => {
      for (const reason of ["epoch", "invalid"] as const) {
        socket = new FakeSocket();
        const { provider, server } = joined();
        typeLocally(provider, " again");
        for (let i = 0; i < 3; i++) {
          socket.last("page:update").ack?.({ ok: false, reason });
          expect(socket.of("page:join")).toHaveLength(2 + i);
          joinOk(socket, server);
        }
        socket.last("page:update").ack?.({ ok: false, reason });
        expect(socket.of("page:join")).toHaveLength(4);
        vi.advanceTimersByTime(REJOIN_EVERY_MS - 1);
        expect(socket.of("page:join")).toHaveLength(4);
        vi.advanceTimersByTime(1);
        expect(socket.of("page:join")).toHaveLength(5);
        joinOk(socket, server);
        ackUpdate(socket, socket.last("page:update"));
        expect(provider.getState().save).toBe("saved");
        // An acknowledgement ends the streak.
        typeLocally(provider, "!");
        socket.last("page:update").ack?.({ ok: false, reason });
        expect(socket.of("page:join")).toHaveLength(6);
        provider.destroy();
      }
    });
  });

  describe("awareness", () => {
    function peerSees(update: Uint8Array): Map<number, Record<string, unknown>> {
      const doc = new Y.Doc();
      const other = new Awareness(doc);
      applyAwarenessUpdate(other, update, null);
      const states = new Map(other.getStates());
      states.delete(doc.clientID);
      other.destroy();
      return states;
    }

    it("sends only its own state, with at = the block holding the selection, following it", () => {
      const provider = make();
      void provider.connect();
      joinOk(socket, serverDoc());
      const first = socket.last("page:awareness");
      let seen = peerSees(first.payload["update"] as Uint8Array);
      expect([...seen.keys()]).toEqual([provider.doc.clientID]);
      expect(seen.get(provider.doc.clientID)).toMatchObject({ user: USER, at: null });

      provider.setCursorBlock("b1");
      vi.advanceTimersByTime(100);
      seen = peerSees(socket.last("page:awareness").payload["update"] as Uint8Array);
      expect(seen.get(provider.doc.clientID)?.["at"]).toBe("b1");

      provider.setCursorBlock("b2");
      vi.advanceTimersByTime(100);
      seen = peerSees(socket.last("page:awareness").payload["update"] as Uint8Array);
      expect(seen.get(provider.doc.clientID)?.["at"]).toBe("b2");

      // A peer's state arrives: it is shown, never sent back as ours.
      const peerDoc = new Y.Doc();
      const peer = new Awareness(peerDoc);
      peer.setLocalState({ user: { id: "user-2", name: "Badr", color: "#34D399" }, at: "b1" });
      socket.serve("page:awareness", { pageId: PAGE, update: encodeAwarenessUpdate(peer, [peerDoc.clientID]) });
      expect(provider.getPeers()).toEqual([{ clientId: peerDoc.clientID, id: "user-2", name: "Badr", color: "#34D399" }]);
      vi.advanceTimersByTime(100);
      seen = peerSees(socket.last("page:awareness").payload["update"] as Uint8Array);
      expect([...seen.keys()]).toEqual([provider.doc.clientID]);
      peer.destroy();
      provider.destroy();
    });

    it("T104: after a re-join its state goes out at a higher clock, so the others show it again after the room removed it", () => {
      const provider = make();
      void provider.connect();
      joinOk(socket, serverDoc());
      // What another person holds: this tab's state, as the room relayed it.
      const otherDoc = new Y.Doc();
      const other = new Awareness(otherDoc);
      applyAwarenessUpdate(other, socket.last("page:awareness").payload["update"] as Uint8Array, "remote");
      expect(other.getStates().has(provider.doc.clientID)).toBe(true);
      const clock = other.meta.get(provider.doc.clientID)!.clock;

      socket.drop();
      // The room removes it from the others' screens at the clock they last received (a null state).
      other.states.delete(provider.doc.clientID);
      socket.reconnect();
      joinOk(socket, serverDoc());
      applyAwarenessUpdate(other, socket.last("page:awareness").payload["update"] as Uint8Array, "remote");
      expect(other.meta.get(provider.doc.clientID)!.clock).toBeGreaterThan(clock);
      expect(other.getStates().get(provider.doc.clientID)).toMatchObject({ user: USER });
      other.destroy();
      provider.destroy();
    });

    it("the same person on a second device is a second peer", () => {
      const provider = make();
      void provider.connect();
      joinOk(socket, serverDoc());
      for (let i = 0; i < 2; i++) {
        const peerDoc = new Y.Doc();
        const peer = new Awareness(peerDoc);
        peer.setLocalState({ user: { id: "user-2", name: "Badr", color: "#34D399" }, at: null });
        socket.serve("page:awareness", { pageId: PAGE, update: encodeAwarenessUpdate(peer, [peerDoc.clientID]) });
        peer.destroy();
      }
      expect(provider.getPeers()).toHaveLength(2);
      provider.destroy();
    });
  });

  it("release with nothing unacknowledged leaves at once", () => {
    const provider = make();
    void provider.connect();
    joinOk(socket, serverDoc());
    provider.release();
    expect(socket.of("page:leave")).toHaveLength(1);
  });

  it("release keeps the room until what was sent is acknowledged, then leaves", () => {
    const provider = make();
    void provider.connect();
    joinOk(socket, serverDoc());
    typeLocally(provider, " kept");
    const sent = socket.last("page:update");
    provider.release();
    expect(socket.of("page:leave")).toHaveLength(0);
    expect(provider.hasUnconfirmedChanges()).toBe(true);
    const n = ackUpdate(socket, sent, { save: false });
    // Acknowledged but not stored yet: it stays.
    expect(socket.of("page:leave")).toHaveLength(0);
    expect(provider.hasUnconfirmedChanges()).toBe(true);
    saveUpTo(socket, n);
    expect(socket.of("page:leave")).toHaveLength(1);
    expect(provider.hasUnconfirmedChanges()).toBe(false);
  });

  it("destroy leaves the room and removes every listener", () => {
    const before = socket.listeners();
    const provider = make();
    void provider.connect();
    joinOk(socket, serverDoc());
    provider.destroy();
    expect(socket.last("page:leave").payload).toEqual({ pageId: PAGE });
    expect(socket.listeners()).toBe(before);
  });
});

describe("durable before Saved (fix round 1 of phases 10-11, C1)", () => {
  it("a re-join under the same epoch sends what the server lacks: typing acknowledged by a process that died unsaved", () => {
    const provider = make();
    void provider.connect();
    const server = serverDoc();
    const saved = Y.encodeStateAsUpdate(server); // the state the process last saved
    joinOk(socket, server);
    typeLocally(provider, " acknowledged");
    const sent = socket.last("page:update");
    Y.applyUpdate(server, sent.payload["update"] as Uint8Array);
    ackUpdate(socket, sent, { save: false });
    expect(provider.getState().save).toBe("saving");
    // The process is killed before it saves; the next one loads the saved state, same epoch, its own numbers.
    socket.drop();
    socket.reconnect();
    const next = new Y.Doc();
    Y.applyUpdate(next, saved);
    socket.last("page:join").ack?.(joinAck(next, { inc: "i2", applied: 0, saved: 0 }));
    const resent = socket.last("page:update");
    expect(resent).not.toBe(sent);
    Y.applyUpdate(next, resent.payload["update"] as Uint8Array);
    expect(textOf(next)).toContain("hello acknowledged");
    expect(next.store.pendingStructs).toBeNull();
    resent.ack?.({ ok: true, inc: "i2", n: 1 });
    expect(provider.getState().save).toBe("saving");
    socket.serve("page:saved", { pageId: PAGE, inc: "i2", upTo: 1 });
    expect(provider.getState().save).toBe("saved");
    provider.destroy();
  });

  it("a join under the same epoch with nothing missing and everything saved sends nothing and reads saved", () => {
    const provider = make();
    void provider.connect();
    const server = serverDoc();
    joinOk(socket, server);
    typeLocally(provider, " x");
    const sent = socket.last("page:update");
    Y.applyUpdate(server, sent.payload["update"] as Uint8Array);
    ackUpdate(socket, sent);
    socket.drop();
    socket.reconnect();
    socket.last("page:join").ack?.(joinAck(server, { applied: 1, saved: 1 }));
    expect(socket.of("page:update")).toHaveLength(1);
    expect(provider.getState().save).toBe("saved");
    provider.destroy();
  });

  it("a join whose state holds this tab's change unsaved reads saving until that document's save comes", () => {
    const provider = make();
    void provider.connect();
    const server = serverDoc();
    joinOk(socket, server);
    typeLocally(provider, " y");
    const sent = socket.last("page:update");
    Y.applyUpdate(server, sent.payload["update"] as Uint8Array);
    ackUpdate(socket, sent, { save: false });
    socket.drop();
    socket.reconnect();
    socket.last("page:join").ack?.(joinAck(server, { applied: 4, saved: 2 }));
    expect(socket.of("page:update")).toHaveLength(1);
    expect(provider.getState().save).toBe("saving");
    socket.serve("page:saved", { pageId: PAGE, inc: "other", upTo: 9 }); // another document's numbers: ignored
    expect(provider.getState().save).toBe("saving");
    saveUpTo(socket, 4);
    expect(provider.getState().save).toBe("saved");
    provider.destroy();
  });

  it("a lost page:saved is recovered by asking page:status, with a backoff, without a reload", () => {
    const provider = make();
    void provider.connect();
    const server = serverDoc();
    joinOk(socket, server);
    typeLocally(provider, " z");
    const n = ackUpdate(socket, socket.last("page:update"), { save: false });
    expect(socket.of("page:status")).toHaveLength(0);
    vi.advanceTimersByTime(STATUS_CHECK_MS);
    expect(socket.of("page:status")).toHaveLength(1);
    // Not saved yet (the database is slow): asked again later, then saved.
    socket.last("page:status").ack?.({ ok: true, epoch: "e1", inc: "i1", applied: n, saved: n - 1 });
    expect(provider.getState().save).toBe("saving");
    vi.advanceTimersByTime(STATUS_CHECK_MS * 2);
    expect(socket.of("page:status")).toHaveLength(2);
    socket.last("page:status").ack?.({ ok: true, epoch: "e1", inc: "i1", applied: n, saved: n });
    expect(provider.getState().save).toBe("saved");
    vi.advanceTimersByTime(60_000);
    expect(socket.of("page:status")).toHaveLength(2);
    provider.destroy();
  });

  it("acknowledged but not stored counts as unconfirmed everywhere: the hand-over, a reset's lost changes", () => {
    const provider = make();
    void provider.connect();
    const server = serverDoc();
    joinOk(socket, server);
    typeLocally(provider, " pending");
    ackUpdate(socket, socket.last("page:update"), { save: false });
    expect(provider.hasUnconfirmedChanges()).toBe(true);
    const changes = provider.unconfirmedChanges();
    expect(changes).not.toBeNull();
    expect(textOf(changes!.now)).toContain("hello pending");
    socket.serve("page:reset", { pageId: PAGE, epoch: "e2", reason: "external" });
    expect(provider.getState().resetLostChanges).toBe(true);
    provider.destroy();
  });

  it("edit rights lost at the re-join that owes the server this tab's change: not Saved, told unsent, leaving asks (round 2, M1)", () => {
    const provider = make();
    void provider.connect();
    const server = serverDoc();
    const saved = Y.encodeStateAsUpdate(server);
    joinOk(socket, server);
    typeLocally(provider, " owed");
    ackUpdate(socket, socket.last("page:update"), { save: false });
    socket.drop();
    socket.reconnect();
    const next = new Y.Doc();
    Y.applyUpdate(next, saved);
    socket.last("page:join").ack?.(joinAck(next, { inc: "i2", canEdit: false }));
    expect(provider.getState().canEdit).toBe(false);
    expect(provider.getState().save).not.toBe("saved");
    expect(provider.getState().message).toBe("unsent");
    expect(provider.hasUnconfirmedChanges()).toBe(true);
    expect(socket.of("page:update")).toHaveLength(1); // nothing is sent without edit rights
    provider.destroy();
  });

  it("a reset that dropped unprojected changes: an editing tab learns where they went, a read-only tab is not told (round 2, R1)", () => {
    const editor = make();
    void editor.connect();
    joinOk(socket, serverDoc());
    socket.serve("page:reset", { pageId: PAGE, epoch: "e2", reason: "external", dropped: "version" });
    expect(editor.getState()).toMatchObject({ resetReason: "external", resetDropped: "version" });
    expect(editor.getState().resetLostChanges).toBeUndefined();
    editor.clearReset();
    expect(editor.getState().resetDropped).toBeUndefined();
    editor.destroy();

    const viewerSocket = new FakeSocket();
    const viewer = new PageLiveProvider(viewerSocket, PAGE, USER);
    void viewer.connect();
    joinOk(viewerSocket, serverDoc(), { canEdit: false });
    viewerSocket.serve("page:reset", { pageId: PAGE, epoch: "e2", reason: "external", dropped: "version" });
    expect(viewer.getState().resetDropped).toBeUndefined();
    viewer.destroy();
  });

  it("an acknowledgement without its numbers is not taken as stored", () => {
    const provider = make();
    void provider.connect();
    joinOk(socket, serverDoc());
    typeLocally(provider, " q");
    socket.last("page:update").ack?.({ ok: true });
    expect(provider.getState().save).not.toBe("saved");
    expect(provider.hasUnconfirmedChanges()).toBe(true);
    provider.destroy();
  });
});

describe("T084: nothing the room cannot take is sent", () => {
  const MAX = LIVE_UPDATE_MAX_BYTES;

  function joinedProvider(): { provider: PageLiveProvider; server: Y.Doc } {
    const provider = make();
    void provider.connect();
    const server = serverDoc();
    joinOk(socket, server);
    return { provider, server };
  }

  /** Every update sent so far, each under the limit, applied to the server's document in order. */
  function applyAllSent(server: Y.Doc, from = 0): void {
    for (const sent of socket.of("page:update").slice(from)) {
      const update = sent.payload["update"] as Uint8Array;
      expect(update.byteLength).toBeLessThanOrEqual(MAX);
      Y.applyUpdate(server, update);
    }
  }

  /** The microtask the provider takes a too-large change back in. */
  async function settled(): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
  }

  it("deleteRangeUpdate deletes exactly that range and nothing else", () => {
    const doc = new Y.Doc();
    const text = doc.getText("t");
    text.insert(0, "abcdef");
    Y.applyUpdate(doc, deleteRangeUpdate(doc.clientID, 2, 3));
    expect(text.toString()).toBe("abf");
  });

  it("a change just under the limit is sent as it is", async () => {
    const { provider, server } = joinedProvider();
    typeLocally(provider, "x".repeat(MAX - 4_096));
    await settled();
    const sent = socket.of("page:update");
    expect(sent).toHaveLength(1);
    applyAllSent(server);
    expect(textOf(server)).toContain("x".repeat(1_000));
    expect(provider.getState().message).toBeUndefined();
    provider.destroy();
  });

  it("a change over the limit is never sent: taken back on this screen, the person told, typing after it kept and saved", async () => {
    const { provider, server } = joinedProvider();
    const firstDoc = provider.doc;
    typeLocally(provider, "y".repeat(MAX + 10));
    // Typed at once, before the change is taken back.
    typeLocally(provider, " right after");
    await settled();
    expect(provider.getState().message).toBe("too_large");
    expect(provider.doc).toBe(firstDoc);
    expect(textOf(provider.doc)).not.toContain("yyy");
    expect(textOf(provider.doc)).toContain("hello right after");
    typeLocally(provider, " and later");
    for (let i = 0; i < 10 && socket.of("page:update").some((e) => !acked.has(e)); i++) {
      for (const e of socket.of("page:update")) {
        if (acked.has(e)) continue;
        acked.add(e);
        Y.applyUpdate(server, e.payload["update"] as Uint8Array);
        ackUpdate(socket, e);
      }
    }
    for (const e of socket.of("page:update")) expect((e.payload["update"] as Uint8Array).byteLength).toBeLessThanOrEqual(MAX);
    expect(textOf(server)).toContain("hello right after and later");
    expect(textOf(server)).not.toContain("yyy");
    expect(provider.getState().save).toBe("saved");
    // Nothing sent again on a reconnect either.
    const count = socket.of("page:update").length;
    socket.drop();
    socket.reconnect();
    joinOk(socket, server);
    expect(socket.of("page:update").slice(count).every((e) => (e.payload["update"] as Uint8Array).byteLength <= MAX)).toBe(true);
    provider.destroy();
  });

  it("changes queued while one is in flight are sent in batches each under the limit", async () => {
    const { provider, server } = joinedProvider();
    typeLocally(provider, " first");
    const first = socket.last("page:update");
    for (let i = 0; i < 6; i++) typeLocally(provider, String(i).repeat(200_000));
    expect(socket.of("page:update")).toHaveLength(1);
    Y.applyUpdate(server, first.payload["update"] as Uint8Array);
    ackUpdate(socket, first);
    for (let i = 0; i < 10; i++) {
      const open = socket.of("page:update").filter((e) => !acked.has(e) && e !== first);
      if (open.length === 0) break;
      for (const e of open) {
        acked.add(e);
        expect((e.payload["update"] as Uint8Array).byteLength).toBeLessThanOrEqual(MAX);
        Y.applyUpdate(server, e.payload["update"] as Uint8Array);
        ackUpdate(socket, e);
      }
    }
    // Six changes of 200 KB (1.2 MB in all) went in several sends.
    expect(socket.of("page:update").length).toBeGreaterThan(2);
    for (let i = 0; i < 6; i++) expect(textOf(server)).toContain(String(i).repeat(1_000));
    expect(provider.getState().save).toBe("saved");
    provider.destroy();
  });

  it("offline changes that add up to more than the limit are sent after the re-join in parts, each under it", async () => {
    const { provider, server } = joinedProvider();
    socket.drop();
    for (const ch of ["a", "b", "c"]) typeLocally(provider, ch.repeat(600_000));
    socket.reconnect();
    joinOk(socket, server);
    for (let i = 0; i < 10; i++) {
      const open = socket.of("page:update").filter((e) => !acked.has(e));
      if (open.length === 0) break;
      for (const e of open) {
        acked.add(e);
        expect((e.payload["update"] as Uint8Array).byteLength).toBeLessThanOrEqual(MAX);
        Y.applyUpdate(server, e.payload["update"] as Uint8Array);
        ackUpdate(socket, e);
      }
    }
    expect(socket.of("page:update").length).toBeGreaterThanOrEqual(3);
    for (const ch of ["a", "b", "c"]) expect(textOf(server)).toContain(ch.repeat(1_000));
    expect(textOf(server)).toBe(textOf(provider.doc));
    expect(provider.getState().save).toBe("saved");
    expect(provider.getState().message).toBeUndefined();
    provider.destroy();
  });

  it("a refused batch is sent again part by part: only the part refused is taken back", async () => {
    const { provider, server } = joinedProvider();
    typeLocally(provider, " one");
    const first = socket.last("page:update");
    typeLocally(provider, " two");
    typeLocally(provider, " three");
    Y.applyUpdate(server, first.payload["update"] as Uint8Array);
    ackUpdate(socket, first);
    const batch = socket.last("page:update");
    expect(batch).not.toBe(first);
    batch.ack?.({ ok: false, reason: "too_large" });
    // " two" alone, refused; then " three" alone, accepted.
    const two = socket.last("page:update");
    two.ack?.({ ok: false, reason: "too_large" });
    expect(provider.getState().message).toBe("too_large");
    for (let i = 0; i < 10; i++) {
      const open = socket.of("page:update").filter((e) => !acked.has(e) && e !== first && e !== batch && e !== two);
      if (open.length === 0) break;
      for (const e of open) {
        acked.add(e);
        Y.applyUpdate(server, e.payload["update"] as Uint8Array);
        ackUpdate(socket, e);
      }
    }
    expect(textOf(server)).toContain("hello one three");
    expect(textOf(provider.doc)).toContain("hello one three");
    provider.destroy();
  });

  it("a join that says cut with nothing in flight changes nothing", () => {
    const { provider, server } = joinedProvider();
    socket.drop();
    typeLocally(provider, " offline");
    socket.reconnect();
    socket.last("page:join").ack?.({ ...joinAck(server), cut: true });
    expect(provider.getState().message).toBeUndefined();
    Y.applyUpdate(server, socket.last("page:update").payload["update"] as Uint8Array);
    expect(textOf(server)).toContain("hello offline");
    provider.destroy();
  });
});

describe("T084 review round 1", () => {
  const MAX = LIVE_UPDATE_MAX_BYTES;

  async function settled(): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
  }

  /** The server's document: one stored paragraph `b1` holding `text`. */
  function storedPage(text: string): Y.Doc {
    return serverDoc(text);
  }

  it("finding 1: an oversized change that also deletes stored content (turn the large block into a heading) is not half taken back: the page is read again, the content intact", async () => {
    const big = "s".repeat(1_200_000);
    const server = storedPage(big);
    const provider = make();
    void provider.connect();
    joinOk(socket, server);
    // Turn into a heading: the paragraph is deleted and a heading with its text inserted, as y-prosemirror writes it.
    const fragment = provider.doc.getXmlFragment("default");
    provider.doc.transact(() => {
      fragment.delete(0, 1);
      const h = new Y.XmlElement("heading");
      h.setAttribute("blockId", "b1");
      h.insert(0, [new Y.XmlText(big)]);
      fragment.insert(0, [h]);
    });
    await settled();
    for (const sent of socket.of("page:update")) {
      expect((sent.payload["update"] as Uint8Array).byteLength).toBeLessThanOrEqual(MAX);
      Y.applyUpdate(server, sent.payload["update"] as Uint8Array);
    }
    // Nothing the server holds was deleted.
    expect(server.getXmlFragment("default").toString()).toContain("s".repeat(1_000));
    expect(provider.getState().message).toBe("too_large");
    // The page is read again from what the server holds.
    joinOk(socket, server);
    expect(textOf(provider.doc)).toContain("s".repeat(1_000));
    provider.destroy();
  });

  it("finding 1: an oversized paste in the middle of stored AAA|BBB keeps BBB", async () => {
    const server = storedPage("AAABBB");
    const provider = make();
    void provider.connect();
    joinOk(socket, server);
    const fragment = provider.doc.getXmlFragment("default");
    const p1 = fragment.get(0) as Y.XmlElement;
    const t1 = p1.get(0) as Y.XmlText;
    // A multi-line paste at AAA|BBB: BBB leaves the first paragraph, the pasted lines follow, BBB ends the last one.
    provider.doc.transact(() => {
      t1.delete(3, 3);
      t1.insert(3, "x".repeat(600_000));
      const p2 = new Y.XmlElement("paragraph");
      p2.setAttribute("blockId", "b2");
      p2.insert(0, [new Y.XmlText(`${"y".repeat(600_000)}BBB`)]);
      fragment.insert(1, [p2]);
    });
    await settled();
    for (const sent of socket.of("page:update")) Y.applyUpdate(server, sent.payload["update"] as Uint8Array);
    expect(server.getXmlFragment("default").toString()).toContain("AAABBB");
    joinOk(socket, server);
    expect(textOf(provider.doc)).toContain("AAABBB");
    expect(textOf(provider.doc)).not.toContain("xxxx");
    expect(provider.getState().message).toBe("too_large");
    provider.destroy();
  });

  it("finding 1: unsent typing before an oversized change that deletes stored content is sent before the page is read again", async () => {
    const server = storedPage("AAABBB");
    const provider = make();
    void provider.connect();
    joinOk(socket, server);
    typeLocally(provider, " before");
    const before = socket.last("page:update");
    const t1 = (provider.doc.getXmlFragment("default").get(0) as Y.XmlElement).get(0) as Y.XmlText;
    provider.doc.transact(() => {
      t1.delete(0, 3);
      t1.insert(0, "z".repeat(MAX + 10));
    });
    await settled();
    // Nothing more is sent while the earlier change is on its way; the page is not read again yet.
    expect(socket.of("page:update")).toHaveLength(1);
    expect(socket.of("page:join")).toHaveLength(1);
    Y.applyUpdate(server, before.payload["update"] as Uint8Array);
    ackUpdate(socket, before);
    expect(socket.of("page:join")).toHaveLength(2);
    joinOk(socket, server);
    expect(textOf(provider.doc)).toContain("AAABBB before");
    expect(textOf(provider.doc)).not.toContain("zzzz");
    provider.destroy();
  });

  it("finding 1: a refused change that deleted stored content is not taken back in place: the page is read again", () => {
    const server = storedPage("AAABBB");
    const provider = make();
    void provider.connect();
    joinOk(socket, server);
    const t1 = (provider.doc.getXmlFragment("default").get(0) as Y.XmlElement).get(0) as Y.XmlText;
    provider.doc.transact(() => {
      t1.delete(0, 3);
      t1.insert(0, "q");
    });
    socket.last("page:update").ack?.({ ok: false, reason: "too_large" });
    expect(socket.of("page:update")).toHaveLength(1);
    expect(socket.of("page:join")).toHaveLength(2);
    joinOk(socket, server);
    expect(textOf(provider.doc)).toContain("AAABBB");
    provider.destroy();
  });

  it("finding 2: cut with an update in flight that a current client could send (under the limit) sends it again; nothing is taken back", () => {
    const server = storedPage("hello");
    const provider = make();
    void provider.connect();
    joinOk(socket, server);
    typeLocally(provider, " keepme");
    socket.drop();
    socket.reconnect();
    socket.last("page:join").ack?.({ ...joinAck(server), cut: true });
    expect(provider.getState().message).toBeUndefined();
    expect(textOf(provider.doc)).toContain("hello keepme");
    const again = socket.last("page:update");
    Y.applyUpdate(server, again.payload["update"] as Uint8Array);
    ackUpdate(socket, again);
    expect(textOf(server)).toContain("hello keepme");
    expect(provider.getState().save).toBe("saved");
    provider.destroy();
  });
});

describe("T084 review round 2, B: the read-again window", () => {
  const MAX = LIVE_UPDATE_MAX_BYTES;

  async function settled(): Promise<void> {
    await Promise.resolve();
    await Promise.resolve();
  }

  /** A change over the limit that also deletes stored text ("AAA" at the start of b1): the page is read again. */
  function oversizedOverStored(provider: PageLiveProvider): void {
    const t1 = (provider.doc.getXmlFragment("default").get(0) as Y.XmlElement).get(0) as Y.XmlText;
    provider.doc.transact(() => {
      t1.delete(0, 3);
      t1.insert(0, "z".repeat(MAX + 10));
    });
  }

  /** Every page:update not answered yet: applied to the server and acknowledged, one at a time. */
  function ackOpen(server: Y.Doc, seen: Set<object>): void {
    for (let i = 0; i < 10; i++) {
      const open = socket.of("page:update").filter((e) => !seen.has(e));
      if (open.length === 0) return;
      for (const e of open) {
        seen.add(e);
        expect((e.payload["update"] as Uint8Array).byteLength).toBeLessThanOrEqual(MAX);
        Y.applyUpdate(server, e.payload["update"] as Uint8Array);
        ackUpdate(socket, e);
      }
    }
  }

  it("while a read-again is owed the message says that what is typed until then is not kept", async () => {
    const server = serverDoc("AAABBB");
    const provider = make();
    void provider.connect();
    joinOk(socket, server);
    typeLocally(provider, " sending");
    oversizedOverStored(provider);
    await settled();
    expect(provider.getState().message).toBe("too_large_pending");
    provider.destroy();
  });

  it("offline: typing before the change is sent at the re-join, then the page is read again; the message says only later typing went", async () => {
    const server = serverDoc("AAABBB");
    const provider = make();
    void provider.connect();
    joinOk(socket, server);
    socket.drop();
    typeLocally(provider, " pre");
    oversizedOverStored(provider);
    await settled();
    typeLocally(provider, " post");
    socket.reconnect();
    joinOk(socket, server);
    const seen = new Set<object>();
    ackOpen(server, seen);
    expect(textOf(server)).toContain("AAABBB pre");
    expect(textOf(server)).not.toContain("zzz");
    expect(textOf(server)).not.toContain("post");
    // Read again once the earlier typing is acknowledged.
    joinOk(socket, server);
    expect(textOf(provider.doc)).toContain("AAABBB pre");
    expect(provider.getState().message).toBe("too_large_after");
    provider.destroy();
  });

  it("one change in flight and one queued, then a drop: both are sent at the re-join before the page is read again", async () => {
    const server = serverDoc("AAABBB");
    const provider = make();
    void provider.connect();
    joinOk(socket, server);
    typeLocally(provider, " one");
    typeLocally(provider, " two");
    expect(socket.of("page:update")).toHaveLength(1);
    oversizedOverStored(provider);
    await settled();
    socket.drop();
    socket.reconnect();
    joinOk(socket, server);
    ackOpen(server, new Set<object>([socket.of("page:update")[0]!]));
    expect(textOf(server)).toContain("AAABBB one two");
    joinOk(socket, server);
    expect(textOf(provider.doc)).toContain("AAABBB one two");
    expect(provider.getState().message).toBe("too_large");
    provider.destroy();
  });

  it("edit rights lost at that re-join: the page is read again and the message says the earlier unsent typing went too", async () => {
    const server = serverDoc("AAABBB");
    const provider = make();
    void provider.connect();
    joinOk(socket, server);
    socket.drop();
    typeLocally(provider, " pre");
    oversizedOverStored(provider);
    await settled();
    socket.reconnect();
    joinOk(socket, server, { canEdit: false });
    expect(provider.getState().message).toBe("too_large_before");
    joinOk(socket, server, { canEdit: false });
    expect(textOf(provider.doc)).toContain("AAABBB");
    expect(textOf(provider.doc)).not.toContain("pre");
    provider.destroy();
  });
});

const acked = new WeakSet<object>();

// ─── A restart of the API with people connected (T084, fourth round) ─────────

describe("a stopping or starting server never ends live editing, and nothing is called saved meanwhile (T084 round 4)", () => {
  it("2b: connected to a server that answers retry, or does not answer, the status is Offline, never Saved; typing is kept and sent after the join", () => {
    const provider = make();
    void provider.connect();
    const server = serverDoc();
    joinOk(socket, server);
    expect(provider.getState().save).toBe("saved");
    socket.drop();
    // The tab reconnects to the process that is stopping: its join is not answered yet.
    socket.reconnect();
    expect(provider.getState()).toMatchObject({ phase: "joining", save: "offline", canEdit: true });
    expect(states.map((s) => s.save)).not.toContain("saving");
    // It answers retry: still not in the room.
    socket.last("page:join").ack?.({ ok: false, retry: true });
    expect(provider.getState()).toMatchObject({ save: "offline", message: "reconnecting", canEdit: true });
    // What the person types meanwhile is kept, not sent, and leaving asks first.
    typeLocally(provider, " typed while the server restarts");
    expect(socket.of("page:update")).toHaveLength(0);
    expect(provider.getState().save).toBe("offline");
    expect(provider.hasUnconfirmedChanges()).toBe(true);
    // The process goes; the tab reaches the next one, which does not answer at first, then does.
    socket.drop();
    socket.reconnect();
    vi.advanceTimersByTime(JOIN_ANSWER_MS * 2);
    expect(provider.getState()).toMatchObject({ phase: "joining", save: "offline" });
    expect(states.filter((s) => s.save === "saved")).toHaveLength(1); // the one before the restart
    joinOk(socket, server);
    const sent = socket.last("page:update");
    Y.applyUpdate(server, sent.payload["update"] as Uint8Array);
    expect(textOf(server)).toContain("hello typed while the server restarts");
    expect(provider.getState().save).toBe("saving");
    ackUpdate(socket, sent);
    expect(provider.getState()).toMatchObject({ phase: "live", save: "saved" });
    expect(provider.getState().message).toBeUndefined();
    provider.destroy();
  });

  it("2b: a re-join asked while connected (the server answered epoch) is Offline until it is answered", () => {
    const provider = make();
    void provider.connect();
    const server = serverDoc();
    joinOk(socket, server);
    typeLocally(provider, " one");
    // A draining server: the update is refused as `epoch`, the join that follows as `retry`.
    socket.last("page:update").ack?.({ ok: false, reason: "epoch" });
    expect(provider.getState().save).toBe("offline");
    socket.last("page:join").ack?.({ ok: false, retry: true });
    expect(provider.getState()).toMatchObject({ save: "offline", message: "reconnecting" });
    vi.advanceTimersByTime(JOIN_RETRY_MS);
    joinOk(socket, server);
    const sent = socket.last("page:update");
    Y.applyUpdate(server, sent.payload["update"] as Uint8Array);
    ackUpdate(socket, sent);
    expect(textOf(server)).toContain("hello one");
    expect(provider.getState().save).toBe("saved");
    provider.destroy();
  });

  it("2a: however long the server answers retry or nothing, the tab keeps asking and stays live with its text", () => {
    const provider = make();
    void provider.connect();
    const server = serverDoc();
    joinOk(socket, server);
    socket.drop();
    typeLocally(provider, " kept");
    socket.reconnect();
    for (let i = 0; i < 40; i++) {
      // Alternately not answered and answered retry, for more than a minute.
      if (i % 2 === 0) socket.last("page:join").ack?.({ ok: false, retry: true });
      vi.advanceTimersByTime(JOIN_ANSWER_MS);
    }
    expect(socket.of("page:join").length).toBeGreaterThan(20);
    expect(socket.of("page:leave")).toHaveLength(0);
    expect(provider.getState()).toMatchObject({ canEdit: true, save: "offline", synced: true });
    expect(provider.getState().phase).not.toBe("refused");
    expect(textOf(provider.doc)).toContain("hello kept");
    joinOk(socket, server);
    Y.applyUpdate(server, socket.last("page:update").payload["update"] as Uint8Array);
    expect(textOf(server)).toContain("hello kept");
    provider.destroy();
  });

  it("2a: a provider released with unsent changes never takes the page's room from the editor that came after it", () => {
    // The page's editor went away while the API was down (its provider is released, with text to send) and a new
    // editor of the same page came on the same connection. The released one finishing must not leave the room.
    const first = make();
    void first.connect();
    const server = serverDoc();
    joinOk(socket, server);
    typeLocally(first, " unsent");
    const sent = socket.last("page:update");
    first.release();
    const second = new PageLiveProvider(socket, PAGE, USER);
    void second.connect();
    joinOk(socket, server);
    Y.applyUpdate(server, sent.payload["update"] as Uint8Array);
    ackUpdate(socket, sent); // stored: the released provider closes
    expect(first.hasUnconfirmedChanges()).toBe(false);
    expect(socket.of("page:leave")).toHaveLength(0);
    expect(second.getState()).toMatchObject({ phase: "live", save: "saved" });
    // The last provider of the page on the connection does leave.
    second.destroy();
    expect(socket.of("page:leave")).toHaveLength(1);
  });

  it("2a: a released provider taken up again goes on as the editor's: its unsent text is on the screen and is sent", () => {
    const provider = make();
    void provider.connect();
    const server = serverDoc();
    joinOk(socket, server);
    socket.drop();
    typeLocally(provider, " typed offline");
    provider.release();
    expect(provider.canResume(socket, PAGE, USER.id)).toBe(true);
    expect(provider.canResume(socket, "another-page", USER.id)).toBe(false);
    expect(provider.canResume(socket, PAGE, "someone-else")).toBe(false);
    expect(provider.canResume(new FakeSocket(), PAGE, USER.id)).toBe(false);
    provider.resume(USER);
    const seen: LiveState[] = [];
    provider.onState((s) => seen.push(s));
    expect(provider.getState()).toMatchObject({ phase: "offline", save: "offline", canEdit: true, synced: true });
    expect(textOf(provider.doc)).toContain("hello typed offline");
    socket.reconnect();
    joinOk(socket, server);
    const sent = socket.last("page:update");
    Y.applyUpdate(server, sent.payload["update"] as Uint8Array);
    ackUpdate(socket, sent);
    // Stored, and it stays: it is the editor's provider again, in the room, with this person's cursor.
    expect(socket.of("page:leave")).toHaveLength(0);
    expect(provider.getState()).toMatchObject({ phase: "live", save: "saved" });
    expect(seen.map((s) => s.save)).toContain("saved");
    expect(provider.awareness.getLocalState()).toMatchObject({ user: USER });
    expect(provider.canResume(socket, PAGE, USER.id)).toBe(false);
    provider.destroy();
    expect(socket.of("page:leave")).toHaveLength(1);
  });
});

// ─── Review round 1 of the fourth round ───────────────────────────────────────

describe("review round 1 (T084 round 4)", () => {
  it("I1: a later answer of a settled attempt that is not ok means the server may have dropped the tab: it joins again, and is Offline until then", () => {
    const provider = make();
    void provider.connect();
    const server = serverDoc();
    joinOk(socket, server);
    socket.drop();
    socket.reconnect();
    // The first join after a restart is slow: the tab asks again; the two cross on the way.
    const first = socket.last("page:join");
    vi.advanceTimersByTime(JOIN_ANSWER_MS);
    const duplicate = socket.last("page:join");
    expect(duplicate).not.toBe(first);
    first.ack?.(joinAck(server));
    expect(provider.getState()).toMatchObject({ phase: "live", save: "saved" });
    const asked = socket.of("page:join").length;
    // The duplicate reached the server after the first had finished and ran a join of its own; its access question
    // failed, so the server took the membership away and answers that it could not tell.
    duplicate.ack?.({ ok: false, retry: true });
    expect(socket.of("page:join")).toHaveLength(asked + 1);
    expect(provider.getState().save).toBe("offline");
    joinOk(socket, server);
    expect(provider.getState()).toMatchObject({ phase: "live", save: "saved" });
    // What the person types is sent: the tab is in the room again.
    typeLocally(provider, " after");
    Y.applyUpdate(server, socket.last("page:update").payload["update"] as Uint8Array);
    expect(textOf(server)).toContain("hello after");
    provider.destroy();
  });

  it("I1: the same for a late bare refusal; a late ok or rate_limited changes nothing", () => {
    const provider = make();
    void provider.connect();
    const server = serverDoc();
    const first = socket.last("page:join");
    vi.advanceTimersByTime(JOIN_ANSWER_MS);
    const second = socket.last("page:join");
    vi.advanceTimersByTime(JOIN_ANSWER_MS);
    const third = socket.last("page:join");
    vi.advanceTimersByTime(JOIN_ANSWER_MS);
    const fourth = socket.last("page:join");
    first.ack?.(joinAck(server));
    const asked = socket.of("page:join").length;
    second.ack?.(joinAck(server));
    third.ack?.({ ok: false, reason: "rate_limited" });
    expect(socket.of("page:join")).toHaveLength(asked);
    expect(provider.getState()).toMatchObject({ phase: "live", save: "saved" });
    fourth.ack?.({ ok: false });
    expect(socket.of("page:join")).toHaveLength(asked + 1);
    // The re-join is what decides: refused, the page leaves live editing as for any refused join.
    socket.last("page:join").ack?.({ ok: false });
    expect(provider.getState().phase).toBe("refused");
    provider.destroy();
  });

  it("I2: a provider released and taken up again at once keeps the listeners its editor had", () => {
    const provider = make();
    const notices: string[] = [];
    const lost: string[][] = [];
    const peers: number[] = [];
    provider.onNotice((n) => notices.push(n.kind));
    provider.onLostText((texts) => lost.push(texts));
    provider.onPeers((list) => peers.push(list.length));
    void provider.connect();
    const server = serverDoc();
    joinOk(socket, server);
    typeLocally(provider, " unsent");
    // The person's name changed: the hook releases the provider and takes the same one up again in one pass.
    provider.release();
    provider.resume({ ...USER, name: "Amal H." });
    socket.serve("page:notice", { pageId: PAGE, blockId: "b1", kind: "replaced", actorName: "A tool" });
    expect(notices).toEqual(["replaced"]);
    // Another person deletes the block the unsent text is in: the person is told what was not saved.
    const other = new Y.Doc();
    Y.applyUpdate(other, Y.encodeStateAsUpdate(server));
    const before = Y.encodeStateVector(other);
    other.getXmlFragment("default").delete(0, 1);
    socket.serve("page:update", { pageId: PAGE, update: Y.encodeStateAsUpdate(other, before) });
    expect(lost).toEqual([[" unsent"]]);
    peerArrives(socket, { id: "user-2", name: "Basil", color: "#34D399" });
    expect(peers).toEqual([1]);
    expect(states.length).toBeGreaterThan(0);
    const seen = states.length;
    socket.drop();
    expect(states.length).toBeGreaterThan(seen);
    provider.destroy();
  });

  it("I3: what the server now answers while it cannot decide a re-check (forbidden, then retry) keeps the document and the text, and sends it once decided", () => {
    const provider = make();
    void provider.connect();
    const server = serverDoc();
    joinOk(socket, server);
    typeLocally(provider, " typed while the database was slow");
    // The re-check behind this update timed out: the update is refused, nothing is said about the page.
    socket.last("page:update").ack?.({ ok: false, reason: "forbidden" });
    // The tab asks to join again; the server cannot decide that either, for a while.
    for (let i = 0; i < 5; i++) {
      socket.last("page:join").ack?.({ ok: false, retry: true });
      vi.advanceTimersByTime(JOIN_RETRY_MS);
    }
    expect(states.map((s) => s.phase).filter((phase) => phase === "gone" || phase === "refused")).toEqual([]);
    expect(provider.getState()).toMatchObject({ synced: true, save: "offline", message: "reconnecting" });
    expect(textOf(provider.doc)).toContain("hello typed while the database was slow");
    expect(provider.hasUnconfirmedChanges()).toBe(true);
    joinOk(socket, server);
    const sent = socket.last("page:update");
    Y.applyUpdate(server, sent.payload["update"] as Uint8Array);
    ackUpdate(socket, sent);
    expect(textOf(server)).toContain("hello typed while the database was slow");
    expect(provider.getState()).toMatchObject({ phase: "live", canEdit: true, save: "saved" });
    provider.destroy();
  });
});
