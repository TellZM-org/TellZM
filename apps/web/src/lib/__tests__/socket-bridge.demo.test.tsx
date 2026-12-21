/**
 * Spec 079 T070: a demo visitor (no Clerk session, a stored demo token) gets
 * the live connection, with `demo:<token>`; a visitor with neither gets none.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, waitFor } from "@testing-library/react";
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
const getToken = vi.fn(async (): Promise<string | null> => null);
vi.mock("@edition/auth", () => ({
  useAuth: () => ({ getToken, isLoaded: true, isSignedIn: false, userId: null }),
}));
vi.mock("next/navigation", () => ({ useParams: () => ({ workspaceSlug: "acme-demo" }) }));
vi.mock("../../hooks/useWorkspace", () => ({
  useWorkspaceBySlug: () => ({ data: { id: "ws-demo" } }),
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
});

describe("SocketBridge connection for a demo visitor", () => {
  it("signed out with a stored demo token: connects with demo:<token>, never asks Clerk", async () => {
    setDemoToken("c".repeat(64));
    wrap(<SocketBridge />);
    await waitFor(() => expect(createSocket).toHaveBeenCalledWith(expect.any(Function), "ws-demo"));
    const tokenFor = createSocket.mock.calls[0]?.[0] as () => Promise<string | null>;
    expect(await tokenFor()).toBe(`demo:${"c".repeat(64)}`);
    expect(getToken).not.toHaveBeenCalled();
  });

  it("signed out without a demo token: no socket", async () => {
    wrap(<SocketBridge />);
    await new Promise((r) => setTimeout(r, 50));
    expect(createSocket).not.toHaveBeenCalled();
  });
});
