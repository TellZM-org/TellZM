// @vitest-environment jsdom
/** Spec 086 T047 (FR-007): a closed and a missing project show the same text, and never an empty board to set up. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const answers = vi.hoisted(() => ({ get: vi.fn<(path: string) => Promise<unknown>>() }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/acme/ws/projects/p1/board",
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({ workspaceSlug: "ws", projectId: "p1" }),
}));
vi.mock("../../../hooks/useCompanySlug", () => ({ useCompanySlug: () => "acme" }));
vi.mock("../../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/api-client")>();
  return { ...actual, api: { ...actual.api, get: (path: string) => answers.get(path) } };
});

import ProjectLayout from "../../../../app/(app)/[workspaceSlug]/projects/[projectId]/layout";
import { routeParams } from "../../../__tests__/route-params";
import { ApiError } from "../../../lib/api-client";
import { KanbanBoard } from "../../kanban/KanbanBoard";
import { ListView } from "../../list/ListView";
import { ToastProvider } from "../../ui/Toast";

afterEach(() => {
  cleanup();
  answers.get.mockReset();
  localStorage.clear();
});

const TITLE = "This project is not available";
const refusal = (status: number) => new ApiError(status === 404 ? "NOT_FOUND" : "FORBIDDEN", "Not found", status);

/** Answers of the project's own addresses; every other list is empty. */
function server(own: () => Promise<unknown>): void {
  answers.get.mockImplementation((path) => (path.startsWith("/projects/p1") ? own() : Promise.resolve([])));
}

function show(ui: React.ReactNode): QueryClient {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ToastProvider>{ui}</ToastProvider>
    </QueryClientProvider>,
  );
  return client;
}

const page = (
  <ProjectLayout params={routeParams({ workspaceSlug: "ws", projectId: "p1" })}>
    <p>the page</p>
  </ProjectLayout>
);

describe("every page of a project", () => {
  it.each([404, 403])("shows one text with a way back when the server refuses (%s)", async (status) => {
    server(() => Promise.reject(refusal(status)));
    show(page);
    expect(await screen.findByText(TITLE)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Back to projects" }).getAttribute("href")).toBe("/acme/ws/projects");
    expect(screen.queryByText("the page")).toBeNull();
  });

  it("keeps the page while it loads and when the server does not answer", async () => {
    server(() => Promise.reject(refusal(500)));
    const client = show(page);
    expect(screen.getByText("the page")).toBeTruthy();
    await vi.waitFor(() => expect(client.getQueryState(["project", "p1"])?.status).toBe("error"));
    expect(screen.getByText("the page")).toBeTruthy();
    expect(screen.queryByText(TITLE)).toBeNull();
  });

  it("takes an open page away when the project closes, and brings it back", async () => {
    server(() => Promise.resolve({ id: "p1", name: "Budget" }));
    const client = show(page);
    await vi.waitFor(() => expect(client.getQueryData(["project", "p1"])).toBeTruthy());
    server(() => Promise.reject(refusal(404)));
    await act(() => client.invalidateQueries({ queryKey: ["project", "p1"] }));
    expect(await screen.findByText(TITLE)).toBeTruthy();
    expect(screen.queryByText("the page")).toBeNull();
    server(() => Promise.resolve({ id: "p1", name: "Budget" }));
    await act(() => client.invalidateQueries({ queryKey: ["project", "p1"] }));
    expect(await screen.findByText("the page")).toBeTruthy();
  });
});

describe("the board and the list by themselves", () => {
  it.each([
    ["board", <KanbanBoard key="b" projectId="p1" workspaceSlug="ws" />],
    ["list", <ListView key="l" projectId="p1" />],
  ])("the %s of a closed project says that it is not available", async (_name, ui) => {
    server(() => Promise.reject(refusal(404)));
    show(ui);
    expect(await screen.findByText(TITLE)).toBeTruthy();
    expect(screen.queryByText("Set up your board")).toBeNull();
  });

  it("a board that could not be loaded is not offered as an empty one", async () => {
    server(() => Promise.reject(refusal(500)));
    show(<KanbanBoard projectId="p1" workspaceSlug="ws" />);
    expect(await screen.findByText(/could not be loaded/)).toBeTruthy();
    expect(screen.queryByText("Set up your board")).toBeNull();
  });

  it("an empty board is still offered to be set up", async () => {
    server(() => Promise.resolve([]));
    show(<KanbanBoard projectId="p1" workspaceSlug="ws" />);
    expect(await screen.findByText("Set up your board")).toBeTruthy();
  });
});
