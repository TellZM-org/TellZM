import { describe, it, expect, beforeEach, vi } from "vitest";
import { render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SocketBridge } from "../socket-bridge";

const createSocket = vi.fn();
vi.mock("../socket", () => ({
  createSocket: (...a: unknown[]) => createSocket(...a),
  disconnectSocket: vi.fn(),
  getSocket: () => null,
  useSocketEvent: () => {},
  useSocketReconnect: () => {},
}));
vi.mock("@edition/auth", () => ({
  useAuth: () => ({
    getToken: async () => "tok-123",
    isLoaded: true,
    isSignedIn: true,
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
  vi.unstubAllEnvs();
});

describe("SocketBridge connection", () => {
  it("does not connect when the flag is off", () => {
    vi.stubEnv("NEXT_PUBLIC_REALTIME_ENABLED", "");
    const { container } = wrap(<SocketBridge />);
    expect(createSocket).not.toHaveBeenCalled();
    expect(container).toBeEmptyDOMElement();
  });

  it("connects with the token and workspace id when the flag is on", async () => {
    vi.stubEnv("NEXT_PUBLIC_REALTIME_ENABLED", "true");
    wrap(<SocketBridge />);
    await waitFor(() => expect(createSocket).toHaveBeenCalledWith(expect.any(Function), "ws-1"));
    // The token is asked for on every connection attempt (I-A).
    const getToken = createSocket.mock.calls[0]?.[0] as () => Promise<string | null>;
    expect(await getToken()).toBe("tok-123");
  });
});
