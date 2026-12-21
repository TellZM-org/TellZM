import { describe, it, expect, beforeEach, vi } from "vitest";
import { render } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SocketBridge } from "../socket-bridge";
import { qk } from "../queryKeys";

// T126 M3: a watch or unwatch on a task (task:updated with changes.watcherIds) re-reads the watcher list of
// that task on every viewer's screen. The socket hook is replaced so the test can call the handler directly.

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

beforeEach(() => {
  handlers.clear();
});

function mountBridge(): QueryClient {
  const client = new QueryClient();
  render(
    <QueryClientProvider client={client}>
      <SocketBridge />
    </QueryClientProvider>,
  );
  return client;
}

describe("task:updated and the watcher list (spec 080 T126 M3)", () => {
  it("re-reads the watcher list of the task when the payload carries watcherIds", () => {
    const client = mountBridge();
    const spy = vi.spyOn(client, "invalidateQueries");

    handlers.get("task:updated")?.({ taskId: "t1", changes: { watcherIds: ["u1", "u2"] } });

    expect(spy).toHaveBeenCalledWith({ queryKey: qk.taskWatchers("t1") });
  });

  it("leaves the watcher list alone for an ordinary task change", () => {
    const client = mountBridge();
    const spy = vi.spyOn(client, "invalidateQueries");

    handlers.get("task:updated")?.({ taskId: "t1", changes: { status: "done" } });

    expect(spy).toHaveBeenCalledWith({ queryKey: qk.task("t1") });
    expect(spy).not.toHaveBeenCalledWith({ queryKey: qk.taskWatchers("t1") });
  });
});

// Spec 081 T085: two people on one board did not see each other's changes before a reload.
describe("task events and the lists on the screen", () => {
  const board = ["tasks", "p1", "roots", "no-checklists"];
  const otherBoard = ["tasks", "p2", "roots", "no-checklists"];
  function withBoards(): QueryClient {
    const client = mountBridge();
    client.setQueryData(board, [{ id: "t1", title: "Old" }]);
    client.setQueryData(otherBoard, [{ id: "t2", title: "Other" }]);
    return client;
  }
  const stale = (client: QueryClient, key: string[]) => client.getQueryState(key)?.isInvalidated;

  it.each([
    ["task:updated", { taskId: "t1", changes: { title: "New" } }],
    ["task:created", { task: { id: "t3", projectId: "p1" } }],
    ["task:deleted", { taskId: "t1", projectId: "p1" }],
  ])("%s reads the board of the task again, and no other board", (event, payload) => {
    const client = withBoards();
    handlers.get(event)?.(payload);
    expect(stale(client, board)).toBe(true);
    expect(stale(client, otherBoard)).toBe(false);
  });
});
