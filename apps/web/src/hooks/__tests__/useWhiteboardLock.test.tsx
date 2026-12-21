import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, cleanup, act } from "@testing-library/react";
import { useWhiteboardLock } from "../useWhiteboardLock";
import { setSocketConnected } from "../../lib/socket-store";

type Handler = (...args: unknown[]) => void;
type Ack = (response: { granted: boolean; state: { whiteboardId: string; holderUserId: string | null; holderName?: string | null; expiresAt?: number } }) => void;

const emit = vi.fn<(...args: unknown[]) => void>();
const listeners: Record<string, Handler[]> = {};

// The next ack response the fake socket's emit() will hand back to the
// caller-supplied ack callback, when one is set. Individual tests set this
// right before calling acquire()/takeover() to control granted/state.
let nextAck: Parameters<Ack>[0] | null = null;

function emitInbound(event: string, payload: unknown) {
  act(() => {
    for (const handler of listeners[event] ?? []) {
      handler(payload);
    }
  });
}

const fakeSocket = {
  // Rest-args + explicit forwarding (rather than named `(event, data, ack)`
  // params) so a 2-arg call (lock_heartbeat/lock_release, no ack) is recorded
  // on the `emit` mock as exactly 2 args — a named third `ack` parameter
  // would forward an explicit `undefined` and break toHaveBeenCalledWith's
  // exact-arity comparison.
  emit: (...args: unknown[]) => {
    emit(...args);
    const maybeAck = args[args.length - 1];
    if (typeof maybeAck === "function" && nextAck) {
      (maybeAck as Ack)(nextAck);
    }
  },
  on: (event: string, handler: Handler) => {
    listeners[event] = listeners[event] ?? [];
    listeners[event].push(handler);
  },
  off: (event: string, handler: Handler) => {
    listeners[event] = (listeners[event] ?? []).filter((h) => h !== handler);
  },
};

let getSocketReturn: typeof fakeSocket | null = fakeSocket;

vi.mock("../../lib/socket", () => ({
  getSocket: () => getSocketReturn,
}));

function Probe({
  whiteboardId,
  enabled,
  name,
  onReady,
}: {
  whiteboardId: string | null;
  enabled: boolean;
  name: string | null;
  onReady: (api: ReturnType<typeof useWhiteboardLock>) => void;
}) {
  const api = useWhiteboardLock(whiteboardId, { enabled, name });
  onReady(api);
  return <div data-testid="holder">{api.holderUserId ?? ""}</div>;
}

const LOCK_HEARTBEAT_MS = 10_000;

