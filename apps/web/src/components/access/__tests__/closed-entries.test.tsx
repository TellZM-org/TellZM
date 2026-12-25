// @vitest-environment jsdom
/** Spec 086 T048: entries about closed projects stay in lists, without a name and without a way in. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { BaseField } from "@axon/shared-types";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
const nav = vi.hoisted(() => ({ assignLocation: vi.fn() }));
vi.mock("../../../lib/navigate", () => nav);
vi.mock("../../../lib/socket", () => ({ useSocketEvent: vi.fn(), useSocketReconnect: vi.fn() }));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("../../../lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/api-client")>()),
  api,
}));

import { ApiError } from "../../../lib/api-client";
import { RelationPicker } from "../../base/RelationPicker";
import { NotificationCenter } from "../../layout/NotificationCenter";
import { EmbedBlock } from "../../pages/blocks/EmbedBlock";
import PermissionAuditLog from "../../permissions/PermissionAuditLog";
import RoleAuditLog from "../../roles/PermissionAuditLog";

beforeEach(() => {
  Object.values(api).forEach((fn) => fn.mockReset().mockResolvedValue([]));
  nav.assignLocation.mockReset();
  vi.stubGlobal("IntersectionObserver", class { observe() {} disconnect() {} });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function show(ui: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

describe("closed entries", () => {
  it("a notification leads nowhere and shows nothing of what the server sent", async () => {
    const entry = { id: "n1", type: "x", title: "ZZCLOSED", body: "ZZCLOSED", data: { url: "/w/projects/p1" }, isRead: false, createdAt: new Date().toISOString() };
    api.get.mockResolvedValue({ items: [{ ...entry, closed: true }, { ...entry, id: "n2", title: "Open one", body: null }], unreadCount: 2 });
    api.patch.mockResolvedValue({});
    const { container } = show(<NotificationCenter />);
    fireEvent.click(container.querySelector("button")!);
    fireEvent.click(await screen.findByText("About a project you cannot open"));
    expect(document.body.textContent).not.toContain("ZZCLOSED");
    expect(api.patch).toHaveBeenCalledWith("/notifications/n1/read", {});
    expect(nav.assignLocation).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Open one"));
    expect(nav.assignLocation).toHaveBeenCalledWith("/w/projects/p1");
  });

  it("a relation stays, without a name and without a button to remove it", async () => {
    const field: BaseField = {
      id: "f", tableId: "tb", name: "Task", type: "relation", position: 0, isPrimary: false, deletedAt: null,
      config: { type: "relation", targetTableId: "", targetType: "task", cardinality: "many_to_many" },
    };
    api.get.mockImplementation((path: string) =>
      Promise.resolve(
        path.startsWith("/cross-entity-links")
          ? [
              { link: { id: "l1", entityId: null, entityType: "task" }, entity: { closed: true } },
              { link: { id: "l2", entityId: "t2", entityType: "task" }, entity: { id: "t2", name: "Open task", type: "task" } },
              { link: { id: "l3", entityId: "t3-deleted", entityType: "task" }, entity: null },
            ]
          : [],
      ),
    );
    show(<RelationPicker field={field} value={null} recordId="r" workspaceId="w" onCommit={vi.fn()} />);
    const closed = await screen.findByText("a task in a project you cannot open");
    expect(closed.querySelector("[role=button]")).toBeNull();
    expect(screen.getByText("Open task").querySelector("[role=button]")).toBeTruthy();
  });

  it.each([
    ["the server's refusal", () => Promise.reject(new ApiError("NOT_FOUND", "Not found", 404))],
    ["a closed entry", () => Promise.resolve({ closed: true })],
  ])("an embed on a page: %s", async (_name, answer) => {
    api.get.mockImplementation(answer);
    const block = { id: "b", type: "embed", content: null, props: { sourceType: "project", sourceId: "p1" }, direction: "ltr", pageId: "pg" };
    show(<EmbedBlock block={block} onUpdate={vi.fn()} />);
    expect(await screen.findByText(/This content is not available/)).toBeTruthy();
    expect(screen.queryByText("Try again")).toBeNull();
  });

  it("an embed that failed for another reason can still be tried again", async () => {
    api.get.mockRejectedValue(new ApiError("INTERNAL", "Broken", 500));
    const block = { id: "b", type: "embed", content: null, props: { sourceType: "project", sourceId: "p1" }, direction: "ltr", pageId: "pg" };
    show(<EmbedBlock block={block} onUpdate={vi.fn()} />);
    expect(await screen.findByText("Try again")).toBeTruthy();
  });

  it("the two lists of permission changes", async () => {
    api.get.mockResolvedValue([{ id: "a", action: "GRANT", actorName: "Olaf", subjectName: "Lena", resourceType: "PROJECT", oldLevel: null, newLevel: "VIEW", createdAt: new Date().toISOString(), closed: true }]);
    show(<PermissionAuditLog workspaceId="w" />);
    expect(await screen.findByText("a project you cannot open")).toBeTruthy();
    cleanup();
    api.get.mockResolvedValue([
      { id: "a", actor: null, actorId: "o", roleAction: null, targetType: "PROJECT", targetId: null, resourceType: "PROJECT", before: { view_projects: "team", edit_tasks: "own" }, after: { view_projects: "own", edit_tasks: "team" }, createdAt: new Date().toISOString(), closed: true },
    ]);
    show(<RoleAuditLog workspaceId="w" />);
    expect(await screen.findByText("a project you cannot open")).toBeTruthy();
    expect(screen.getByText("Own only: projects they were added to")).toBeTruthy();
    expect(screen.getByText("View Projects")).toBeTruthy();
  });
});
