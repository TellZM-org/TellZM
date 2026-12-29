// @vitest-environment jsdom
/** Spec 088: a wiki is changed by its maker, an owner or an admin; the expert of a page verifies that page. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
vi.mock("../../../../../src/lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../../src/lib/api-client")>()),
  api,
}));
vi.mock("../../../../../src/hooks/useCompanySlug", () => ({ useCompanySlug: () => "co" }));

import { ApiError } from "../../../../../src/lib/api-client";
import { routeParams } from "../../../../../src/__tests__/route-params";
import WikiListPage from "../page";
import WikiPage from "../[wikiId]/page";

const NOT_YOURS = "Only the person who made this wiki, an owner or an admin can change it.";
const entry = (id: string, expertOwnerId: string | null) => ({ id, wikiId: "k1", pageId: `p-${id}`, pageTitle: id, expertOwnerId, verified: false, sortOrder: 0, isStale: false });
let mayChange: boolean;
let isGuest: boolean;
beforeEach(() => {
  mayChange = false;
  isGuest = false;
  Object.values(api).forEach((fn) => fn.mockReset().mockResolvedValue({}));
  api.get.mockImplementation(async (path: string) => {
    if (path === "/workspaces") return [{ id: "w1", slug: "ws" }];
    if (path === "/users/me") return { id: "me" };
    if (path === "/workspaces/w1/my-capabilities") return { capabilities: {}, teamRoles: [], personalRole: null, hasOpenProjects: true, isGuest };
    if (path === "/wikis/k1") return { id: "k1", name: "Notes", mayChange, pages: [entry("Mine", "me"), entry("Other", "you")] };
    if (path.startsWith("/workspaces/w1/pages")) return { items: [{ id: "p9", title: "New one" }], nextCursor: null };
    return [];
  });
});
afterEach(cleanup);

async function open() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  render(<QueryClientProvider client={client}><WikiPage params={routeParams({ workspaceSlug: "ws", wikiId: "k1" })} /></QueryClientProvider>);
  await screen.findByRole("heading", { name: "Notes" });
}
const verify = () => screen.queryAllByRole<HTMLButtonElement>("button", { name: "Verify" });

it("says why somebody else can add and verify nothing but the page they are the expert of", async () => {
  await open();
  const add = screen.getByRole<HTMLButtonElement>("button", { name: "Add Page" });
  await waitFor(() => expect(verify().map((one) => one.disabled)).toEqual([false, true]));
  expect(add.disabled).toBe(true);
  expect(add.parentElement!.title).toBe(NOT_YOURS);
  expect(verify()[1]!.parentElement!.title).toBe(NOT_YOURS);
  fireEvent.click(verify()[0]!);
  await waitFor(() => expect(api.post.mock.calls[0]?.[0]).toBe("/wikis/k1/pages/Mine/verify"));
});

it("lets whoever may change it add and verify, and shows a refusal", async () => {
  mayChange = true;
  api.post.mockRejectedValue(new ApiError("FORBIDDEN", NOT_YOURS, 403));
  await open();
  expect(verify().map((one) => one.disabled)).toEqual([false, false]);
  await waitFor(() => expect(screen.getByRole<HTMLButtonElement>("button", { name: "Add Page" }).disabled).toBe(false));
  fireEvent.click(screen.getByRole("button", { name: "Add Page" }));
  await screen.findByRole("option", { name: "New one" });
  fireEvent.change(screen.getByRole("combobox"), { target: { value: "p9" } });
  fireEvent.click(screen.getByRole("button", { name: "Add" }));
  expect((await screen.findByRole("alert")).textContent).toBe(NOT_YOURS);
});

it("offers a guest neither, also as the expert", async () => {
  isGuest = true;
  await open();
  await waitFor(() => expect(verify()).toEqual([]));
  expect(screen.queryByRole("button", { name: "Add Page" })).toBeNull();
});

it.each([[false, 1], [true, 0]])("the list offers a new wiki to a guest (%s) %s times", async (guest, times) => {
  isGuest = guest;
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><WikiListPage params={routeParams({ workspaceSlug: "ws" })} /></QueryClientProvider>);
  await screen.findByRole("heading", { name: "Wiki" });
  await waitFor(() => expect(api.get.mock.calls.flat()).toContain("/workspaces/w1/my-capabilities"));
  await waitFor(() => expect(screen.queryAllByRole("button", { name: "Create Wiki" })).toHaveLength(times));
});
