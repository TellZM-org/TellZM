import { beforeEach, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SocketBridge } from "../socket-bridge";

// A page that somebody else made, moved or deleted: the lists are read again, and after a move the open page, too.

const handlers = new Map<string, (data: Record<string, unknown>) => void>();
vi.mock("../socket", () => ({
  useSocketEvent: (event: string, handler: (data: Record<string, unknown>) => void) => {
    handlers.set(event, handler);
  },
  useSocketReconnect: () => {},
  createSocket: () => null,
  disconnectSocket: () => {},
  getSocket: () => null,
}));
vi.mock("../useSocketConnection", () => ({ useSocketConnection: () => true }));
vi.mock("../../hooks/useWorkflowSocketEvents", () => ({ useWorkflowSocketEvents: () => {} }));
beforeEach(() => handlers.clear());

it.each([["page:created", false], ["page:deleted", false], ["page:moved", true], ["page:left", true]])("%s", (event, openPageToo) => {
  const client = new QueryClient();
  render(<QueryClientProvider client={client}><SocketBridge /></QueryClientProvider>);
  const list = ["pages", "list", "w", "linked", "project", "a"];
  // A sub-page of the moved one: it took over the project.
  const detail = ["pages", "detail", "below"];
  client.setQueryData(list, []);
  client.setQueryData(detail, {});
  handlers.get(event)?.({ pageId: "p" });
  expect(client.getQueryState(list)?.isInvalidated).toBe(true);
  expect(client.getQueryState(detail)?.isInvalidated).toBe(openPageToo);
});
