// @vitest-environment jsdom
/** Spec 086 T060: recent entries belong to one person and workspace, and closed ones are not shown. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const mocks = vi.hoisted(() => ({ get: vi.fn<(path: string) => Promise<unknown>>(), push: vi.fn(), me: "u1" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: mocks.push }) }));
vi.mock("../../../hooks/useCompanySlug", () => ({ useCompanySlug: () => null }));
vi.mock("../../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/api-client")>();
  return { ...actual, api: { ...actual.api, get: (path: string) => mocks.get(path) } };
});

import { ApiError } from "../../../lib/api-client";
import { CommandPalette } from "../CommandPalette";

const KEY = "axon-recent-items:u1:w1";
const project = (id: string) => ({ id, type: "project", title: `Project ${id}`, url: `/ws/projects/${id}/board` });

afterEach(cleanup);
beforeEach(() => {
  localStorage.clear();
  mocks.push.mockReset();
  mocks.me = "u1";
  mocks.get.mockReset().mockImplementation(async (path) => (path === "/users/me" ? { id: mocks.me } : path.endsWith("/members") ? [] : {}));
});

function open(workspaceId = "w1") {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><CommandPalette workspaceSlug="ws" workspaceId={workspaceId} /></QueryClientProvider>);
  fireEvent.keyDown(window, { key: "k", ctrlKey: true });
  return screen.findByRole("textbox");
}
const stored = () => (JSON.parse(localStorage.getItem(KEY) ?? "[]") as { id: string }[]).map((item) => item.id);

describe("recent entries of the command palette", () => {
  it("shows open ones, forgets closed ones, and keeps those it could not ask about", async () => {
    localStorage.setItem(KEY, JSON.stringify([project("open"), project("closed"), project("offline")]));
    mocks.get.mockImplementation(async (path) => {
      if (path === "/users/me") return { id: "u1" };
      if (path.endsWith("/members")) return [];
      if (path.endsWith("/closed")) throw new ApiError("NOT_FOUND", "Not found", 404);
      if (path.endsWith("/offline")) throw new Error("offline");
      return {};
    });
    await open();
    expect(await screen.findByText("Project open")).toBeTruthy();
    expect(screen.queryByText("Project closed")).toBeNull();
    expect(screen.queryByText("Project offline")).toBeNull();
    expect(stored()).toEqual(["open", "offline"]);
  });

  it("shows nothing before the server answered, and keeps the chosen line when entries arrive", async () => {
    localStorage.setItem(KEY, JSON.stringify([project("open")]));
    let answer: (value: unknown) => void = () => {};
    mocks.get.mockImplementation((path) => {
      if (path === "/users/me") return Promise.resolve({ id: "u1" });
      if (path.startsWith("/workspaces/")) return Promise.resolve(path.endsWith("/members") ? [] : { capabilities: {}, hasOpenProjects: true });
      return new Promise((resolve) => (answer = resolve));
    });
    const input = await open();
    await waitFor(() => expect(mocks.get).toHaveBeenCalledWith("/projects/open"));
    expect(screen.queryByText("Project open")).toBeNull();
    fireEvent.keyDown(input, { key: "ArrowDown" });
    answer({});
    await screen.findByText("Project open");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(mocks.push.mock.calls[0]?.[0]).toMatch(/^\/docs\/help\//);
  });

  it.each([["another person", "u2", "w1"], ["another workspace", "u1", "w2"]])("shows nothing to %s", async (_who, me, workspaceId) => {
    localStorage.setItem(KEY, JSON.stringify([project("open")]));
    localStorage.setItem("axon-recent-items", JSON.stringify([project("old")]));
    mocks.me = me;
    await open(workspaceId);
    await waitFor(() => expect(mocks.get).toHaveBeenCalledWith("/users/me"));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(screen.queryByText(/^Project /)).toBeNull();
  });
});
