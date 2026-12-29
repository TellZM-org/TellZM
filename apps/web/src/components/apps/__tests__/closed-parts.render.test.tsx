// @vitest-environment jsdom
/** Specs 086 and 088: a component, wire or record about something closed stays in every list, without a name and a way in. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { App, AppComponent, AppDeletionPreview, AppInstanceRecord, AppSummary, AppWire } from "@axon/shared-types";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
const push = vi.hoisted(() => vi.fn());
vi.mock("../../../lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/api-client")>()),
  api,
}));
vi.mock("../../../hooks/useCompanySlug", () => ({ useCompanySlug: () => "co" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }), useSearchParams: () => new URLSearchParams() }));

import { componentText, keptText, namesOfComponents } from "../../../lib/closed-app-parts";
import { ApiError } from "../../../lib/api-client";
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
const NO_RIGHT = "Stays, because your role does not include deleting it.";
const record: AppInstanceRecord & { createdByName: string } = {
  id: "i1", appId: "a1", name: null, closed: true, closedKinds: ["PROJECT"], status: "active", formSubmissionId: null, projectId: null, processInstanceId: null, calendarEventIds: [],
  pageId: null, metadata: {}, createdById: "u1", createdByName: "Ada", createdAt: at, updatedAt: at, archivedAt: null, deletedAt: null,
};

let shownApp = app;
let shownWires: AppWire[] = [];
let shownRecord = record;
let canEdit = true;
let meId = "u1";
let preview: AppDeletionPreview;
beforeEach(() => {
  shownApp = app;
  shownWires = [wire("open", { targetComponentId: "c2" }), wire("shut", { closed: true, targetAction: "page.create" })];
  shownRecord = record;
  canEdit = true;
  meId = "u1";
  preview = { deleted: [], kept: [] };
  push.mockReset();
  Object.values(api).forEach((fn) => fn.mockReset().mockResolvedValue([]));
  api.get.mockImplementation(async (path: string) => {
    if (path === "/apps/a1") return { app: shownApp, canEdit, components: COMPONENTS, wires: shownWires };
    if (path === "/users/me") return { id: meId };
    if (path.includes("/deletion-preview?cascadePrimitives=none")) return { deleted: [], kept: [] };
    if (path.includes("/deletion-preview?")) return preview;
    if (path.startsWith("/apps/a1/instances?")) return { items: [shownRecord], nextCursor: null };
    if (path === "/apps/a1/instances/i1") return { instance: shownRecord, primitives: { formSubmission: null, project: null, processInstance: null, calendarEvents: [], page: null } };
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

describe("a record", () => {
  const open = () => show(<AppInstancePage workspaceSlug="ws" app={summary} instanceId="i1" />);

  it("with a closed project shows no field for its name", async () => {
    open();
    expect(await screen.findByRole("heading", { name: "A record about something you cannot open" })).toBeTruthy();
    expect(screen.queryByRole("textbox")).toBeNull();
    expect(screen.getByText(/something you cannot open \(project\)/)).toBeTruthy();
    expect(screen.getByText("No form submission attached.")).toBeTruthy();
  });

  it("says of a closed answer, run and event that they are closed, not that there are none", async () => {
    shownRecord = { ...record, closedKinds: ["FORM_SUBMISSION", "PROCESS_INSTANCE", "CALENDAR_EVENT"] };
    open();
    expect(await screen.findByText("The form answer is closed to you.")).toBeTruthy();
    expect(screen.queryByText("No form submission attached.")).toBeNull();
    expect(screen.getAllByText("Closed to you")).toHaveLength(2);
    expect(screen.getByText(/\(form answer, process run, calendar event\)/)).toBeTruthy();
  });

  it("is listed with what is closed of it", async () => {
    shownRecord = { ...record, closedKinds: ["PROCESS_INSTANCE", "CALENDAR_EVENT"] };
    show(<AppHomeDashboard workspaceSlug="ws" app={summary} />);
    expect(await screen.findByText("· process run closed to you")).toBeTruthy();
    expect(screen.getByText("· calendar event closed to you")).toBeTruthy();
  });

  it("shows before it is deleted what goes and what stays", async () => {
    preview = { deleted: [{ kind: "FORM_SUBMISSION", id: "s1" }], kept: [{ kind: "PROCESS_INSTANCE", id: "r1", message: "Stays: it is never deleted with the app." }, { kind: "PAGE", id: null, closed: true, message: NO_RIGHT }] };
    api.delete.mockResolvedValue({ id: "i1", deletedAt: at, deletedPrimitives: preview.deleted, keptPrimitives: preview.kept });
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Delete this record" }));
    const dialog = within(await screen.findByRole("dialog", { name: "Delete this record?" }));
    expect(await dialog.findByText("Nothing else is deleted with it.")).toBeTruthy();
    expect(api.delete).not.toHaveBeenCalled();
    fireEvent.click(dialog.getByRole("checkbox"));
    expect(await dialog.findByText("1 form answer")).toBeTruthy();
    expect(dialog.getByText(NO_RIGHT).parentElement!.textContent).toContain("1 page you cannot open");
    expect(dialog.getByText(/never deleted with the app/).parentElement!.textContent).toContain("1 process run");
    fireEvent.click(dialog.getByRole("button", { name: "Delete record" }));
    await waitFor(() => expect(push).toHaveBeenCalledWith("/co/ws/apps/my-app"));
    expect(api.delete).toHaveBeenCalledWith("/apps/a1/instances/i1?cascadePrimitives=all");
  });

  it("is not deleted while nobody knows what would go with it", async () => {
    const answers = api.get.getMockImplementation()!;
    api.get.mockImplementation(async (path: string) => {
      if (path.includes("/deletion-preview")) throw new ApiError("FORBIDDEN", "Instance delete requires app edit permission", 403);
      return answers(path);
    });
    open();
    fireEvent.click(await screen.findByRole("button", { name: "Delete this record" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Instance delete requires app edit permission");
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Delete record" }).disabled).toBe(true);
  });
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

  it("says before and after the deletion what goes and what stays", async () => {
    const kept: AppDeletionPreview["kept"] = [
      { kind: "PROJECT", id: "p-Open one", message: NO_RIGHT },
      { kind: "FORM", id: null, closed: true, message: NO_RIGHT },
      { kind: "PAGE", id: null, closed: true, message: NO_RIGHT },
      { kind: "PAGE", id: null, closed: true, message: NO_RIGHT },
      { kind: "WORKFLOW", id: "w9", message: "Stays: it is never deleted with the app." },
    ];
    preview = { deleted: [{ kind: "SUB_CALENDAR", id: "s1" }], kept };
    api.delete.mockResolvedValue({ id: "a1", deletedAt: at, deletedPrimitives: preview.deleted, keptPrimitives: kept });
    await open();
    fireEvent.click(screen.getByText("Delete this app"));
    expect(await screen.findByText("Nothing else is deleted with it.")).toBeTruthy();
    fireEvent.click(screen.getByRole("radio", { name: /every part of this app/ }));
    expect(await screen.findByText("1 calendar")).toBeTruthy();
    const stays = screen.getByText(NO_RIGHT).parentElement!;
    expect(within(stays).getAllByRole("listitem").map((line) => line.textContent)).toEqual(["project “Open one”", "1 form you cannot open", "2 pages you cannot open"]);
    fireEvent.click(screen.getByRole("button", { name: "Delete app" }));
    expect(await screen.findByText(/The app was deleted. Not deleted: project “Open one”, 1 form you cannot open, 2 pages you cannot open \(Stays, because your role/)).toBeTruthy();
    await waitFor(() => expect(push).toHaveBeenCalledWith("/co/ws/apps"));
    expect(api.delete).toHaveBeenCalledWith("/apps/a1?cascadePrimitives=all");
  });

  it("names who changed a wire last, and says why one does not run", async () => {
    shownWires = [wire("one", { savedByName: "Tarek", stopped: "The app's creator does not hold create projects" }), wire("two", { savedByName: null })];
    await open();
    expect(screen.getAllByText(/^Last changed by/).map((line) => line.textContent)).toEqual(["Last changed by Tarek"]);
    expect(screen.getByText("Does not run: The app's creator does not hold create projects.")).toBeTruthy();
  });

  it("says what a wire without a source listens to", async () => {
    await open();
    fireEvent.click(screen.getByTitle("New wire"));
    expect(screen.getByRole("option", { name: "Everything in the workspace that the app's creator may see" })).toBeTruthy();
  });

  it("offers nothing to change to somebody who may not edit the app, and does not ask for its permissions", async () => {
    canEdit = false;
    await open();
    for (const name of ["Rename", "Remove", "Edit", "Disable", "Delete"]) expect(screen.queryByTitle(name)).toBeNull();
    for (const name of [/Save|No changes/, "Delete this app", "Add", "Wire"]) expect(screen.queryByRole("button", { name })).toBeNull();
    expect(screen.getByRole("textbox", { name: "Name" }).matches(":disabled")).toBe(true);
    expect(screen.getByText(/You may not edit this app/)).toBeTruthy();
    expect(api.get.mock.calls.flat().filter((path) => /permissions|deletion-preview/.test(String(path)))).toEqual([]);
  });

  it("leaves who may edit and use the app to its creator", async () => {
    meId = "u2";
    await open();
    expect(await screen.findByText(/Only the person who made this app/)).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Edit permission" }).matches(":disabled")).toBe(true);
    expect(screen.getByRole("combobox", { name: "Use permission" }).matches(":disabled")).toBe(true);
    expect(screen.getByRole("textbox", { name: "Name" }).matches(":disabled")).toBe(false);
  });

  it("says why a list in the picker is closed, not that it is empty", async () => {
    const answers = api.get.getMockImplementation()!;
    api.get.mockImplementation(async (path: string) => {
      if (path.endsWith("/forms")) throw new ApiError("FORBIDDEN", "Your role does not include viewing forms.", 403);
      return answers(path);
    });
    await open();
    fireEvent.click(screen.getByRole("button", { name: "Add" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Your role does not include viewing forms.");
    expect(screen.queryByText(/in this workspace yet/)).toBeNull();
  });
});

it("names every kind that can be closed, and says nothing when everything was deleted", () => {
  expect(componentText({ kind: "FORM", label: null })).toBe("A form you cannot open");
  expect(componentText({ kind: "SUB_CALENDAR", label: null })).toBe("A calendar you cannot open");
  expect(keptText([], namesOfComponents(COMPONENTS))).toBeNull();
});
