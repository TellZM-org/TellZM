import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ApiError } from "../../../lib/api-client";
import { LinkedPages } from "../LinkedPages";
import { PagePlaces } from "../PagePlaces";

// The pages of a project or a space, and the two places on a page.

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("../../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/api-client")>();
  return { ...actual, api: { ...actual.api, ...api } };
});
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("../../../hooks/useCompanySlug", () => ({ useCompanySlug: () => "acme" }));

const row = (id: string, title: string, over: object = {}) => ({ id, title, icon: null, parentPageId: null, projectId: null, spaceId: null, ...over });
const child = row("p-2", "Agenda", { parentPageId: "p-1", projectId: "a" });
const inProject = [row("p-1", "Kick-off", { projectId: "a", childPages: [child] }), child];
const every = [...inProject, row("p-3", "Loose page"), row("p-4", "Elsewhere", { projectId: "b" }), row("p-5", "Below", { parentPageId: "p-3" })];

beforeEach(() => {
  api.get.mockImplementation(async (path: string) => {
    if (path.includes("projectId=a")) return { items: inProject, nextCursor: null };
    if (path.includes("spaceId=")) return { items: [], nextCursor: null };
    if (path.includes("/pages")) return { items: every, nextCursor: null };
    if (path === "/projects/a") return { id: "a", name: "Alpha" };
    if (path === "/spaces/s") return { id: "s", name: "Handbook" };
    if (path === "/projects/archived") return { id: "archived", name: "Old times" };
    if (path === "/spaces/no-role") return { id: "no-role", name: "Library" };
    if (path === "/spaces/gone") throw new ApiError("NOT_FOUND", "Space not found", 404);
    if (path === "/spaces/broken") throw new ApiError("INTERNAL", "Broken", 500);
    if (path.endsWith("/projects")) return [{ id: "a", name: "Alpha" }, { id: "b", name: "Beta" }];
    if (path.endsWith("/spaces")) return [{ id: "s", name: "Handbook" }];
    throw new Error(`unexpected ${path}`);
  });
  api.post.mockResolvedValue({ id: "new" });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const show = (element: React.ReactElement) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{element}</QueryClientProvider>);
const list = (kind: "project" | "space", canAdd = true) =>
  show(<LinkedPages workspaceId="w" workspaceSlug="ws" place={{ kind, id: kind === "project" ? "a" : "s" }} canAdd={canAdd} />);
const places = (page: object, over: { readOnly?: boolean; isGuest?: boolean } = {}) =>
  show(
    <PagePlaces
      page={{ id: "p", workspaceId: "w", parentPageId: null, projectId: null, spaceId: null, ...page }}
      workspaceSlug="ws" readOnly={over.readOnly ?? false} isGuest={over.isGuest ?? false}
    />,
  );

it("shows each page once, a sub-page below its page, and leads to them", async () => {
  list("project");
  expect((await screen.findByRole("link", { name: "Kick-off" })).getAttribute("href")).toBe("/acme/ws/pages/p-1");
  const agenda = screen.getAllByRole("link", { name: "Agenda" });
  expect(agenda).toHaveLength(1);
  expect(agenda[0]!.closest("ul")!.parentElement!.closest("li")).toBeTruthy();
});

it("makes a new page in its place and opens it", async () => {
  list("space");
  fireEvent.click(await screen.findByRole("button", { name: "New page" }));
  await waitFor(() => expect(router.push).toHaveBeenCalledWith("/acme/ws/pages/new"));
  expect(api.post).toHaveBeenCalledWith("/workspaces/w/pages", { title: "Untitled", spaceId: "s" });
});

it("offers nothing to somebody who may not add pages", async () => {
  list("space", false);
  expect(await screen.findByText("No pages linked to this space yet.")).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
});

it("links only a top page without a project to a project, says who will see it, and leaves its position alone", async () => {
  list("project");
  fireEvent.click(await screen.findByRole("button", { name: "Link existing" }));
  expect(screen.getByText(/Only people who can open this project/)).toBeTruthy();
  fireEvent.click(await screen.findByRole("button", { name: "Loose page" }));
  expect(screen.queryByRole("button", { name: "Elsewhere" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Below" })).toBeNull();
  await waitFor(() => expect(api.post).toHaveBeenCalledWith("/pages/p-3/move", { projectId: "a" }));
});

it("says why a page cannot be linked", async () => {
  api.post.mockRejectedValue(new ApiError("FORBIDDEN", "No edit access", 403));
  list("project");
  fireEvent.click(await screen.findByRole("button", { name: "Link existing" }));
  fireEvent.click(await screen.findByRole("button", { name: "Loose page" }));
  expect((await screen.findByRole("alert")).textContent).toBe("You can only link a page that you may edit.");
});

it("shows the places of a page and leads to their pages", async () => {
  places({ projectId: "a", spaceId: "s" }, { readOnly: true });
  expect((await screen.findByRole("link", { name: "Alpha" })).getAttribute("href")).toBe("/acme/ws/projects/a/pages");
  expect((await screen.findByRole("link", { name: "Handbook" })).getAttribute("href")).toBe("/acme/ws/spaces/s/pages");
  expect(screen.queryByRole("button")).toBeNull();
});

it("names a place that is in none of the lists to choose from", async () => {
  // An archived project, and a space in which the person has no role.
  places({ projectId: "archived", spaceId: "no-role" }, { readOnly: true });
  expect((await screen.findByRole("link", { name: "Old times" })).getAttribute("href")).toBe("/acme/ws/projects/archived/pages");
  expect(await screen.findByRole("link", { name: "Library" })).toBeTruthy();
  expect(screen.queryByText(/no longer available/)).toBeNull();
});

it.each([["gone", "This space is no longer available"], ["broken", "The space could not be loaded"]])("tells a space that is %s", async (spaceId, words) => {
  places({ spaceId });
  expect(await screen.findByText(words)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Change the space of this page" }));
  fireEvent.click(await screen.findByRole("button", { name: "Remove from this space" }));
  await waitFor(() => expect(api.post).toHaveBeenCalledWith("/pages/p/move", { spaceId: null }));
});

it("says when not every page is in the list to link from", async () => {
  api.get.mockImplementation(async (path: string) =>
    path.includes("spaceId=") ? { items: [], nextCursor: null } : { items: Array.from({ length: 1001 }, (_, i) => row(`n${i}`, `Page ${i}`)), nextCursor: null });
  list("space");
  fireEvent.click(await screen.findByRole("button", { name: "Link existing" }));
  expect(await screen.findByText(/Only the first 1,000 pages are listed/)).toBeTruthy();
});

it("says who will see the page before another project is saved", async () => {
  places({});
  fireEvent.click(screen.getByRole("button", { name: "Add to project" }));
  fireEvent.click(await screen.findByRole("button", { name: "Beta" }));
  expect(screen.getByText(/Only people who can open “Beta” will see this page/)).toBeTruthy();
  expect(api.post).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(api.post).toHaveBeenCalledWith("/pages/p/move", { projectId: "b" }));
});

it("says that a page opens to everybody before it leaves its project", async () => {
  places({ projectId: "a" });
  fireEvent.click(screen.getByRole("button", { name: "Change the project of this page" }));
  fireEvent.click(await screen.findByRole("button", { name: "Remove from this project" }));
  expect(screen.getByText(/Everybody in this workspace, guests too, will be able to see this page/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  await waitFor(() => expect(api.post).toHaveBeenCalledWith("/pages/p/move", { projectId: null }));
});

it("saves a space at once, because it changes nobody's access", async () => {
  places({});
  fireEvent.click(screen.getByRole("button", { name: "Add to space" }));
  fireEvent.click(await screen.findByRole("button", { name: "Handbook" }));
  await waitFor(() => expect(api.post).toHaveBeenCalledWith("/pages/p/move", { spaceId: "s" }));
});

it.each([["a sub-page", { parentPageId: "above", projectId: "a" }, {}], ["a guest", { projectId: "a" }, { isGuest: true }]])(
  "offers %s no other project",
  async (_who, page, over) => {
    places(page, over);
    expect(await screen.findByRole("link", { name: "Alpha" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /project/ })).toBeNull();
    expect(screen.getByRole("button", { name: "Add to space" })).toBeTruthy();
  },
);
