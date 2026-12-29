// @vitest-environment jsdom
/** Spec 088: the radar offers renaming, selecting and ticking off only as far as "Manage Routines" reaches. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
vi.mock("../../../lib/api-client", async (importOriginal) => ({ ...(await importOriginal<typeof import("../../../lib/api-client")>()), api }));
vi.mock("../../../hooks/useCompanySlug", () => ({ useCompanySlug: () => "co" }));
vi.mock("../../../hooks/useAllWork", () => ({ useAllWork: () => ({ data: undefined, isLoading: false }) }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/" }));

import { ApiError } from "../../../lib/api-client";
import { RadarView } from "../RadarView";

const info = (id: string, name: string, ownerId: string, more: { participantIds?: string[]; stepHolderId?: string } = {}) => ({
  id, name, frequency: "DAILY", ownerId, ownerName: "Ada", ownerAvatar: null, participantIds: more.participantIds ?? [], stepHolderId: more.stepHolderId ?? null, isActive: true, tags: [], processTemplateId: null,
});
const everyDay = Object.fromEntries(["sun", "mon", "tue", "wed", "thu", "fri", "sat"].map((day) => [day, "incomplete"]));
const week = (routine: object) => ({ routine, lastRun: null, nextDue: null, status: "on_track", recentRuns: [] });
let capabilities: Record<string, unknown>;
beforeEach(() => {
  capabilities = { view_projects: "workspace", view_routines: "workspace", manage_routines: "own", create_routines: false };
  Object.values(api).forEach((fn) => fn.mockReset().mockResolvedValue({}));
  api.get.mockImplementation(async (path: string) => {
    if (path === "/users/me") return { id: "me" };
    if (path === "/workspaces/w1/my-capabilities") return { capabilities, teamRoles: [], personalRole: null, hasOpenProjects: true, isGuest: false };
    if (path.startsWith("/workspaces/w1/radar")) return {
      daily: [
        { routine: info("d1", "Mine", "me"), completions: everyDay },
        { routine: info("d2", "Theirs", "u2"), completions: everyDay },
        { routine: info("d3", "Joined", "u2", { participantIds: ["me"] }), completions: everyDay },
        { routine: info("d4", "Held", "u2", { stepHolderId: "me" }), completions: everyDay },
      ],
      weekly: [week(info("k1", "Weekly mine", "me")), week(info("k2", "Weekly theirs", "u2"))],
      monthly: [], quarterly: [], filters: { users: [], tags: [] },
    };
    return [];
  });
});
afterEach(cleanup);

const show = () =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><RadarView workspaceId="w1" workspaceSlug="ws" /></QueryClientProvider>);
const REASON = "Your role allows this only for your own routines.";
const NOT_YOURS = "Only people who take part in this routine can tick it off.";
const blockedCells = (name: string) => within(screen.getByText(name).closest("tr")!).queryAllByTitle(NOT_YOURS).length;

it("a colleague's routine cannot be selected, and select-all leaves it out", async () => {
  show();
  await waitFor(() => expect(screen.getByRole<HTMLInputElement>("checkbox", { name: "Select Theirs" }).disabled).toBe(true));
  expect(screen.getByRole("checkbox", { name: "Select Theirs" }).parentElement!.title).toBe(REASON);
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name: "Select Mine" }).disabled).toBe(false);
  fireEvent.click(screen.getAllByRole("checkbox", { name: "All" })[0]!);
  expect(screen.getByText("1 selected")).toBeTruthy();
});

it("ticking off is for the maker, people who take part and who holds the step", async () => {
  show();
  await waitFor(() => expect(blockedCells("Theirs")).toBeGreaterThan(0));
  for (const name of ["Mine", "Joined", "Held"]) expect(blockedCells(name), name).toBe(0);
  cleanup();
  capabilities.manage_routines = "none";
  show();
  await waitFor(() => expect(blockedCells("Joined")).toBeGreaterThan(0));
});

it("a refused bulk change is shown", async () => {
  api.patch.mockRejectedValue(new ApiError("FORBIDDEN", REASON, 403));
  show();
  fireEvent.click(await screen.findByRole("checkbox", { name: "Select Mine" }));
  fireEvent.click(screen.getByRole("button", { name: /Archive \(1\)/ }));
  expect((await screen.findByRole("alert")).textContent).toBe(REASON);
});

it("several routines go to somebody else; those that were refused stay selected, with the reason", async () => {
  capabilities.manage_routines = "workspace";
  const base = api.get.getMockImplementation()!;
  api.get.mockImplementation(async (path: string) =>
    path === "/workspaces/w1/members" ? [{ id: "m2", userId: "u2", role: "MEMBER", user: { id: "u2", name: "Ada", email: "ada@example.test" } }] : base(path));
  api.patch.mockImplementation(async (path: string) => {
    if (path === "/routines/d3") throw new ApiError("FORBIDDEN", "Not this one.", 403);
    return {};
  });
  show();
  for (const name of ["Select Mine", "Select Joined"]) {
    await waitFor(() => expect(screen.getByRole<HTMLInputElement>("checkbox", { name }).disabled).toBe(false));
    fireEvent.click(screen.getByRole("checkbox", { name }));
  }
  fireEvent.click(screen.getByRole("button", { name: "Reassign" }));
  const dialog = screen.getByText("Reassign 2 routines").closest<HTMLElement>(".bg-surface")!;
  fireEvent.change(within(dialog).getByRole("combobox"), { target: { value: "u2" } });
  const loads = () => api.get.mock.calls.filter(([path]) => String(path).startsWith("/workspaces/w1/radar")).length;
  const before = loads();
  fireEvent.click(within(dialog).getByRole("button", { name: "Reassign" }));
  expect((await screen.findByRole("alert")).textContent).toBe("1 of 2 could not be reassigned. Not this one.");
  expect(api.patch.mock.calls).toEqual([["/routines/d1", { ownerId: "u2" }], ["/routines/d3", { ownerId: "u2" }]]);
  expect(screen.getByText("1 selected")).toBeTruthy();
  await waitFor(() => expect(loads()).toBeGreaterThan(before));
});
