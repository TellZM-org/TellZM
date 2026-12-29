// @vitest-environment jsdom
/** Spec 088: running a process copies its project, so it needs the right to create projects; a checklist run needs its own. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
vi.mock("../../../../../src/lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../../src/lib/api-client")>()),
  api,
}));
vi.mock("../../../../../src/hooks/useCompanySlug", () => ({ useCompanySlug: () => "co" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), useParams: () => ({ workspaceSlug: "ws", processId: "t1" }) }));

import { routeParams } from "../../../../../src/__tests__/route-params";
import ChecklistsPage from "../../process-checklists/page";
import LibraryPage from "../library/page";
import ProcessPage from "../[processId]/page";

const NO_PROJECTS = "Your role does not include creating projects.";
const NO_RUNS = "Your role does not include starting processes.";
const process = {
  id: "t1", workspaceId: "w1", projectId: "pr1", archivedAt: null, cadence: "AD_HOC", mayChange: false, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z",
  project: { id: "pr1", name: "Hiring", slug: "hiring", color: "#444444", _count: { tasks: 1 } }, owner: null, responsibleUser: { id: "u1", name: "Ada", email: "ada@example.test" }, ownerTeam: { id: "tm", name: "Crew", color: null }, _count: {}, metrics: null,
};
let capabilities: Record<string, unknown>;
beforeEach(() => {
  capabilities = { view_projects: "workspace", create_projects: false, trigger_processes: false };
  Object.values(api).forEach((fn) => fn.mockReset().mockResolvedValue({}));
  api.get.mockImplementation(async (path: string) => {
    if (path === "/workspaces") return [{ id: "w1", slug: "ws" }];
    if (path === "/users/me") return { id: "me" };
    if (path === "/workspaces/w1/my-capabilities") return { capabilities, teamRoles: [], personalRole: null, hasOpenProjects: true };
    if (/^\/process-templates\/t1$/.test(path)) return process;
    if (path.startsWith("/workspaces/w1/process-templates")) return [process];
    if (path.startsWith("/workspaces/w1/process-checklists")) return [{ id: "c1", name: "Open the garden", description: null, isActive: true, archivedAt: null, _count: { items: 2, runs: 0 } }];
    return [];
  });
});
afterEach(cleanup);

const show = (ui: React.ReactNode) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

it("the page of a process says why it cannot be run", async () => {
  show(<ProcessPage />);
  const run = await screen.findByRole<HTMLButtonElement>("button", { name: "Run this process" });
  await waitFor(() => expect(run.isConnected).toBe(false));
  const off = screen.getByRole<HTMLButtonElement>("button", { name: "Run this process" });
  expect(off.disabled).toBe(true);
  expect(off.parentElement!.title).toBe(NO_PROJECTS);
  cleanup();
  capabilities.create_projects = true;
  show(<ProcessPage />);
  expect((await screen.findByRole<HTMLButtonElement>("button", { name: "Run this process" })).disabled).toBe(false);
});

it("so does the library, for a process and for a checklist", async () => {
  show(<LibraryPage />);
  fireEvent.keyDown(await screen.findByRole("button", { name: "Actions for Hiring" }), { key: "Enter" });
  const item = await screen.findByRole("menuitem", { name: /Run this process/ });
  expect(item.getAttribute("aria-disabled")).toBe("true");
  expect(within(item).getByText(NO_PROJECTS)).toBeTruthy();
  fireEvent.click(item);
  expect(api.post).not.toHaveBeenCalled();
  const run = screen.getByText("Run").closest("button")!;
  expect(run.disabled).toBe(true);
  expect(run.title).toBe(NO_RUNS);
});

it("a checklist is started only with the right to start processes", async () => {
  const params = routeParams({ workspaceSlug: "ws" });
  show(<ChecklistsPage params={params} />);
  await waitFor(() => expect(screen.getByText("Start run").closest("button")!.disabled).toBe(true));
  expect(screen.getByText("Start run").closest("button")!.title).toBe(NO_RUNS);
  cleanup();
  capabilities.trigger_processes = true;
  show(<ChecklistsPage params={params} />);
  expect((await screen.findByText("Start run")).closest("button")!.disabled).toBe(false);
});
