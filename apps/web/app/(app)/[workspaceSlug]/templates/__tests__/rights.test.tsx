// @vitest-environment jsdom
/** Spec 088: a template is changed by its author, an owner or an admin, and made only from a page that one may edit. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ActionResultDTO } from "@axon/shared-types";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
const push = vi.hoisted(() => vi.fn());
vi.mock("../../../../../src/lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../../src/lib/api-client")>()),
  api,
}));
vi.mock("../../../../../src/hooks/useCompanySlug", () => ({ useCompanySlug: () => "co" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

import { ApiError } from "../../../../../src/lib/api-client";
import { routeParams } from "../../../../../src/__tests__/route-params";
import TemplatesPage from "../page";
import GalleryPage from "../gallery/page";
import TemplatePage from "../[templateId]/page";

let template: Record<string, unknown>;
let isGuest: boolean;
let editable: { id: string; title: string }[];
beforeEach(() => {
  template = { id: "t1", name: "Weekly", visibility: "workspace", status: "published", locale: "en", tags: [], mayChange: true, mayMakePublic: true, currentVersionData: { blocks: [], variables: [], actions: [], conditions: [] } };
  isGuest = false;
  editable = [{ id: "p1", title: "Mine" }];
  push.mockReset();
  Object.values(api).forEach((fn) => fn.mockReset().mockResolvedValue({}));
  api.get.mockImplementation(async (path: string) => {
    if (path === "/workspaces") return [{ id: "w1", slug: "ws" }];
    if (path === "/workspaces/w1/my-capabilities") return { capabilities: {}, teamRoles: [], personalRole: null, hasOpenProjects: true, isGuest };
    if (path === "/page-templates/t1") return template;
    if (path.startsWith("/workspaces/w1/pages?")) return { items: path.includes("mayEdit=1") ? editable : [...editable, { id: "p2", title: "Not mine" }], nextCursor: null };
    if (path.startsWith("/gallery/page-templates")) return { items: [{ id: "t1", name: "Weekly" }], nextCursor: null };
    if (path === "/page-template-categories") return [];
    return { items: [], nextCursor: null };
  });
});
afterEach(cleanup);

function show(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}
const button = (name: string | RegExp) => screen.queryByRole<HTMLButtonElement>("button", { name });

describe("the page of a template", () => {
  const open = async () => {
    show(<TemplatePage params={routeParams({ workspaceSlug: "ws", templateId: "t1" })} />);
    await screen.findByRole("heading", { name: "Weekly" });
  };

  it("offers nothing to change to somebody else, and says who may", async () => {
    template = { ...template, mayChange: false, mayMakePublic: false };
    await open();
    expect(button("Rename the template")).toBeNull();
    expect(button("Publish Version")).toBeNull();
    expect(screen.getByText("Only the person who made this template, an owner or an admin can change it.")).toBeTruthy();
    fireEvent.click(button("Settings")!);
    expect(button("Save Settings")).toBeNull();
    expect(screen.getByRole("textbox", { name: "Name" }).matches(":disabled")).toBe(true);
    fireEvent.click(button("Actions")!);
    expect(button(/Add/)!.matches(":disabled")).toBe(true);
    expect(button("Use Template")).toBeTruthy();
  });

  it("lets its author change it, but not make it public", async () => {
    template = { ...template, mayMakePublic: false };
    await open();
    expect(button("Publish Version")!.disabled).toBe(false);
    fireEvent.click(button("Settings")!);
    expect(button("Save Settings")!.disabled).toBe(false);
    expect(screen.getByRole<HTMLOptionElement>("option", { name: "Public" }).disabled).toBe(true);
    expect(screen.getByText("Only an owner or an admin can make a template public.")).toBeTruthy();
  });

  it("that is public gets a new version only from an owner or an admin", async () => {
    template = { ...template, visibility: "public", mayMakePublic: false };
    await open();
    expect(button("Publish Version")!.disabled).toBe(true);
    expect(screen.getByText(/This template is public/)).toBeTruthy();
  });

  it("is renamed with the keyboard, and a refusal is shown", async () => {
    api.patch.mockRejectedValue(new ApiError("FORBIDDEN", "Only an owner or an admin can make a template public.", 403));
    await open();
    fireEvent.click(button("Rename the template")!);
    const field = screen.getByRole("textbox", { name: "Template name" });
    fireEvent.change(field, { target: { value: "Monthly" } });
    fireEvent.keyDown(field, { key: "Enter" });
    expect((await screen.findByRole("alert")).textContent).toBe("Only an owner or an admin can make a template public.");
    expect(api.patch).toHaveBeenCalledWith("/page-templates/t1", { name: "Monthly" });
  });
});

describe("the dialog for a new template", () => {
  const open = async () => {
    show(<TemplatesPage params={routeParams({ workspaceSlug: "ws" })} />);
    await waitFor(() => expect(button("New Template")!.disabled).toBe(false));
    fireEvent.click(button("New Template")!);
  };

  it("offers only pages that the person may edit, and needs one", async () => {
    await open();
    expect(await screen.findByRole("option", { name: "Mine" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Not mine" })).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "Template name" }), { target: { value: "Copy" } });
    expect(button("Create")!.disabled).toBe(true);
    fireEvent.change(screen.getByRole("combobox", { name: "Made from page" }), { target: { value: "p1" } });
    fireEvent.click(button("Create")!);
    await waitFor(() => expect(api.post).toHaveBeenCalledWith("/workspaces/w1/page-templates", { name: "Copy", sourcePageId: "p1" }));
  });

  it("says when there is no such page, and shows a refusal", async () => {
    editable = [];
    await open();
    expect(await screen.findByText(/There is no page here that you may edit/)).toBeTruthy();
    cleanup();
    editable = [{ id: "p1", title: "Mine" }];
    api.post.mockRejectedValue(new ApiError("FORBIDDEN", "You can only make a template from a page that you may edit.", 403));
    await open();
    await screen.findByRole("option", { name: "Mine" });
    fireEvent.change(screen.getByRole("textbox", { name: "Template name" }), { target: { value: "Copy" } });
    fireEvent.change(screen.getByRole("combobox", { name: "Made from page" }), { target: { value: "p1" } });
    fireEvent.click(button("Create")!);
    expect((await screen.findByRole("alert")).textContent).toBe("You can only make a template from a page that you may edit.");
  });
});

describe.each([
  ["the gallery", () => <GalleryPage params={routeParams({ workspaceSlug: "ws" })} />],
  ["the page of a template", () => <TemplatePage params={routeParams({ workspaceSlug: "ws", templateId: "t1" })} />],
])("using a template from %s", (_place, page) => {
  const use = async (actions: ActionResultDTO[]) => {
    api.post.mockResolvedValue({ page: { id: "new", title: "Weekly" }, actions, warnings: [] });
    show(page());
    fireEvent.click(await screen.findByRole("button", { name: "Use Template" }));
    fireEvent.click(await screen.findByRole("button", { name: "Create" }));
  };

  it("opens the page when every step was done", async () => {
    await use([{ type: "create_project", status: "ok" }]);
    await waitFor(() => expect(push).toHaveBeenCalledWith("/co/ws/pages/new"));
    expect(api.post).toHaveBeenCalledWith("/page-templates/t1/instantiate", { variableValues: {}, workspaceId: "w1" });
  });

  it("names the steps that were not done before it opens the page", async () => {
    await use([
      { type: "create_project", status: "error", code: "FORBIDDEN", error: "Your role does not include creating projects." },
      { type: "create_routine", status: "ok", output: { leftOut: 3 } },
      { type: "create_table", status: "error", error: "Invalid `prisma.baseTable.create()` invocation" },
      { type: "create_tasks", status: "ok" },
    ]);
    const lines = (await screen.findAllByRole("listitem")).map((line) => line.textContent);
    expect(lines).toEqual([
      "Create a project: Your role does not include creating projects.",
      "Create a routine: 3 people were left out, because they are no active members of this workspace.",
      "Create a data table: this did not work.",
    ]);
    expect(push).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Open the page" }));
    expect(push).toHaveBeenCalledWith("/co/ws/pages/new");
  });

  it("shows a refusal, and is not offered to a guest", async () => {
    await use([]);
    cleanup();
    push.mockReset();
    api.post.mockRejectedValue(new ApiError("NOT_FOUND", "Template not found", 404));
    show(page());
    fireEvent.click(await screen.findByRole("button", { name: "Use Template" }));
    fireEvent.click(await screen.findByRole("button", { name: "Create" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Template not found");
    cleanup();
    isGuest = true;
    show(page());
    await screen.findAllByText("Weekly");
    await waitFor(() => expect(button("Use Template")).toBeNull());
  });
});
