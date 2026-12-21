/**
 * Spec 079 phase 13, fix round 1: a signed-in person whose Clerk token comes
 * back empty, with a stale demo token stored, gets no demo socket. Nor does
 * anyone while Clerk is still loading.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SocketBridge } from "../socket-bridge";
import { clearDemoToken, setDemoToken } from "../api-client";

const createSocket = vi.fn();
vi.mock("../socket", () => ({
  createSocket: (...a: unknown[]) => createSocket(...a),
  disconnectSocket: vi.fn(),
  getSocket: () => null,
  useSocketEvent: () => {},
  useSocketReconnect: () => {},
}));
const auth = vi.hoisted(() => ({ isLoaded: true, isSignedIn: true as boolean | undefined }));
const getToken = vi.fn(async (): Promise<string | null> => null);
vi.mock("@edition/auth", () => ({
  useAuth: () => ({
    getToken,
    isLoaded: auth.isLoaded,
    isSignedIn: auth.isSignedIn,
    userId: auth.isSignedIn ? "user_1" : null,
  }),
}));
vi.mock("next/navigation", () => ({ useParams: () => ({ workspaceSlug: "alpha" }) }));
vi.mock("../../hooks/useWorkspace", () => ({
  useWorkspaceBySlug: () => ({ data: { id: "ws-1" } }),
}));

function wrap(ui: React.ReactNode) {
  const qc = new QueryClient();
  return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

beforeEach(() => {
  createSocket.mockClear();
  getToken.mockClear();
  clearDemoToken();
  vi.unstubAllEnvs();
  vi.stubEnv("NEXT_PUBLIC_REALTIME_ENABLED", "true");
  setDemoToken("f".repeat(64));
});

describe("SocketBridge: a stale demo token never stands in for a Clerk session", () => {
  it("signed in, getToken returns null, a demo token stored → no socket", async () => {
    auth.isLoaded = true;
    auth.isSignedIn = true;
    wrap(<SocketBridge />);
    await new Promise((r) => setTimeout(r, 50));
    expect(getToken).toHaveBeenCalled();
    expect(createSocket).not.toHaveBeenCalled();
  });

  it("Clerk still loading, a demo token stored → no socket yet", async () => {
    auth.isLoaded = false;
    auth.isSignedIn = undefined;
    wrap(<SocketBridge />);
    await new Promise((r) => setTimeout(r, 50));
    expect(createSocket).not.toHaveBeenCalled();
  });
});
