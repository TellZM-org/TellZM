import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { useSpaceSocketEvents } from "../useSpaceSocketEvents";

const { handlers } = vi.hoisted(() => ({
  handlers: new Map<string, (payload: Record<string, unknown>) => void>(),
}));

vi.mock("../../lib/socket", () => ({
  useSocketEvent: (event: string, handler: (payload: Record<string, unknown>) => void) => {
    handlers.set(event, handler);
  },
}));

let client: QueryClient;

function wrapper({ children }: { children: ReactNode }) {
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

beforeEach(() => {
  handlers.clear();
  client = new QueryClient();
});

afterEach(cleanup);

describe("useSpaceSocketEvents", () => {
  it("invalidates space comment queries on space:comment_added", () => {
    const spy = vi.spyOn(client, "invalidateQueries").mockResolvedValue(undefined);
    renderHook(() => useSpaceSocketEvents(), { wrapper });
    handlers.get("space:comment_added")?.({ spaceId: "sp-1", entryId: "en-1", comment: { id: "cm-1" } });
    const keys = spy.mock.calls.map(([filters]) => filters?.queryKey);
    expect(keys).toContainEqual(["spaceComments", "sp-1", "en-1"]);
    expect(keys).toContainEqual(["spaceEntries", "sp-1"]);
  });
});
