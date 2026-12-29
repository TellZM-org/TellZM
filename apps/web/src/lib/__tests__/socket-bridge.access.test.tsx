/** Spec 086 T060: what a person may see changed while the app is open. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider, useQuery } from "@tanstack/react-query";

const handlers = vi.hoisted(() => new Map<string, (data: Record<string, unknown>) => void>());
vi.mock("../socket", () => ({
  // One event can have several listeners. The first one of a screen that is drawn again stands for the newer ones.
  useSocketEvent: (event: string, handler: (data: Record<string, unknown>) => void) => {
    const before = handlers.get(event);
    handlers.set(event, (data) => { before?.(data); handler(data); });
  },
  useSocketReconnect: (handler: () => void) => void handlers.set("reconnect", handler),
}));
vi.mock("../useSocketConnection", () => ({ useSocketConnection: () => true }));

import { useProjectStore } from "../../stores/projects.store";
import { useTaskStore } from "../../stores/tasks.store";
import { SocketBridge } from "../socket-bridge";
import { setSocketConnected } from "../socket-store";

beforeEach(() => {
  handlers.clear();
  setSocketConnected(false);
});
afterEach(cleanup);

function mount(children?: React.ReactNode): QueryClient {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  render(<QueryClientProvider client={client}><SocketBridge />{children}</QueryClientProvider>);
  return client;
}

describe("access:changed", () => {
  it("reads again what is on the screen and forgets the rest", async () => {
    const load = vi.fn<() => Promise<string>>().mockResolvedValueOnce("before").mockResolvedValue("after");
    function Open() {
      return <p>{useQuery({ queryKey: ["myCapabilities", "w"], queryFn: load }).data}</p>;
    }
    const client = mount(<Open />);
    await screen.findByText("before");
    client.setQueryData(["project", "closed"], { id: "closed", name: "Secret" });
    useTaskStore.getState().setTask({ id: "t1", title: "Secret" });
    useProjectStore.getState().setProject({ id: "closed", name: "Secret" });
    handlers.get("access:changed")?.({ workspaceId: "w" });
    await screen.findByText("after");
    expect(client.getQueryData(["project", "closed"])).toBeUndefined();
    expect(useTaskStore.getState().tasks).toEqual({});
    expect(useProjectStore.getState().projects).toEqual({});
  });
});

describe("access:changed for the rights only", () => {
  it("reads the rights again, and keeps the data and what is remembered", async () => {
    const client = mount();
    client.setQueryData(["myCapabilities", "w"], { capabilities: {} });
    client.setQueryData(["dashboard"], { workspaces: [] });
    client.setQueryData(["project", "p"], { id: "p" });
    client.setQueryData(["tasks", "p", "roots"], []);
    useTaskStore.getState().setTask({ id: "t1", title: "Open" });
    handlers.get("access:changed")?.({ workspaceId: "w", only: "rights" });
    await waitFor(() => expect(client.getQueryState(["myCapabilities", "w"])?.isInvalidated).toBe(true));
    expect(client.getQueryState(["dashboard"])?.isInvalidated).toBe(true);
    expect(client.getQueryState(["project", "p"])?.isInvalidated).toBe(false);
    expect(client.getQueryState(["tasks", "p", "roots"])?.isInvalidated).toBe(false);
    expect(Object.keys(useTaskStore.getState().tasks)).toEqual(["t1"]);
  });
});

describe("changes nobody told this tab about", () => {
  const remembered = (client: QueryClient) => {
    client.setQueryData(["project", "closed"], { id: "closed", name: "Secret" });
    return () => client.getQueryData(["project", "closed"]) !== undefined;
  };

  it("a connection that comes back forgets what is not on the screen", () => {
    const isRemembered = remembered(mount());
    handlers.get("reconnect")?.({});
    expect(isRemembered()).toBe(false);
  });

  it("so does the new connection after a switch of workspaces, but not the first one", () => {
    const isRemembered = remembered(mount());
    act(() => setSocketConnected(true));
    expect(isRemembered()).toBe(true);
    act(() => setSocketConnected(false));
    act(() => setSocketConnected(true));
    expect(isRemembered()).toBe(false);
  });
});

describe("task:left", () => {
  it("reads the open task and the lists of the project it left again, and no other list", async () => {
    const client = mount();
    client.setQueryData(["task", "t1"], { id: "t1" });
    client.setQueryData(["tasks", "p1", "roots"], [{ id: "t9", projectId: "p1" }]);
    client.setQueryData(["tasks", "mine"], [{ id: "t1", projectId: "p1" }]);
    client.setQueryData(["tasks", "p2", "roots"], [{ id: "t2", projectId: "p2" }]);
    useTaskStore.getState().setTask({ id: "t1" });
    handlers.get("task:left")?.({ taskId: "t1", projectId: "p1" });
    const stale = (key: string[]) => client.getQueryState(key)?.isInvalidated;
    await waitFor(() => expect(stale(["task", "t1"])).toBe(true));
    expect([stale(["tasks", "p1", "roots"]), stale(["tasks", "mine"]), stale(["tasks", "p2", "roots"])]).toEqual([true, true, false]);
    expect(useTaskStore.getState().tasks).toEqual({});
  });
});
