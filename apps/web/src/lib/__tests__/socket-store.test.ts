import { describe, it, expect, beforeEach } from "vitest";
import { renderHook, act } from "@testing-library/react";
import { useSocketReady, setSocketConnected } from "../socket-store";

describe("socket-store", () => {
  beforeEach(() => {
    setSocketConnected(false);
  });

  it("useSocketReady() is false initially", () => {
    const { result } = renderHook(() => useSocketReady());
    expect(result.current).toBe(false);
  });

  it("useSocketReady() flips to true after setSocketConnected(true)", () => {
    const { result } = renderHook(() => useSocketReady());
    act(() => setSocketConnected(true));
    expect(result.current).toBe(true);
  });

  it("useSocketReady() flips back to false after setSocketConnected(false)", () => {
    const { result } = renderHook(() => useSocketReady());
    act(() => setSocketConnected(true));
    act(() => setSocketConnected(false));
    expect(result.current).toBe(false);
  });
});
