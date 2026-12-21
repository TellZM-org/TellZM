/**
 * The realtime slot (spec 080, T020): services and workers get the socket
 * service lazily, and get nothing when realtime is off.
 */
import { describe, it, expect, beforeEach } from "vitest";
import type { SocketService } from "../socket-service.js";
import { setRealtimeSocketService, getRealtimeSocketService } from "../realtime-slot.js";

// A stand-in for the socket service. The slot only stores and returns the
// reference, so no method is needed here.
const fakeSocket = (): SocketService => ({}) as SocketService;

describe("realtime slot", () => {
  beforeEach(() => {
    setRealtimeSocketService(null);
  });

  it("returns undefined before anything is registered", () => {
    expect(getRealtimeSocketService()).toBeUndefined();
  });

  it("returns undefined when realtime is off (the getter yields undefined)", () => {
    setRealtimeSocketService(() => undefined);
    expect(getRealtimeSocketService()).toBeUndefined();
  });

  it("returns undefined when the getter yields null", () => {
    setRealtimeSocketService(() => null);
    expect(getRealtimeSocketService()).toBeUndefined();
  });

  it("returns a directly registered service", () => {
    const svc = fakeSocket();
    setRealtimeSocketService(svc);
    expect(getRealtimeSocketService()).toBe(svc);
  });

  it("reads a getter on every call, so a late-wired service is seen", () => {
    let current: SocketService | undefined = undefined;
    setRealtimeSocketService(() => current);
    expect(getRealtimeSocketService()).toBeUndefined();

    const svc = fakeSocket();
    current = svc;
    expect(getRealtimeSocketService()).toBe(svc);
  });

  it("clears back to undefined when registered as null", () => {
    setRealtimeSocketService(fakeSocket());
    setRealtimeSocketService(null);
    expect(getRealtimeSocketService()).toBeUndefined();
  });
});
