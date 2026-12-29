// @vitest-environment jsdom
/** Spec 086 T073: a team lead who may not open closed projects to somebody is told so. */
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), useParams: () => ({}) }));
vi.mock("../../../hooks/useCompanySlug", () => ({ useCompanySlug: () => "" }));
vi.mock("../../../lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/api-client")>()),
  api,
}));

import { ApiError } from "../../../lib/api-client";
import TeamDetail from "../TeamDetail";

afterEach(cleanup);

const TEAM = { id: "t1", name: "Design", description: null, color: null, members: [], roleId: null };
const show = () =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <TeamDetail teamId="t1" workspaceId="w1" workspaceSlug="main" />
    </QueryClientProvider>,
  );

it("shows why somebody could not be added", async () => {
  const hugo = { id: "m2", userId: "u2", role: "MEMBER", status: "active", isActive: true, user: { id: "u2", name: "Hugo", email: "hugo@example.test", avatarUrl: null } };
  api.get.mockImplementation(async (path: string) => {
    if (path === "/teams/t1") return TEAM;
    if (path.endsWith("/my-capabilities")) return { capabilities: { manage_teams: true } };
    return path.endsWith("/members") ? [hugo] : [];
  });
  api.post.mockRejectedValue(new ApiError("FORBIDDEN", "This would open closed projects. Ask an admin.", 403));
  show();
  fireEvent.click(await screen.findByRole("button", { name: /add member/i }));
  fireEvent.click(await screen.findByText("Hugo"));
  expect((await screen.findByRole("alert")).textContent).toBe("This would open closed projects. Ask an admin.");
});

it("the lead changes the own team, but not its role; others change nothing", async () => {
  const seenBy = (id: string) =>
    api.get.mockImplementation(async (path: string) => {
      if (path === "/teams/t1") return { ...TEAM, lead: { id: "lead", name: "Lena", email: "lena@example.test" } };
      if (path === "/users/me") return { id };
      return path.endsWith("/my-capabilities") ? { capabilities: {} } : [];
    });
  seenBy("lead");
  show();
  expect(await screen.findByRole("button", { name: /add member/i })).toBeTruthy();
  expect(screen.queryByRole("combobox")).toBeNull();
  cleanup();
  seenBy("somebody");
  show();
  await screen.findByText("Design");
  expect(screen.queryByRole("button", { name: /add member/i })).toBeNull();
});

it("somebody in the team becomes its lead, or the reason why not is shown", async () => {
  const person = (id: string, name: string, role: string) => ({ id: `m-${id}`, userId: id, role, user: { id, name, email: `${id}@example.test`, avatarUrl: null } });
  api.get.mockImplementation(async (path: string) => {
    if (path === "/teams/t1") return { ...TEAM, lead: { id: "u1", name: "Lena", email: "u1@example.test" }, members: [person("u1", "Lena", "LEAD"), person("u2", "Hugo", "MEMBER")] };
    return path.endsWith("/my-capabilities") ? { capabilities: { manage_teams: true } } : [];
  });
  api.patch.mockRejectedValue(new ApiError("FORBIDDEN", "You cannot give this role.", 403));
  show();
  const button = await screen.findByRole("button", { name: "Set Hugo as lead" });
  expect(screen.queryByRole("button", { name: "Set Lena as lead" })).toBeNull();
  fireEvent.click(button);
  expect((await screen.findByRole("alert")).textContent).toBe("You cannot give this role.");
  expect(api.patch).toHaveBeenCalledWith("/teams/t1", { leadId: "u2" });
});
