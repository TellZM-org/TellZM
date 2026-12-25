// @vitest-environment jsdom
/** Spec 086: a component, wire or record about a closed project or page stays in every list, without a name and a way in. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { App, AppComponent, AppSummary, AppWire } from "@axon/shared-types";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
const push = vi.hoisted(() => vi.fn());
vi.mock("../../../lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/api-client")>()),
  api,
}));
vi.mock("../../../hooks/useCompanySlug", () => ({ useCompanySlug: () => "co" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }), useSearchParams: () => new URLSearchParams() }));

import { keptText } from "../../../lib/closed-app-parts";
import { ToastProvider } from "../../ui/Toast";
import { AppBuilder } from "../AppBuilder/AppBuilder";
import { AppHomeDashboard } from "../AppHomeDashboard";
import { AppInstancePage } from "../AppInstancePage";

const at = "2026-01-01T00:00:00.000Z";
const component = (id: string, over: Partial<AppComponent>): AppComponent => ({
  id, appId: "a1", kind: "PROJECT", primitiveId: `p-${id}`, label: id, sortOrder: 0, config: {}, createdByApp: true, createdAt: at, updatedAt: at, ...over,
});
const wire = (id: string, over: Partial<AppWire>): AppWire => ({
  id, appId: "a1", sourceComponentId: null, sourceEvent: "form.submitted", condition: null, targetComponentId: null, targetAction: "task.create",
  actionConfig: {}, populatesInstancePointer: false, instancePointerField: null, isPrimaryActionWire: false, sortOrder: 0, enabled: true, createdAt: at, updatedAt: at, ...over,
});
const closed = { primitiveId: null, label: null, closed: true } as const;
const app: App = {
  id: "a1", workspaceId: "w1", slug: "my-app", name: "My App", description: null, icon: null, color: "#7C6FF7", createdById: "u1",
  editScope: "ANYONE", useScope: "MEMBERS", primaryActionComponentId: null, designVersion: 1, templateId: null, pinnedSortOrder: 0,
  createdAt: at, updatedAt: at, deletedAt: null, deletedById: null,
};
const summary: AppSummary = { ...app, createdByName: "Ada", componentCount: 2, instanceCount: 1, canEdit: true };
const COMPONENTS = [component("Open one", {}), component("c2", closed), component("c3", { ...closed, kind: "PAGE" })];
const record = {
  id: "i1", appId: "a1", name: null, closed: true, status: "active", formSubmissionId: null, projectId: null, processInstanceId: null, calendarEventIds: [],
  pageId: null, metadata: {}, createdById: "u1", createdByName: "Ada", createdAt: at, updatedAt: at, archivedAt: null, deletedAt: null,
};

let shownApp = app;
beforeEach(() => {
  shownApp = app;
  push.mockReset();
  Object.values(api).forEach((fn) => fn.mockReset().mockResolvedValue([]));
  api.get.mockImplementation(async (path: string) => {
    if (path === "/apps/a1") return { app: shownApp, canEdit: true, components: COMPONENTS, wires: [wire("open", { targetComponentId: "c2" }), wire("shut", { closed: true, targetAction: "page.create" })] };
    if (path.startsWith("/apps/a1/instances?")) return { items: [record], nextCursor: null };
    if (path === "/apps/a1/instances/i1") return { instance: record, primitives: { formSubmission: null, project: null, processInstance: null, calendarEvents: [], page: null } };
    return [];
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

function show(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}><ToastProvider>{ui}</ToastProvider></QueryClientProvider>);
}

describe("the home of an app", () => {
  it("lists closed components without a link, and a closed record without a name", async () => {
    show(<AppHomeDashboard workspaceSlug="ws" app={summary} />);
    expect((await screen.findByText("Open one")).closest("a")?.getAttribute("href")).toBe("/co/ws/projects/p-Open one");
    expect(screen.getByText("A project you cannot open").closest("a")).toBeNull();
    expect(screen.getByText("A page you cannot open").closest("a")).toBeNull();
    expect(await screen.findByText("A record about something you cannot open")).toBeTruthy();
  });

  it("does not start with a component that is closed", async () => {
    show(<AppHomeDashboard workspaceSlug="ws" app={{ ...summary, primaryActionComponentId: "c2" }} />);
    expect((screen.getByRole("button") as HTMLButtonElement).disabled).toBe(true);
    expect(await screen.findByText("This app starts with a project you cannot open.")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});

it("a record with a closed project shows no field for its name", async () => {
  show(<AppInstancePage workspaceSlug="ws" app={summary} instanceId="i1" />);
  expect(await screen.findByRole("heading", { name: "A record about something you cannot open" })).toBeTruthy();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.getByText(/A project or page of this record is closed to you/)).toBeTruthy();
});

describe("the builder", () => {
  const open = async () => {
    show(<AppBuilder appId="a1" workspaceSlug="ws" workspaceId="w1" />);
    await screen.findByText("Components (3)");
  };

  it("lets a closed component be removed, not renamed or chosen", async () => {
    await open();
    expect(screen.getAllByTitle("Rename")).toHaveLength(1);
    expect(screen.getAllByTitle("Remove")).toHaveLength(3);
    const choice = within(screen.getByText("Primary action").parentElement!).getByRole("option", { name: "A project you cannot open" });
    expect((choice as HTMLOptionElement).disabled).toBe(true);
  });

  it("lets a closed wire be deleted, not changed", async () => {
    await open();
    expect(screen.getAllByTitle("Edit")).toHaveLength(1);
    expect(screen.getAllByTitle("Disable")).toHaveLength(1);
    expect(screen.getAllByTitle("Delete")).toHaveLength(2);
    expect(screen.getByText(/It uses a project or page you cannot open/)).toBeTruthy();
  });

  it("says before and after the deletion what stays", async () => {
    api.delete.mockResolvedValue({
      id: "a1", deletedAt: at, deletedPrimitives: [],
      keptPrimitives: [{ kind: "PROJECT", id: "p-Open one" }, { kind: "PROJECT", id: null, closed: true }, { kind: "PAGE", id: null, closed: true }],
    });
    await open();
    fireEvent.click(screen.getByText("Delete this app"));
    expect(screen.queryByText(/closed to you and will stay/)).toBeNull();
    fireEvent.click(screen.getByRole("radio", { name: /every primitive/ }));
    expect(screen.getByText("2 projects or pages are closed to you and will stay.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Delete app" }));
    expect(await screen.findByText(/The app was deleted. Not deleted, because you may not delete them: “Open one”, 2 projects or pages you cannot open\./)).toBeTruthy();
    await waitFor(() => expect(push).toHaveBeenCalledWith("/co/ws/apps"));
  });
});

it("says nothing when everything was deleted", () => {
  expect(keptText([], COMPONENTS)).toBeNull();
  expect(keptText([{ kind: "PAGE", id: null, closed: true }], COMPONENTS)).toBe("Not deleted, because you may not delete it: 1 project or page you cannot open.");
});