describe("useWhiteboardLock", () => {
  beforeEach(() => {
    emit.mockClear();
    for (const key of Object.keys(listeners)) delete listeners[key];
    getSocketReturn = fakeSocket;
    nextAck = null;
    setSocketConnected(false);
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("does not emit anything on mount by itself", () => {
    render(<Probe whiteboardId="wb1" enabled name="Adam" onReady={() => {}} />);
    expect(emit).not.toHaveBeenCalled();
  });

  it("acquire() emits whiteboard:lock_request with the whiteboardId and name", () => {
    let api: ReturnType<typeof useWhiteboardLock> | undefined;
    render(
      <Probe
        whiteboardId="wb1"
        enabled
        name="Adam"
        onReady={(a) => {
          api = a;
        }}
      />,
    );

    act(() => {
      api!.acquire();
    });

    expect(emit).toHaveBeenCalledWith(
      "whiteboard:lock_request",
      { whiteboardId: "wb1", name: "Adam" },
      expect.any(Function),
    );
  });

  it("sets isHolder true on an ack with granted: true and starts heartbeating", () => {
    let api: ReturnType<typeof useWhiteboardLock> | undefined;
    render(
      <Probe
        whiteboardId="wb1"
        enabled
        name="Adam"
        onReady={(a) => {
          api = a;
        }}
      />,
    );

    nextAck = {
      granted: true,
      state: { whiteboardId: "wb1", holderUserId: "me", holderName: "Adam" },
    };
    act(() => {
      api!.acquire();
    });

    expect(api!.isHolder).toBe(true);

    emit.mockClear();
    act(() => {
      vi.advanceTimersByTime(LOCK_HEARTBEAT_MS);
    });

    expect(emit).toHaveBeenCalledWith("whiteboard:lock_heartbeat", { whiteboardId: "wb1" });
  });

  it("leaves isHolder false when the ack has granted: false", () => {
    let api: ReturnType<typeof useWhiteboardLock> | undefined;
    render(
      <Probe
        whiteboardId="wb1"
        enabled
        name="Adam"
        onReady={(a) => {
          api = a;
        }}
      />,
    );

    nextAck = {
      granted: false,
      state: { whiteboardId: "wb1", holderUserId: "other" },
    };
    act(() => {
      api!.acquire();
    });

    expect(api!.isHolder).toBe(false);

    // No heartbeat should fire since we never became the holder.
    emit.mockClear();
    act(() => {
      vi.advanceTimersByTime(LOCK_HEARTBEAT_MS * 2);
    });
    expect(emit).not.toHaveBeenCalledWith("whiteboard:lock_heartbeat", expect.anything());
  });

  it("a denied ack adopts the real holder from ack.state so the take-over banner can render (regression: opening a board someone else holds)", () => {
    // Root cause under test: on open, useWhiteboardRoom's `whiteboard:join`
    // fires before the acquire-on-open effect's `lock_request`, so the
    // server's targeted `lock_state {holderUserId: other}` can arrive and
    // be suppressed by the pendingRef guard (see the earlier "suppresses a
    // lock_state broadcast" test) before the denied ack lands. If the ack
    // handler's `else` branch only called clearHolding() without adopting
    // ack.state, holderUserId/holderName would stay stuck at null — hiding
    // the "<holder> is editing / Take over" banner (DrawioEditor gates it
    // on `holderUserId` truthy) and showing the dead "Start editing"
    // button instead, which just gets denied again. The fix: the ack
    // handler adopts `ack.state` for display fields on BOTH branches.
    let api: ReturnType<typeof useWhiteboardLock> | undefined;
    render(
      <Probe
        whiteboardId="wb1"
        enabled
        name="Adam"
        onReady={(a) => {
          api = a;
        }}
      />,
    );

    nextAck = {
      granted: false,
      state: {
        whiteboardId: "wb1",
        holderUserId: "other",
        holderName: "Other",
        expiresAt: Date.now() + 30_000,
      },
    };
    act(() => {
      api!.acquire();
    });

    expect(api!.holderUserId).toBe("other");
    expect(api!.holderName).toBe("Other");
    expect(api!.isHolder).toBe(false);
  });

  it("an inbound lock_state naming someone else flips isHolder false and stops heartbeats", () => {
    let api: ReturnType<typeof useWhiteboardLock> | undefined;
    render(
      <Probe
        whiteboardId="wb1"
        enabled
        name="Adam"
        onReady={(a) => {
          api = a;
        }}
      />,
    );

    nextAck = {
      granted: true,
      state: { whiteboardId: "wb1", holderUserId: "me", holderName: "Adam" },
    };
    act(() => {
      api!.acquire();
    });
    expect(api!.isHolder).toBe(true);

    emitInbound("whiteboard:lock_state", {
      whiteboardId: "wb1",
      holderUserId: "other",
      holderName: "Sam",
    });

    expect(api!.isHolder).toBe(false);

    emit.mockClear();
    act(() => {
      vi.advanceTimersByTime(LOCK_HEARTBEAT_MS * 2);
    });
    expect(emit).not.toHaveBeenCalledWith("whiteboard:lock_heartbeat", expect.anything());
  });

  it("an inbound lock_state with holderUserId null (freed) flips isHolder false", () => {
    let api: ReturnType<typeof useWhiteboardLock> | undefined;
    render(
      <Probe
        whiteboardId="wb1"
        enabled
        name="Adam"
        onReady={(a) => {
          api = a;
        }}
      />,
    );

    nextAck = {
      granted: true,
      state: { whiteboardId: "wb1", holderUserId: "me", holderName: "Adam" },
    };
    act(() => {
      api!.acquire();
    });
    expect(api!.isHolder).toBe(true);

    emitInbound("whiteboard:lock_state", { whiteboardId: "wb1", holderUserId: null });

    expect(api!.isHolder).toBe(false);
  });

  it("an inbound lock_state naming the same granted holder leaves isHolder unchanged", () => {
    let api: ReturnType<typeof useWhiteboardLock> | undefined;
    render(
      <Probe
        whiteboardId="wb1"
        enabled
        name="Adam"
        onReady={(a) => {
          api = a;
        }}
      />,
    );

    nextAck = {
      granted: true,
      state: { whiteboardId: "wb1", holderUserId: "me", holderName: "Adam" },
    };
    act(() => {
      api!.acquire();
    });
    expect(api!.isHolder).toBe(true);

    emitInbound("whiteboard:lock_state", {
      whiteboardId: "wb1",
      holderUserId: "me",
      holderName: "Adam",
    });

    expect(api!.isHolder).toBe(true);
  });

  it("tracks holderUserId/holderName from inbound lock_state for display, filtered to this board", () => {
    let api: ReturnType<typeof useWhiteboardLock> | undefined;
    render(
      <Probe
        whiteboardId="wb1"
        enabled
        name="Adam"
        onReady={(a) => {
          api = a;
        }}
      />,
    );

    emitInbound("whiteboard:lock_state", {
      whiteboardId: "wb-other",
      holderUserId: "someone-else",
      holderName: "Not Us",
    });
    expect(api!.holderUserId).toBeNull();

    emitInbound("whiteboard:lock_state", {
      whiteboardId: "wb1",
      holderUserId: "u2",
      holderName: "Sam",
    });

    expect(api!.holderUserId).toBe("u2");
    expect(api!.holderName).toBe("Sam");
  });

  it("takeover() emits whiteboard:lock_takeover and sets isHolder on granted ack", () => {
    let api: ReturnType<typeof useWhiteboardLock> | undefined;
    render(
      <Probe
        whiteboardId="wb1"
        enabled
        name="Adam"
        onReady={(a) => {
          api = a;
        }}
      />,
    );

    nextAck = {
      granted: true,
      state: { whiteboardId: "wb1", holderUserId: "me", holderName: "Adam" },
    };
    act(() => {
      api!.takeover();
    });

    expect(emit).toHaveBeenCalledWith(
      "whiteboard:lock_takeover",
      { whiteboardId: "wb1", name: "Adam" },
      expect.any(Function),
    );
    expect(api!.isHolder).toBe(true);
  });

  it("release() emits whiteboard:lock_release and clears isHolder + stops heartbeat", () => {
    let api: ReturnType<typeof useWhiteboardLock> | undefined;
    render(
      <Probe
        whiteboardId="wb1"
        enabled
        name="Adam"
        onReady={(a) => {
          api = a;
        }}
      />,
    );

    nextAck = {
      granted: true,
      state: { whiteboardId: "wb1", holderUserId: "me", holderName: "Adam" },
    };
    act(() => {
      api!.acquire();
    });
    expect(api!.isHolder).toBe(true);

    emit.mockClear();
    act(() => {
      api!.release();
    });

    expect(emit).toHaveBeenCalledWith("whiteboard:lock_release", { whiteboardId: "wb1" });
    expect(api!.isHolder).toBe(false);

    emit.mockClear();
    act(() => {
      vi.advanceTimersByTime(LOCK_HEARTBEAT_MS * 2);
    });
    expect(emit).not.toHaveBeenCalledWith("whiteboard:lock_heartbeat", expect.anything());
  });

  it("releases and stops heartbeat on unmount", () => {
    let api: ReturnType<typeof useWhiteboardLock> | undefined;
    const { unmount } = render(
      <Probe
        whiteboardId="wb1"
        enabled
        name="Adam"
        onReady={(a) => {
          api = a;
        }}
      />,
    );

    nextAck = {
      granted: true,
      state: { whiteboardId: "wb1", holderUserId: "me", holderName: "Adam" },
    };
    act(() => {
      api!.acquire();
    });
    expect(api!.isHolder).toBe(true);

    emit.mockClear();
    unmount();

    expect(emit).toHaveBeenCalledWith("whiteboard:lock_release", { whiteboardId: "wb1" });

    emit.mockClear();
    act(() => {
      vi.advanceTimersByTime(LOCK_HEARTBEAT_MS * 2);
    });
    expect(emit).not.toHaveBeenCalled();
  });

  it("releases the previous board's lock and re-inits when whiteboardId changes", () => {
    let api: ReturnType<typeof useWhiteboardLock> | undefined;
    const { rerender } = render(
      <Probe
        whiteboardId="wb1"
        enabled
        name="Adam"
        onReady={(a) => {
          api = a;
        }}
      />,
    );

    nextAck = {
      granted: true,
      state: { whiteboardId: "wb1", holderUserId: "me", holderName: "Adam" },
    };
    act(() => {
      api!.acquire();
    });
    expect(api!.isHolder).toBe(true);

    emit.mockClear();
    rerender(
      <Probe
        whiteboardId="wb2"
        enabled
        name="Adam"
        onReady={(a) => {
          api = a;
        }}
      />,
    );

    expect(emit).toHaveBeenCalledWith("whiteboard:lock_release", { whiteboardId: "wb1" });
    expect(api!.isHolder).toBe(false);
  });

  it("is inert when enabled is false: acquire/takeover do not emit and isHolder stays false", () => {
    let api: ReturnType<typeof useWhiteboardLock> | undefined;
    render(
      <Probe
        whiteboardId="wb1"
        enabled={false}
        name="Adam"
        onReady={(a) => {
          api = a;
        }}
      />,
    );

    nextAck = {
      granted: true,
      state: { whiteboardId: "wb1", holderUserId: "me", holderName: "Adam" },
    };
    act(() => {
      api!.acquire();
    });
    expect(emit).not.toHaveBeenCalled();
    expect(api!.isHolder).toBe(false);

    act(() => {
      api!.takeover();
    });
    expect(emit).not.toHaveBeenCalled();
    expect(api!.isHolder).toBe(false);

    act(() => {
      api!.release();
    });
    expect(emit).not.toHaveBeenCalled();
  });

  it("releases and stops heartbeating when enabled flips from true to false", () => {
    let api: ReturnType<typeof useWhiteboardLock> | undefined;
    const { rerender } = render(
      <Probe
        whiteboardId="wb1"
        enabled
        name="Adam"
        onReady={(a) => {
          api = a;
        }}
      />,
    );

    nextAck = {
      granted: true,
      state: { whiteboardId: "wb1", holderUserId: "me", holderName: "Adam" },
    };
    act(() => {
      api!.acquire();
    });
    expect(api!.isHolder).toBe(true);

    emit.mockClear();
    rerender(
      <Probe
        whiteboardId="wb1"
        enabled={false}
        name="Adam"
        onReady={(a) => {
          api = a;
        }}
      />,
    );

    expect(emit).toHaveBeenCalledWith("whiteboard:lock_release", { whiteboardId: "wb1" });
    expect(api!.isHolder).toBe(false);

    emit.mockClear();
    act(() => {
      vi.advanceTimersByTime(LOCK_HEARTBEAT_MS * 2);
    });
    expect(emit).not.toHaveBeenCalled();
  });

  it("is inert when the socket is unavailable", () => {
    getSocketReturn = null;
    let api: ReturnType<typeof useWhiteboardLock> | undefined;
    render(
      <Probe
        whiteboardId="wb1"
        enabled
        name="Adam"
        onReady={(a) => {
          api = a;
        }}
      />,
    );

    act(() => {
      api!.acquire();
    });
    expect(emit).not.toHaveBeenCalled();
    expect(api!.isHolder).toBe(false);
  });

  it("suppresses a lock_state broadcast that arrives before our own request's ack, avoiding an isHolder flicker (real server order: room broadcast THEN ack)", () => {
    // The server (apps/api/src/plugins/socket.plugin.ts) does
    // `io.to(room).emit("whiteboard:lock_state", ...)` and only THEN calls
    // the ack callback, in the same synchronous handler. Because io.to()
    // includes the requesting socket itself (already a room member), this
    // client receives the "lock_state" message before its own ack — as two
    // separate socket.io messages, i.e. two separate ticks, not one
    // synchronous call. This test drives the fake socket in that exact
    // order to reproduce it: it does NOT let `emit` auto-invoke the ack
    // (nextAck stays null); instead it captures the ack callback the hook
    // passed to `socket.emit`, delivers the inbound broadcast first via its
    // own `act()`, and only then invokes the captured ack in a second,
    // separate `act()` — matching the two-message reality.
    let api: ReturnType<typeof useWhiteboardLock> | undefined;
    let tracking = false;
    const isHolderSnapshots: boolean[] = [];
    render(
      <Probe
        whiteboardId="wb1"
        enabled
        name="Adam"
        onReady={(a) => {
          api = a;
          if (tracking) isHolderSnapshots.push(a.isHolder);
        }}
      />,
    );

    nextAck = null;
    act(() => {
      api!.acquire();
    });
    tracking = true;

    const requestCall = emit.mock.calls.find((args) => args[0] === "whiteboard:lock_request");
    const ackFn = requestCall?.[2] as Ack | undefined;
    expect(typeof ackFn).toBe("function");

    // 1) The room broadcast arrives first, naming THIS client as the new
    // holder, before our own ack has run.
    emitInbound("whiteboard:lock_state", {
      whiteboardId: "wb1",
      holderUserId: "me",
      holderName: "Adam",
    });

    // 2) THEN our ack lands, granting the lock, in a separate tick.
    act(() => {
      ackFn!({
        granted: true,
        state: { whiteboardId: "wb1", holderUserId: "me", holderName: "Adam" },
      });
    });

    expect(api!.isHolder).toBe(true);
    // The discriminating assertion: without the pendingRef guard, step 1
    // forces a render (holderUserId/holderName change from null) in which
    // isHolder reads false — a real, observable flicker a UI banner would
    // read as "someone else grabbed the lock." With the guard, step 1 is a
    // no-op (pendingRef.current is true), so isHolder goes straight to
    // true with no intervening false.
    expect(isHolderSnapshots).not.toContain(false);

    // Heartbeat fires correctly off the ack.
    emit.mockClear();
    act(() => {
      vi.advanceTimersByTime(LOCK_HEARTBEAT_MS);
    });
    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith("whiteboard:lock_heartbeat", { whiteboardId: "wb1" });
  });

  it("subscribes to lock_state when the socket connects AFTER mount (re-bind fix: hard refresh / deep-link)", () => {
    // Mount before the socket exists: the effect returns early, so no
    // lock_state listener is registered and an inbound broadcast is ignored.
    getSocketReturn = null;
    let api: ReturnType<typeof useWhiteboardLock> | undefined;
    render(
      <Probe
        whiteboardId="wb1"
        enabled
        name="Adam"
        onReady={(a) => {
          api = a;
        }}
      />,
    );

    emitInbound("whiteboard:lock_state", {
      whiteboardId: "wb1",
      holderUserId: "u2",
      holderName: "Sam",
    });
    expect(api!.holderUserId).toBeNull();

    // The socket connects: the effect re-runs and subscribes.
    act(() => {
      getSocketReturn = fakeSocket;
      setSocketConnected(true);
    });

    emitInbound("whiteboard:lock_state", {
      whiteboardId: "wb1",
      holderUserId: "u2",
      holderName: "Sam",
    });
    expect(api!.holderUserId).toBe("u2");
    expect(api!.holderName).toBe("Sam");
  });

  it("does not emit or subscribe when whiteboardId is null", () => {
    let api: ReturnType<typeof useWhiteboardLock> | undefined;
    render(
      <Probe
        whiteboardId={null}
        enabled
        name="Adam"
        onReady={(a) => {
          api = a;
        }}
      />,
    );

    act(() => {
      api!.acquire();
    });
    expect(emit).not.toHaveBeenCalled();
    expect(api!.isHolder).toBe(false);
  });
});
