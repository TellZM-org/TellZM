import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup, act } from "@testing-library/react";
import { useWhiteboardRoom } from "../useWhiteboardRoom";
import { setSocketConnected } from "../../lib/socket-store";
import { colorForUser, type PresenceUser } from "../../lib/whiteboard-presence";

type Handler = (...args: unknown[]) => void;

const emit = vi.fn();
const listeners: Record<string, Handler[]> = {};

function emitInbound(event: string, payload: unknown) {
  act(() => {
    for (const handler of listeners[event] ?? []) {
      handler(payload);
    }
  });
}

const fakeSocket = {
  connected: true,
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

vi.mock("../../lib/socket", () => ({
  getSocket: () => getSocketReturn,
}));

vi.mock("@edition/auth", () => ({
  useUser: () => ({
    isLoaded: true,
    isSignedIn: true,
    user: { id: "u1", firstName: "Adam", fullName: "Adam Ahmed", email: null, imageUrl: null },
  }),
}));

function Probe({
  whiteboardId,
  onReady,
}: {
  whiteboardId: string | null;
  onReady: (api: ReturnType<typeof useWhiteboardRoom>) => void;
}) {
  const api = useWhiteboardRoom(whiteboardId);
  onReady(api);
  return (
    <div data-testid="others">
      {Object.keys(api.others).join(",")}
    </div>
  );
}

describe("useWhiteboardRoom", () => {
  beforeEach(() => {
    emit.mockClear();
    for (const key of Object.keys(listeners)) delete listeners[key];
    getSocketReturn = fakeSocket;
    setSocketConnected(false);
    vi.useFakeTimers();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("joins the room on mount", () => {
    render(<Probe whiteboardId="wb1" onReady={() => {}} />);
    expect(emit).toHaveBeenCalledWith("whiteboard:join", { whiteboardId: "wb1" });
  });

  it("joins again after a reconnect: the server forgets the room with the connection", () => {
    const view = render(<Probe whiteboardId="wb1" onReady={() => {}} />);
    emit.mockClear();
    for (const handler of listeners["connect"] ?? []) handler(undefined);
    expect(emit.mock.calls.map(([event]) => event)).toEqual(["whiteboard:join", "whiteboard:presence"]);
    view.unmount();
    expect(listeners["connect"]).toEqual([]);
  });

  it("does not join when whiteboardId is null", () => {
    render(<Probe whiteboardId={null} onReady={() => {}} />);
    expect(emit).not.toHaveBeenCalledWith("whiteboard:join", expect.anything());
  });

  it("emits an initial presence ping at {x:0,y:0} with the user's identity on join", () => {
    render(<Probe whiteboardId="wb1" onReady={() => {}} />);

    expect(emit).toHaveBeenCalledWith("whiteboard:presence", {
      whiteboardId: "wb1",
      x: 0,
      y: 0,
      selectedIds: [],
      name: "Adam",
      color: expect.any(String),
    });
  });

  it("re-emits the last sent presence when a whiteboard:presence_request arrives", () => {
    render(<Probe whiteboardId="wb1" onReady={() => {}} />);
    // Mount already sent the initial {x:0,y:0} ping — that's the "last
    // presence" a presence_request should replay.
    emit.mockClear();

    emitInbound("whiteboard:presence_request", { whiteboardId: "wb1" });

    expect(emit).toHaveBeenCalledWith("whiteboard:presence", {
      whiteboardId: "wb1",
      x: 0,
      y: 0,
      selectedIds: [],
      name: "Adam",
      color: expect.any(String),
    });
  });

  it("ignores a whiteboard:presence_request for a different whiteboard", () => {
    render(<Probe whiteboardId="wb1" onReady={() => {}} />);
    emit.mockClear();

    emitInbound("whiteboard:presence_request", { whiteboardId: "wb-other" });

    expect(emit).not.toHaveBeenCalled();
  });

  it("adds another user's presence to others on an inbound whiteboard:presence event", () => {
    render(<Probe whiteboardId="wb1" onReady={() => {}} />);

    const inbound: PresenceUser & { whiteboardId: string } = {
      whiteboardId: "wb1",
      userId: "u2",
      name: "Sam",
      color: "#34D399",
      x: 10,
      y: 20,
      selectedIds: [],
      lastSeen: Date.now(),
    };
    emitInbound("whiteboard:presence", inbound);

    expect(screen.getByTestId("others").textContent).toBe("u2");
  });

  it("defaults a missing inbound color via colorForUser", () => {
    let api: ReturnType<typeof useWhiteboardRoom> | undefined;
    render(
      <Probe
        whiteboardId="wb1"
        onReady={(a) => {
          api = a;
        }}
      />,
    );

    emitInbound("whiteboard:presence", {
      whiteboardId: "wb1",
      userId: "u2",
      name: "Sam",
      // color intentionally omitted — PresenceUser.color is required (string,
      // non-optional), so an inbound event missing it must not propagate
      // `undefined` into state.
      x: 10,
      y: 20,
      selectedIds: [],
      lastSeen: Date.now(),
    });

    expect(api?.others["u2"]?.color).toBe(colorForUser("u2"));
  });

  it("ignores inbound presence for a different whiteboard", () => {
    render(<Probe whiteboardId="wb1" onReady={() => {}} />);

    emitInbound("whiteboard:presence", {
      whiteboardId: "wb-other",
      userId: "u3",
      name: "Other",
      color: "#60A5FA",
      x: 0,
      y: 0,
      selectedIds: [],
      lastSeen: Date.now(),
    });

    expect(screen.getByTestId("others").textContent).toBe("");
  });

  it("removes a user from others on whiteboard:presence_left", () => {
    render(<Probe whiteboardId="wb1" onReady={() => {}} />);

    emitInbound("whiteboard:presence", {
      whiteboardId: "wb1",
      userId: "u2",
      name: "Sam",
      color: "#34D399",
      x: 10,
      y: 20,
      selectedIds: [],
      lastSeen: Date.now(),
    });
    expect(screen.getByTestId("others").textContent).toBe("u2");

    emitInbound("whiteboard:presence_left", { whiteboardId: "wb1", userId: "u2" });
    expect(screen.getByTestId("others").textContent).toBe("");
  });

  it("sweeps stale presence entries after the TTL elapses", () => {
    render(<Probe whiteboardId="wb1" onReady={() => {}} />);

    emitInbound("whiteboard:presence", {
      whiteboardId: "wb1",
      userId: "u2",
      name: "Sam",
      color: "#34D399",
      x: 10,
      y: 20,
      selectedIds: [],
      lastSeen: Date.now(),
    });
    expect(screen.getByTestId("others").textContent).toBe("u2");

    // TTL is 60s and the sweep runs every 15s, so the entry is only evicted
    // on the first sweep tick whose cutoff strictly exceeds lastSeen — i.e.
    // just past the 75s mark (60s TTL + one more 15s sweep interval).
    act(() => {
      vi.advanceTimersByTime(75_001);
    });

    expect(screen.getByTestId("others").textContent).toBe("");
  });

  it("emits whiteboard:leave on unmount", () => {
    const { unmount } = render(<Probe whiteboardId="wb1" onReady={() => {}} />);
    emit.mockClear();
    unmount();
    expect(emit).toHaveBeenCalledWith("whiteboard:leave", { whiteboardId: "wb1" });
  });

  it("sendPresence emits a throttled whiteboard:presence with the local user's identity", () => {
    let api: ReturnType<typeof useWhiteboardRoom> | undefined;
    render(
      <Probe
        whiteboardId="wb1"
        onReady={(a) => {
          api = a;
        }}
      />,
    );
    emit.mockClear();

    api!.sendPresence({ x: 1, y: 2, selectedIds: ["a"] });

    expect(emit).toHaveBeenCalledTimes(1);
    expect(emit).toHaveBeenCalledWith("whiteboard:presence", {
      whiteboardId: "wb1",
      x: 1,
      y: 2,
      selectedIds: ["a"],
      name: "Adam",
      color: expect.any(String),
    });
  });

  it("throttles rapid sendPresence calls to ~20 Hz", () => {
    let api: ReturnType<typeof useWhiteboardRoom> | undefined;
    render(
      <Probe
        whiteboardId="wb1"
        onReady={(a) => {
          api = a;
        }}
      />,
    );
    emit.mockClear();

    api!.sendPresence({ x: 1, y: 1 });
    api!.sendPresence({ x: 2, y: 2 });
    api!.sendPresence({ x: 3, y: 3 });
    expect(emit).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(60);
    api!.sendPresence({ x: 4, y: 4 });
    expect(emit).toHaveBeenCalledTimes(2);
    expect(emit).toHaveBeenLastCalledWith(
      "whiteboard:presence",
      expect.objectContaining({ x: 4, y: 4 }),
    );
  });

  it("does not emit when the socket is unavailable", () => {
    getSocketReturn = null;
    render(<Probe whiteboardId="wb1" onReady={() => {}} />);
    expect(emit).not.toHaveBeenCalled();
  });

  it("joins the room when the socket connects AFTER mount (re-bind fix: hard refresh / deep-link)", () => {
    // The component mounts before the async socket exists — getSocket() is
    // null, so the join effect returns early and (without the re-bind fix)
    // would never run again.
    getSocketReturn = null;
    render(<Probe whiteboardId="wb1" onReady={() => {}} />);
    expect(emit).not.toHaveBeenCalledWith("whiteboard:join", { whiteboardId: "wb1" });

    // The socket connects: the instance appears and the global ready signal
    // flips, so the join/presence effect re-runs and binds.
    act(() => {
      getSocketReturn = fakeSocket;
      setSocketConnected(true);
    });

    expect(emit).toHaveBeenCalledWith("whiteboard:join", { whiteboardId: "wb1" });
  });
});
