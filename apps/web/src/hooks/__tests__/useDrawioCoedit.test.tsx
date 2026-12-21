import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, cleanup, act } from "@testing-library/react";
import { useDrawioCoedit } from "../useDrawioCoedit";
import { setSocketConnected } from "../../lib/socket-store";
import type { DrawioPatchMessage } from "../../lib/drawio-patch";

type Handler = (...args: unknown[]) => void;

const emit = vi.fn();
const listeners: Record<string, Handler[]> = {};

function emitInbound(event: string, payload: unknown) {
  act(() => {
    for (const handler of listeners[event] ?? []) handler(payload);
  });
}

const fakeSocket = {
  emit: (...args: unknown[]) => emit(...args),
  on: (event: string, handler: Handler) => {
    listeners[event] = listeners[event] ?? [];
    listeners[event].push(handler);
  },
  off: (event: string, handler: Handler) => {
    listeners[event] = (listeners[event] ?? []).filter((h) => h !== handler);
  },
};

let getSocketReturn: typeof fakeSocket | null = fakeSocket;
vi.mock("../../lib/socket", () => ({ getSocket: () => getSocketReturn }));

function Probe({ onReady }: { onReady: (api: ReturnType<typeof useDrawioCoedit>) => void }) {
  onReady(useDrawioCoedit("wb1"));
  return null;
}

function patchMsg(over: Partial<DrawioPatchMessage>): DrawioPatchMessage {
  return { whiteboardId: "wb1", actorId: "other", patch: { u: [] }, checksum: "c", seq: 1, ...over };
}

describe("useDrawioCoedit", () => {
  beforeEach(() => {
    emit.mockClear();
    for (const k of Object.keys(listeners)) delete listeners[k];
    getSocketReturn = fakeSocket;
    setSocketConnected(false);
  });

  afterEach(() => cleanup());

  const open = () => {
    const current: { api: ReturnType<typeof useDrawioCoedit> | null } = { api: null };
    render(<Probe onReady={(api) => { current.api = api; }} />);
    return () => current.api!;
  };
  const sent = () => emit.mock.calls.filter(([event]) => event === "whiteboard:drawio_patch").map(([, message]) => message as Record<string, unknown>);

  it("numbers its changes, names itself, and a save names the last one", () => {
    const api = open();
    act(() => api().sendPatch({ patch: "p1", checksum: "x" }));
    // The same checksum again: put back what someone else had changed. The others need it.
    act(() => api().sendPatch({ patch: "p2", checksum: "x" }));
    expect(sent().map(({ patch, seq }) => [patch, seq])).toEqual([["p1", 1], ["p2", 2]]);
    expect(api().sentMark()).toEqual({ id: sent()[0]?.["clientId"], seq: 2 });
    expect(api().sentMark().id).toMatch(/.{10,}/);
  });

  it("a change made without a connection counts, so that the others notice it is missing", () => {
    getSocketReturn = null;
    const api = open();
    act(() => api().sendPatch({ patch: "p1", checksum: "" }));
    expect(api().sentMark().seq).toBe(1);
  });

  it("hands the others' changes to this diagram on, each once", () => {
    const api = open();
    const applied: unknown[] = [];
    act(() => api().onRemotePatch((patch) => applied.push(patch)));
    emitInbound("whiteboard:drawio_patch", patchMsg({ clientId: "tab", seq: 1, patch: "a" }));
    emitInbound("whiteboard:drawio_patch", patchMsg({ clientId: "tab", seq: 1, patch: "a" }));
    emitInbound("whiteboard:drawio_patch", patchMsg({ clientId: "tab", seq: 1, patch: "b", whiteboardId: "wb2" }));
    expect(applied).toEqual(["a"]);
    expect(api().haveAllOf({ id: "tab", seq: 1 })).toBe(true);
    expect(api().haveAllOf({ id: "tab", seq: 2 })).toBe(false);
  });

  it("says when an assistant wrote the diagram anew, and leaves the other tabs' troubles to them", () => {
    const api = open();
    const replaced = vi.fn();
    act(() => api().onReplaced(replaced));
    emitInbound("whiteboard:drawio_resync", { whiteboardId: "wb1", reason: "checksum_mismatch" });
    expect(replaced).not.toHaveBeenCalled();
    emitInbound("whiteboard:drawio_resync", { whiteboardId: "wb1", reason: "mcp_edit" });
    expect(replaced).toHaveBeenCalledTimes(1);
  });

  it("only a canvas that refuses three changes in a row goes back to one editor at a time", () => {
    const api = open();
    const answers = (oks: boolean[]) => oks.map((ok) => { let lacks = false; act(() => { lacks = api().patchAnswered(ok); }); return lacks; });
    expect(answers([false, false, true, false, false])).toEqual([true, true, false, true, true]);
    expect(api().isDegraded).toBe(false);
    answers([false]);
    expect(api().isDegraded).toBe(true);
    act(() => api().markResynced());
    expect(api().isDegraded).toBe(false);
  });

  it("hears the others also when the connection comes after the page", () => {
    getSocketReturn = null;
    const api = open();
    const applied: unknown[] = [];
    act(() => api().onRemotePatch((patch) => applied.push(patch)));
    act(() => {
      getSocketReturn = fakeSocket;
      setSocketConnected(true);
    });
    emitInbound("whiteboard:drawio_patch", patchMsg({ seq: 1, patch: "late" }));
    expect(applied).toEqual(["late"]);
  });
});
