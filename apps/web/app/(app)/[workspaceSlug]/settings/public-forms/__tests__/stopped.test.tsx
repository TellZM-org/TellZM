// @vitest-environment jsdom
/** Spec 088: what stopped because its maker lost a right says so, and an administrator takes it over; integrations are read by everybody and changed with the right. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const api = vi.hoisted(() => ({ get: vi.fn(), getWithMeta: vi.fn(), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() }));
vi.mock("../../../../../../src/lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../../../src/lib/api-client")>()),
  api,
}));
vi.mock("../../../../../../src/hooks/useCompanySlug", () => ({ useCompanySlug: () => "co" }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }), useParams: () => ({ workspaceSlug: "ws" }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/" }));

import { ApiList } from "../../../../../../src/components/data-table-api/ApiList";
import { ManageApiDialog } from "../../../../../../src/components/data-table-api/ManageApiDialog";
import { ApiError } from "../../../../../../src/lib/api-client";
import IntegrationsPage from "../../../integrations/page";
import PublicFormsPage from "../page";

const stopped = { message: "Stopped: Lena no longer has the contributor role in the space Garden.", makerName: "Lena" };
const dataApi = {
  id: "a1", workspaceId: "w1", tableId: "t1", name: "Plants", description: null, token: "tok", endpointUrl: "https://example.com/d/tok", accessMode: "authenticated",
  exposedFieldIds: [], queryableFieldIds: [], status: "active", disabledReason: null, publicAcknowledged: false, maxPageSize: null, requestCount: 0, lastAccessedAt: null,
  writeOperations: ["create"], writableFieldIds: [], requiredWritableFieldIds: [], anonymousWriteAcknowledged: false, dailyWriteQuota: null, writeCount: 0, lastWriteAt: null,
  cacheTtlSeconds: 600, cachePurgedAt: null, rateLimitPerMin: null, edgeCacheSeconds: null, allowlistIps: null, createdBy: { id: "u2", name: "Lena" }, createdAt: "2026-01-01T00:00:00.000Z", stopped,
};
let administrator: boolean;
let capabilities: Record<string, unknown>;
beforeEach(() => {
  administrator = false;
  capabilities = {};
  vi.stubGlobal("confirm", () => true);
  Object.values(api).forEach((fn) => fn.mockReset().mockResolvedValue({}));
  api.getWithMeta.mockResolvedValue({ data: [{ id: "e1", name: "Orders", secret: null, secretHidden: true, url: null, events: ["*"], isInbound: true, isActive: true, requireSignature: true, createdAt: "" }], meta: {} });
  api.get.mockImplementation(async (path: string) => {
    if (path === "/workspaces") return [{ id: "w1", slug: "ws" }];
    if (path === "/users/me") return { id: "me" };
    if (path === "/workspaces/w1/my-capabilities") return { capabilities, teamRoles: [], personalRole: null, hasOpenProjects: true, administrator, fullRights: administrator };
    if (path === "/workspaces/w1/published-forms") return [{ viewId: "v1", viewName: "Visits", spaceId: "s1", spaceName: "Garden", publishedAt: null, submissionCount: 2, url: "https://example.com/f", stopped }];
    if (path === "/data-table-apis/a1") return dataApi;
    if (path === "/data-table-apis/a1/usage") return { requestCount: 0, lastAccessedAt: null, writeCount: 0, lastWriteAt: null, recent: [] };
    if (path.startsWith("/data-table-apis/a1/insights")) return null;
    if (path === "/base-tables/t1/apis") return [dataApi];
    if (path === "/base-tables/t1") return { id: "t1", fields: [] };
    if (path === "/workspaces/w1/integrations") return [{ id: "i1", provider: "GITHUB", name: "Code", isActive: true, archivedAt: null, lastSyncAt: null, syncStatus: null, config: {}, mappings: [] }];
    return [];
  });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const show = (ui: React.ReactNode) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>);

it("a public form that stopped says why; only an administrator takes it over", async () => {
  show(<PublicFormsPage />);
  expect((await screen.findByText(/no longer has the contributor role/)).textContent).toContain("It takes no answers.");
  expect(screen.queryByRole("button", { name: "Take over" })).toBeNull();
  cleanup();
  administrator = true;
  show(<PublicFormsPage />);
  fireEvent.click(await screen.findByRole("button", { name: "Take over" }));
  await waitFor(() => expect(api.post).toHaveBeenCalledWith("/base-views/v1/publish", { acknowledged: true }));
});

it("a data API of somebody else is read only; an administrator takes over one that stopped", async () => {
  show(<ApiList tableId="t1" />);
  expect(await screen.findByText("Stopped")).toBeTruthy();
  cleanup();
  show(<ManageApiDialog apiId="a1" onOpenChange={() => {}} />);
  expect((await screen.findByRole("note")).textContent).toContain("Only the person who made it, an owner or an admin can change it.");
  expect(screen.queryByRole("button", { name: /Delete endpoint|Disable|Edit|Take over|Issue key/ })).toBeNull();
  expect(screen.getByLabelText("Name").closest("fieldset")!.disabled).toBe(true);
  expect(api.get.mock.calls.some(([path]) => /keys|insights/.test(String(path)))).toBe(false);
  cleanup();
  administrator = true;
  show(<ManageApiDialog apiId="a1" onOpenChange={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: "Take over" }));
  await waitFor(() => expect(api.post).toHaveBeenCalledWith("/data-table-apis/a1/take-over"));
});

it("integrations are changed only with the right, and a refusal of the server is shown", async () => {
  show(<IntegrationsPage />);
  expect((await screen.findAllByText(/Your role does not include managing integrations/)).length).toBeGreaterThan(0);
  await screen.findByText("Code");
  await screen.findByText("Orders");
  for (const name of [/^Add/, /New Endpoint/, "Delete Orders"]) expect(screen.getByRole<HTMLButtonElement>("button", { name }).matches(":disabled"), String(name)).toBe(true);
  fireEvent.click(screen.getByTitle("Configure"));
  expect((await screen.findByRole("button", { name: /New mapping/ })).matches(":disabled")).toBe(true);
  cleanup();
  capabilities = { manage_integrations: true };
  api.post.mockRejectedValue(new ApiError("FORBIDDEN", "No.", 403));
  show(<IntegrationsPage />);
  fireEvent.click(await screen.findByTitle("Sync now"));
  expect((await screen.findByRole("alert")).textContent).toBe("No.");
});
