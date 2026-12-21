import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, act } from "@testing-library/react";
import { createElement } from "react";
import { useSocketEvent, createSocket, disconnectSocket } from "../socket";
import { setSocketConnected } from "../socket-store";

const on = vi.fn();
const off = vi.fn();
const fakeSocket = { on, off, disconnect: vi.fn(), connected: false };

// createSocket() calls io(...) — return our fake so the module singleton is set
// without opening a real connection.
vi.mock("socket.io-client", () => ({
  io: () => fakeSocket,
}));

function Probe() {
  useSocketEvent("task:created", () => {});
  return null;
}

describe("useSocketEvent re-bind on socket-ready", () => {
  beforeEach(() => {
    on.mockClear();
    off.mockClear();
    disconnectSocket();
    setSocketConnected(false);
  });

  it("binds after the socket becomes ready, not only at mount", () => {
    // Mount BEFORE the socket exists — mirrors a hard refresh straight into a
    // diagram where the async socket hasn't connected yet.
    render(createElement(Probe));
    expect(on).not.toHaveBeenCalledWith("task:created", expect.any(Function));

    // The socket connects: create the instance and flip the ready signal, as
    // useSocketConnection does.
    act(() => {
      createSocket(async () => "tok", "ws-1");
      setSocketConnected(true);
    });

    expect(on).toHaveBeenCalledWith("task:created", expect.any(Function));
  });
});
