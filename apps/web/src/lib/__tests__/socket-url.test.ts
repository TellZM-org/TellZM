// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("socket.io-client", () => ({
  io: vi.fn(() => ({
    on: vi.fn(),
    connect: vi.fn(),
    disconnect: vi.fn(),
  })),
}));

describe("createSocket URL", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("connects to the page origin when the built socket URL is /", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "/api");
    vi.stubEnv("NEXT_PUBLIC_SOCKET_URL", "/");
    const { io } = await import("socket.io-client");
    const { createSocket, disconnectSocket } = await import("../socket");
    createSocket(async () => "token", "ws1");
    expect(io).toHaveBeenCalledWith(undefined, expect.any(Object));
    disconnectSocket();
  });

  it("connects to an absolute socket URL when configured", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.test");
    vi.stubEnv("NEXT_PUBLIC_SOCKET_URL", "https://api.example.test");
    const { io } = await import("socket.io-client");
    const { createSocket, disconnectSocket } = await import("../socket");
    createSocket(async () => "token", "ws1");
    expect(io).toHaveBeenCalledWith("https://api.example.test", expect.any(Object));
    disconnectSocket();
  });
});