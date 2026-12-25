// @vitest-environment jsdom
/** Spec 086 T055 (FR-012): a change that takes projects away is shown first, and saved only after a yes. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { AccessLoss } from "@axon/shared-types";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
vi.mock("../../../lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/api-client")>()),
  api,
}));

import { useAssignMemberRole, useAssignTeamRole, useDeleteRole, useUpdateRole } from "../../../hooks/useRoles";
import { useTransferWorkspaceOwnership } from "../../../hooks/useWorkspace";
import { useDeleteTeam, useRemoveTeamMember } from "../../../hooks/useTeams";
import { useGrantPermission, useRevokePermission } from "../../../hooks/usePermissions";
import { useRevokeGrant, useUpdateGrant } from "../../../hooks/useCompanyGrants";
import { changeErrorText, confirmAccessLoss } from "../../../lib/access-loss";
import { ApiError } from "../../../lib/api-client";
import { AccessLossDialog } from "../AccessLossDialog";

const loss = (over: Partial<AccessLoss> = {}): AccessLoss => ({
  fingerprint: "f1",
  people: [
    { userId: "u1", name: "Lena", keeps: 4, closes: ["p1", "p2"], closesHidden: 1, assignedTasksKept: 2, assignedTasksClosed: 0 },
    { userId: "u2", name: null, keeps: 0, closes: [], closesHidden: 3, assignedTasksKept: 0, assignedTasksClosed: 1 },
  ],
  projects: [{ id: "p1", name: "Budget" }, { id: "p2", name: "Launch" }],
  hiddenProjects: 3,
  ...over,
});
const refusal = (details: unknown = loss()) => new ApiError("ACCESS_LOSS", "2 people would lose projects", 409, details);

beforeEach(() => Object.values(api).forEach((fn) => fn.mockReset()));
afterEach(cleanup);

const dialog = () => screen.findByRole("alertdialog");
const press = (name: string) => fireEvent.click(screen.getByRole("button", { name }));

describe("the overview", () => {
  it("names people, projects, what they keep, and what the asking person cannot see", async () => {
    render(<AccessLossDialog />);
    void confirmAccessLoss(() => Promise.reject(refusal())).catch(() => {});
    const shown = await dialog();
    expect(shown.textContent).toContain("2 people will lose access to projects");
    expect(shown.textContent).toContain("The change affects 5 projects, 3 of them you cannot see yourself.");
    const [lena, unnamed] = within(shown).getAllByRole("listitem");
    expect(lena!.textContent).toBe("LenaLoses: Budget, Launch, and 1 more you cannot seeKeeps 4 projects. Still sees 2 assigned tasks in the lost projects.");
    expect(unnamed!.textContent).toBe(
      "Person without a nameLoses: 3 projects you cannot seeKeeps no project. No longer sees 1 assigned task, because the new role shows no projects at all.",
    );
    press("Cancel");
  });

  it("says so when only assigned tasks close", async () => {
    render(<AccessLossDialog />);
    const people = [{ userId: "u1", name: "Lena", keeps: 0, closes: [], closesHidden: 0, assignedTasksKept: 0, assignedTasksClosed: 2 }];
    void confirmAccessLoss(() => Promise.reject(refusal(loss({ people, projects: [], hiddenProjects: 0 })))).catch(() => {});
    const shown = await dialog();
    expect(shown.textContent).toContain("1 person will lose access to assigned tasks");
    expect(shown.textContent).not.toMatch(/Loses:|0 projects/);
    expect(within(shown).getByRole("listitem").textContent).toBe(
      "LenaKeeps no project. No longer sees 2 assigned tasks, because the new role shows no projects at all.",
    );
    press("Cancel");
  });

  it("starts on Cancel, scrolls by keyboard, and Escape keeps things as they are", async () => {
    render(<><button type="button">Opener</button><AccessLossDialog /></>);
    const opener = screen.getByRole("button", { name: "Opener" });
    opener.focus();
    const send = vi.fn(() => Promise.reject(refusal()));
    const answer = confirmAccessLoss(send).catch((err: unknown) => err);
    const shown = await dialog();
    await waitFor(() => expect(document.activeElement?.textContent).toBe("Cancel"));
    expect(within(shown).getByRole("list", { name: "People who lose access" }).tabIndex).toBe(0);
    fireEvent.keyDown(shown, { key: "Escape" });
    expect(changeErrorText(await answer, "failed")).toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(document.activeElement).toBe(opener));
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("sends the same change with the fingerprint, and cannot be answered twice while it saves", async () => {
    render(<AccessLossDialog />);
    let finish: (value: string) => void = () => {};
    const send = vi
      .fn<(confirmation: { confirmAccessLoss?: string }) => Promise<string>>()
      .mockRejectedValueOnce(refusal())
      .mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
    const answer = confirmAccessLoss(send);
    await dialog();
    press("Remove access");
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(send.mock.calls).toEqual([[{}], [{ confirmAccessLoss: "f1" }]]);
    press("Remove access");
    press("Cancel");
    expect(await dialog()).toBeTruthy();
    finish("saved");
    expect(await answer).toBe("saved");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(send).toHaveBeenCalledTimes(2);
  });

  it("shows the new overview when something changed in between", async () => {
    render(<AccessLossDialog />);
    const second = loss({ fingerprint: "f2", people: [loss().people[0]!], hiddenProjects: 1 });
    const send = vi
      .fn<(confirmation: { confirmAccessLoss?: string }) => Promise<string>>()
      .mockRejectedValueOnce(refusal())
      .mockRejectedValueOnce(refusal(second))
      .mockResolvedValueOnce("saved");
    const answer = confirmAccessLoss(send);
    await dialog();
    press("Remove access");
    await screen.findByText("1 person will lose access to projects");
    expect(screen.getByRole("status").textContent).toContain("nothing was saved");
    press("Remove access");
    expect(await answer).toBe("saved");
    expect(send).toHaveBeenLastCalledWith({ confirmAccessLoss: "f2" });
  });

  it("asks one after the other when two changes wait", async () => {
    render(<AccessLossDialog />);
    const first = confirmAccessLoss(() => Promise.reject(refusal())).catch(() => "first");
    const second = confirmAccessLoss(() => Promise.reject(refusal(loss({ people: [loss().people[0]!] })))).catch(() => "second");
    await screen.findByText("2 people will lose access to projects");
    press("Cancel");
    expect(await first).toBe("first");
    await screen.findByText("1 person will lose access to projects");
    press("Cancel");
    expect(await second).toBe("second");
  });

  it("closes and reports when saving fails for another reason", async () => {
    render(<AccessLossDialog />);
    const send = vi.fn().mockRejectedValueOnce(refusal()).mockRejectedValueOnce(new ApiError("FORBIDDEN", "Not allowed", 403));
    const answer = confirmAccessLoss(send).catch((err: unknown) => err);
    await dialog();
    press("Remove access");
    expect(changeErrorText(await answer, "failed")).toBe("Not allowed");
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  });

  it.each([[undefined], [{}], [{ fingerprint: "f1" }]])("is not shown for an answer that cannot be read (%s)", async (details) => {
    render(<AccessLossDialog />);
    const error = refusal(details);
    if (details === undefined) error.details = undefined;
    expect(await confirmAccessLoss(() => Promise.reject(error)).catch((err: unknown) => err)).toBe(error);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });
});

type Change = { mutate: () => void };
const f = "?confirmAccessLoss=f1";
const body = { confirmAccessLoss: "f1" };
const CHANGES: [name: string, use: () => Change, method: "post" | "patch" | "delete", ...confirmed: unknown[]][] = [
  ["the setting of a role", () => { const m = useUpdateRole("w"); return { mutate: () => m.mutate({ roleId: "r", patch: { name: "R" } }) }; }, "patch", "/workspaces/w/roles/r", { name: "R", ...body }],
  ["deleting a role", () => { const m = useDeleteRole("w"); return { mutate: () => m.mutate("r") }; }, "delete", `/workspaces/w/roles/r${f}`],
  ["the role of a person", () => { const m = useAssignMemberRole("w"); return { mutate: () => m.mutate({ memberId: "m", roleId: "r" }) }; }, "patch", "/workspaces/w/members/m/role", { roleId: "r", ...body }],
  ["the role of a team", () => { const m = useAssignTeamRole("w", "t"); return { mutate: () => m.mutate(null) }; }, "patch", "/workspaces/w/teams/t/role", { roleId: null, ...body }],
  ["deleting a team", () => { const m = useDeleteTeam("w"); return { mutate: () => m.mutate("t") }; }, "delete", `/teams/t${f}`],
  ["taking somebody out of a team", () => { const m = useRemoveTeamMember("t", "w"); return { mutate: () => m.mutate("u") }; }, "delete", `/teams/t/members/u${f}`],
  ["giving a permission", () => { const m = useGrantPermission("w"); const data = { subjectType: "TEAM" as const, subjectId: "t", resourceType: "PROJECT", level: "NONE" }; return { mutate: () => m.mutate(data) }; }, "post", "/workspaces/w/permissions", { subjectType: "TEAM", subjectId: "t", resourceType: "PROJECT", level: "NONE", ...body }],
  ["taking a permission", () => { const m = useRevokePermission("w"); return { mutate: () => m.mutate("x") }; }, "delete", `/workspaces/w/permissions/x${f}`],
  ["handing over a workspace", () => { const m = useTransferWorkspaceOwnership("w"); return { mutate: () => m.mutate("u") }; }, "post", "/workspaces/w/transfer-ownership", { userId: "u", ...body }],
  ["the roles of an agency", () => { const m = useUpdateGrant("c", "g"); return { mutate: () => m.mutate({ roleMappings: {} }) }; }, "patch", "/grants/g", { roleMappings: {}, ...body }],
  ["ending an agency's access", () => { const m = useRevokeGrant("c"); return { mutate: () => m.mutate("g") }; }, "delete", `/grants/g${f}`],
];

describe("every change that can close projects asks", () => {
  it.each(CHANGES)("%s", async (_name, use, method, ...confirmed) => {
    api[method].mockRejectedValueOnce(refusal()).mockResolvedValueOnce({});
    function Screen() {
      const change = use();
      return <button type="button" onClick={() => change.mutate()}>Change</button>;
    }
    render(
      <QueryClientProvider client={new QueryClient()}>
        <Screen />
        <AccessLossDialog />
      </QueryClientProvider>,
    );
    press("Change");
    await dialog();
    expect(api[method]).toHaveBeenCalledTimes(1);
    press("Remove access");
    await waitFor(() => expect(api[method]).toHaveBeenLastCalledWith(...confirmed));
  });
});
