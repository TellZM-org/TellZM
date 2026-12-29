// @vitest-environment jsdom
/** Spec 088: a routine is changed, started and ticked off as far as "Manage Routines" reaches; reading stays open. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
vi.mock("../../../../../src/lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../../src/lib/api-client")>()),
  api,
}));
vi.mock("../../../../../src/hooks/useCompanySlug", () => ({ useCompanySlug: () => "co" }));
vi.mock("../../../../../src/hooks/useSocket", () => ({ useSocket: () => null }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), useParams: () => ({ workspaceSlug: "ws", routineId: "r1" }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/" }));

import { routeParams } from "../../../../../src/__tests__/route-params";
import RoutinePage from "../[routineId]/page";
import RoutinesPage from "../page";

const step = (id: string, title: string, assigneeId: string | null) => ({
  id, routineId: "r1", title, description: "Use the long hose", assigneeId, assignee: null, sortOrder: 1, taskType: "CONFIRMATION", config: null, parentId: null, isActive: true, requiredWhen: null, dependencies: [], checklistItems: [],
});
const routine = (id: string, name: string, creatorId: string) => ({
  id, workspaceId: "w1", name, description: null, frequency: "DAILY", interval: 1, daysOfWeek: [], dayOfMonth: null, monthOfYear: null, priority: "NONE", isActive: true, timezone: "UTC", runHour: null, runMinute: null, color: null, projectId: null,
  startDate: "2026-01-01T00:00:00.000Z", endDate: null, nextRunAt: null, createdAt: "2026-01-01T00:00:00.000Z", updatedAt: "2026-01-01T00:00:00.000Z", creatorId,
  participants: [{ id: "p1", userId: "u2", role: "PARTICIPANT", status: "ACCEPTED", user: { id: "u2", name: null, avatarUrl: null } }],
  tasks: [step("s1", "Water the beds", null), step("s2", "Lock the gate", "u2")],
  _count: { tasks: 2, participants: 1, runs: 1 },
});
let maker: string;
let capabilities: Record<string, unknown>;
beforeEach(() => {
  maker = "u2";
  capabilities = { view_projects: "workspace", view_routines: "workspace", manage_routines: "own", create_routines: true };
  Object.values(api).forEach((fn) => fn.mockReset().mockResolvedValue({}));
  api.get.mockImplementation(async (path: string) => {
    if (path === "/workspaces") return [{ id: "w1", slug: "ws" }];
    if (path === "/users/me") return { id: "me" };
    if (path === "/workspaces/w1/my-capabilities") return { capabilities, teamRoles: [], personalRole: null, hasOpenProjects: true, isGuest: false, teammateIds: ["u3"] };
    if (path === "/workspaces/w1/members") return [{ id: "m1", userId: "me", isActive: true, status: "ACTIVE", role: null, user: { id: "me", name: "Mia", email: "" } }];
    if (path === "/routines/r1") return routine("r1", "Garden", maker);
    if (path.startsWith("/workspaces/w1/routines")) return [routine("r1", "Garden", "u2"), routine("r2", "Kitchen", "me"), routine("r3", "Yard", "u3")];
    if (path.startsWith("/routines/r1/metrics")) return { tasks: [], runs: [] };
    if (path.startsWith("/routines/r1/runs")) return [{
      id: "run1", routineId: "r1", status: "IN_PROGRESS", scheduledAt: "2026-01-02T00:00:00.000Z", startedAt: "2026-01-02T00:00:00.000Z", completedAt: null, progress: { total: 2, completed: 0 },
      runTasks: [
        { id: "rt1", runId: "run1", routineTaskId: "s1", title: "Water the beds", isCompleted: false, completedById: null, completedAt: null, completedBy: null },
        { id: "rt2", runId: "run1", routineTaskId: "s2", title: "Lock the gate", isCompleted: false, completedById: null, completedAt: null, completedBy: null },
      ],
    }];
    return [];
  });
});
afterEach(cleanup);

const show = (ui: React.ReactNode) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);
const params = routeParams({ workspaceSlug: "ws", routineId: "r1" });
const REASON = "Your role allows this only for your own routines.";

it("somebody else's routine can be read, not changed or started, and says why", async () => {
  show(<RoutinePage params={params} />);
  expect((await screen.findByRole("note")).textContent).toContain(REASON);
  const start = screen.getByRole<HTMLButtonElement>("button", { name: "Start Run" });
  expect(start.disabled).toBe(true);
  expect(start.parentElement!.title).toBe(REASON);
  expect(screen.getByRole<HTMLInputElement>("textbox", { name: "Name of the routine" }).readOnly).toBe(true);
  expect(screen.getByText("Schedule").closest("fieldset")!.disabled).toBe(true);
  expect(screen.queryByRole("button", { name: /Invite/ })).toBeNull();
  expect(screen.queryByTitle("Delete this run")).toBeNull();
  // A click on the name of a step does not open it for renaming.
  fireEvent.click(screen.getAllByText("Water the beds").find((el) => el.closest("fieldset"))!);
  expect(screen.queryByDisplayValue("Water the beds")).toBeNull();
  // Somebody without a name does not break the list of people.
  expect(screen.getAllByText("Somebody").length).toBeGreaterThan(0);
});

it("one's own routine keeps everything", async () => {
  maker = "me";
  show(<RoutinePage params={params} />);
  await waitFor(() => expect(api.get).toHaveBeenCalledWith("/workspaces/w1/my-capabilities"));
  expect((await screen.findByRole<HTMLButtonElement>("button", { name: "Start Run" })).disabled).toBe(false);
  expect(screen.queryByRole("note")).toBeNull();
  expect(await screen.findByRole("button", { name: /Invite/ })).toBeTruthy();
});

it("a step of somebody else is not offered, and without the right none is", async () => {
  show(<RoutinePage params={params} />);
  expect(await screen.findByText("Only the person it is assigned to, or somebody who manages this routine, can finish this step.")).toBeTruthy();
  cleanup();
  capabilities.manage_routines = "none";
  show(<RoutinePage params={params} />);
  await waitFor(() => expect(screen.getAllByText("Your role does not include finishing steps of routines.")).toHaveLength(2));
});

it("the list offers deleting only as far as the role reaches", async () => {
  show(<RoutinesPage params={params} />);
  await waitFor(() => expect(screen.queryByRole("button", { name: "Actions for Garden" })).toBeNull());
  expect(await screen.findByRole("button", { name: "Actions for Kitchen" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Actions for Yard" })).toBeNull();
  cleanup();
  capabilities.manage_routines = "team";
  show(<RoutinesPage params={params} />);
  expect(await screen.findByRole("button", { name: "Actions for Yard" })).toBeTruthy();
  await waitFor(() => expect(screen.queryByRole("button", { name: "Actions for Garden" })).toBeNull());
});
