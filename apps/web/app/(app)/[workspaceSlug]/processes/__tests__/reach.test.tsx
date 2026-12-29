// @vitest-environment jsdom
/** Spec 088: drafts, checklists, report templates and calendar sources follow the role; nothing offered is refused. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() }));
vi.mock("../../../../../src/lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../../src/lib/api-client")>()),
  api,
}));
vi.mock("../../../../../src/hooks/useCompanySlug", () => ({ useCompanySlug: () => "co" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), useParams: () => ({ workspaceSlug: "ws", reportId: "rep1" }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/" }));

import { routeParams } from "../../../../../src/__tests__/route-params";
import { SourceFilterPanel } from "../../../../../src/components/calendar/SourceFilterPanel";
import { MyActivitiesView } from "../../../../../src/components/my-activities/MyActivitiesView";
import { TemplateGallery } from "../../../../../src/components/reports/TemplateGallery";
import RunPage from "../../process-checklist-runs/[runId]/page";
import ChecklistPage from "../../process-checklists/[templateId]/page";
import EditReportPage from "../../reports/[reportId]/edit/page";
import NewReportPage from "../../reports/new/page";
import DraftsPage from "../drafts/page";

const item = (id: string, title: string, assigneeId: string | null) => ({ id, parentId: null, position: 0, title, description: null, assigneeId, durationHours: null, assignee: null, outgoingDeps: [] });
const runItem = (id: string, title: string, assigneeId: string | null) => ({ id, itemId: `i-${id}`, status: "ready", assigneeId, dueAt: null, startedAt: null, completedAt: null, completedById: null, notifiedAt: null, assignee: null, item: item(`i-${id}`, title, null) });
let capabilities: Record<string, unknown>;
beforeEach(() => {
  capabilities = { view_projects: "workspace" };
  Object.values(api).forEach((fn) => fn.mockReset().mockResolvedValue({}));
  api.get.mockImplementation(async (path: string) => {
    if (path === "/workspaces") return [{ id: "w1", slug: "ws" }];
    if (path === "/users/me") return { id: "me" };
    if (path === "/workspaces/w1/my-capabilities") return { capabilities, teamRoles: [], personalRole: null, hasOpenProjects: true, teammateIds: ["u3"] };
    if (path === "/process-checklists/c1") return { id: "c1", workspaceId: "w1", name: "Open the garden", description: null, isActive: true, archivedAt: null, createdById: "u2", items: [item("i1", "Water", null)] };
    if (path === "/process-checklist-runs/run1") return {
      id: "run1", templateId: "c1", workspaceId: "w1", status: "ACTIVE", startedAt: "2026-01-01T00:00:00.000Z", completedAt: null, startedById: "u2", template: { id: "c1", name: "Open the garden" },
      items: [runItem("a", "Mine", "me"), runItem("b", "Theirs", "u2")],
    };
    if (path === "/reports/rep1") return { id: "rep1", workspaceId: "w1", name: "Harvest", createdBy: { id: "u2" }, widgets: [] };
    if (path.startsWith("/workspaces/w1/report-templates")) return [{ id: "t1", name: "Garden report", description: null, category: null, isSystem: false, createdBy: { id: "me" } }];
    return [];
  });
});
afterEach(cleanup);

const show = (ui: React.ReactNode) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
const asked = (part: string) => api.get.mock.calls.some(([path]) => String(path).includes(part));
const rightsKnown = () => waitFor(() => expect(asked("/my-capabilities")).toBe(true));

it("drafts are asked for only by people who start processes", async () => {
  show(<DraftsPage />);
  expect((await screen.findByRole("note")).textContent).toBe("Your role does not include starting processes, so it shows no drafts.");
  show(<MyActivitiesView workspaceId="w1" workspaceSlug="ws" />);
  await rightsKnown();
  await new Promise((done) => setTimeout(done, 20));
  expect(asked("/drafts")).toBe(false);
  cleanup();
  capabilities.trigger_processes = true;
  show(<DraftsPage />);
  await waitFor(() => expect(asked("/drafts")).toBe(true));
});

it("a checklist of somebody else says how far the role reaches", async () => {
  capabilities.edit_processes = "team";
  show(<ChecklistPage params={routeParams({ workspaceSlug: "ws", templateId: "c1" })} />);
  expect((await screen.findByRole("note")).textContent).toContain("Your role allows this only for checklists of your team.");
  expect(screen.getByPlaceholderText("Checklist name").closest("fieldset")!.disabled).toBe(true);
  expect(screen.queryByRole("button", { name: /Saved|Save changes/ })).toBeNull();
});

it("an item of a run is acted on by its holder, others as far as the role reaches", async () => {
  show(<RunPage params={routeParams({ workspaceSlug: "ws", runId: "run1" })} />);
  const buttons = async () => {
    const [mine, theirs] = await screen.findAllByRole<HTMLButtonElement>("button", { name: "Complete" });
    return [mine!.closest("fieldset")!, theirs!.closest("fieldset")!] as const;
  };
  await waitFor(async () => expect((await buttons())[1].disabled).toBe(true));
  const [mine, theirs] = await buttons();
  expect(mine.disabled).toBe(false);
  expect(theirs.parentElement!.title).toBe("Your role does not include this for items.");
});

it("report templates are deleted by people who manage all reports", async () => {
  capabilities.manage_reports = "team";
  show(<TemplateGallery workspaceId="w1" />);
  await screen.findByText("Garden report");
  await waitFor(() => expect(screen.queryByRole("button", { name: "Delete template Garden report" })).toBeNull());
  cleanup();
  capabilities.manage_reports = "workspace";
  show(<TemplateGallery workspaceId="w1" />);
  expect(await screen.findByRole("button", { name: "Delete template Garden report" })).toBeTruthy();
});

it("the calendar offers no source that the role does not see", async () => {
  capabilities.view_processes = "workspace";
  show(<SourceFilterPanel workspaceId="w1" />);
  fireEvent.click(screen.getByTitle("Filter sources"));
  await waitFor(() => expect(screen.queryByText("Routines")).toBeNull());
  expect(screen.getByText("Form processes")).toBeTruthy();
});

it("the editors of a report say why they cannot save", async () => {
  show(<NewReportPage />);
  expect((await screen.findByRole("note")).textContent).toContain("Your role does not include making reports.");
  cleanup();
  capabilities.manage_reports = "own";
  show(<EditReportPage />);
  expect((await screen.findByRole("note")).textContent).toContain("only for your own reports");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Save changes" }).disabled).toBe(true);
});
