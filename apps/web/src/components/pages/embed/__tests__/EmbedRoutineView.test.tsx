// @vitest-environment jsdom
/** Spec 088: the steps of a routine on a page are ticked off by the people the server accepts; a refusal is shown. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const api = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn() }));
vi.mock("../../../../lib/api-client", async (importOriginal) => ({ ...(await importOriginal<typeof import("../../../../lib/api-client")>()), api }));
vi.mock("next/navigation", () => ({ useParams: () => ({ workspaceSlug: "ws" }) }));

import { ApiError } from "../../../../lib/api-client";
import { EmbedRoutineView } from "../EmbedRoutineView";

beforeEach(() => {
  api.patch.mockReset().mockResolvedValue({});
  api.get.mockImplementation(async (path: string) => {
    if (path === "/workspaces") return [{ id: "w1", slug: "ws" }];
    if (path === "/users/me") return { id: "me" };
    if (path === "/workspaces/w1/my-capabilities") return { capabilities: { manage_routines: "own" }, teamRoles: [], personalRole: null };
    if (path === "/workspaces/w1/members") return [{ id: "m1", userId: "me", isActive: true, role: null, user: { id: "me", name: "Mia", email: "" } }];
    return [];
  });
});
afterEach(cleanup);

const run = {
  id: "run1", routineId: "r1", status: "IN_PROGRESS", scheduledAt: "2026-01-02T00:00:00.000Z",
  runTasks: [{ id: "rt1", routineTaskId: "s1", isCompleted: false }, { id: "rt2", routineTaskId: "s2", isCompleted: false }],
};
const routine = {
  id: "r1", name: "Garden", creatorId: "u2", frequency: "DAILY", priority: "NONE", isActive: true, participants: [],
  tasks: [{ id: "s1", title: "Water the beds", sortOrder: 1, assigneeId: "me" }, { id: "s2", title: "Lock the gate", sortOrder: 2, assigneeId: "u2" }],
};
const show = () =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><EmbedRoutineView records={[run]} routine={routine} aggregations={{}} editMode="editable" /></QueryClientProvider>);

it("offers my step and says who can finish another", async () => {
  show();
  const theirs = screen.getByRole<HTMLButtonElement>("checkbox", { name: "Lock the gate" });
  await waitFor(() => expect(theirs.disabled).toBe(true));
  expect(theirs.title).toBe("Only the person it is assigned to, or somebody who manages this routine, can finish this step.");
  fireEvent.click(screen.getByRole("checkbox", { name: "Water the beds" }));
  await waitFor(() => expect(api.patch).toHaveBeenCalledWith("/routines/r1/runs/run1/tasks/rt1", { completed: true }));
});

it("shows a refusal and takes the tick back", async () => {
  api.patch.mockRejectedValue(new ApiError("FORBIDDEN", "Not yours", 403));
  show();
  fireEvent.click(screen.getByRole("checkbox", { name: "Water the beds" }));
  expect((await screen.findByRole("alert")).textContent).toBe("Not yours");
  expect(screen.getByRole("checkbox", { name: "Water the beds" }).getAttribute("aria-checked")).toBe("false");
});
