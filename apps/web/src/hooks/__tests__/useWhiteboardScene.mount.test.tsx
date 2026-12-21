import { describe, it, expect, vi } from "vitest";
import type { ReactNode } from "react";
import { renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useWhiteboardScene } from "../useWhiteboards";

const getMock = vi.fn();

vi.mock("../../lib/api-client", () => ({
  api: {
    get: (...args: unknown[]) => getMock(...args),
  },
}));

describe("useWhiteboardScene", () => {
  it("refetches on mount so a cached scene is not trusted until after mount", async () => {
    getMock.mockResolvedValue({
      id: "wb1",
      sceneRevision: 3,
      scene: { shapes: [{ id: "shp_a" }], connections: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 }, schemaVersion: 1 },
    });

    const client = new QueryClient();
    client.setQueryData(["whiteboards", "detail", "wb1"], {
      id: "wb1",
      sceneRevision: 0,
      scene: { shapes: [], connections: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 }, schemaVersion: 1 },
    });

    const { result } = renderHook(() => useWhiteboardScene("wb1"), {
      wrapper: ({ children }: { children: ReactNode }) => <QueryClientProvider client={client}>{children}</QueryClientProvider>,
    });

    await waitFor(() => expect(result.current.isFetchedAfterMount).toBe(true));
    expect(result.current.data?.sceneRevision).toBe(3);
    expect(getMock).toHaveBeenCalledTimes(1);
  });
});