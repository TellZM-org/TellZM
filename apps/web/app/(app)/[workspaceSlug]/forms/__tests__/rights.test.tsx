// @vitest-environment jsdom
/** Spec 088: the answers follow the reach of "Manage Form Submissions", and only a published form is filled in. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn(), patch: vi.fn(), delete: vi.fn() }));
vi.mock("../../../../../src/lib/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../../src/lib/api-client")>()),
  api,
}));
vi.mock("../../../../../src/hooks/useCompanySlug", () => ({ useCompanySlug: () => "co" }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }), useParams: () => ({ workspaceSlug: "ws", formId: "f1" }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/co/ws/forms/f1",
}));

import FormBlock from "../../../../../src/components/pages/blocks/FormBlock";
import { ToastProvider } from "../../../../../src/components/ui/Toast";
import { ApiError } from "../../../../../src/lib/api-client";
import FillPage from "../[formId]/fill/page";
import FormPage from "../[formId]/page";

const NOT_PUBLISHED = "This form is not published, so it takes no answers.";
let status: string;
let maker: string;
let capabilities: Record<string, unknown>;
beforeEach(() => {
  status = "published";
  maker = "u2";
  capabilities = { edit_forms: "own", delete_forms: "own", manage_form_submissions: "own", submit_forms: true };
  Object.values(api).forEach((fn) => fn.mockReset().mockResolvedValue({}));
  api.get.mockImplementation(async (path: string) => {
    if (path === "/workspaces") return [{ id: "w1", slug: "ws", companyId: null }];
    if (path === "/users/me") return { id: "me" };
    if (path === "/workspaces/w1/my-capabilities") return { capabilities, teamRoles: [], personalRole: null, hasOpenProjects: true };
    if (path === "/forms/f1") return {
      id: "f1", workspaceId: "w1", createdById: maker, name: "Order", description: "", status, tableId: "t1", tableName: "Orders", submissionCount: 1, settings: {}, layout: [], links: [], assignedToCompanyId: null,
      fields: [{ key: "taste", type: "text", label: "Taste", required: false }],
    };
    if (path.startsWith("/forms/f1/submissions")) return { items: [{ id: "a1", values: { taste: "Mint" }, submitterId: "u3", submitterName: "Ada", isAnonymous: false, createdAt: "2026-01-01T00:00:00.000Z" }] };
    if (path === "/forms/f1/public") return { enabled: false, published: true, publicUrl: null, dailySubmissionQuota: null };
    return [];
  });
});
afterEach(cleanup);

const show = (ui: React.ReactNode) =>
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ToastProvider>{ui}</ToastProvider></QueryClientProvider>);

it("the answers to a colleague's form are not asked for, and the page says why", async () => {
  show(<FormPage />);
  expect((await screen.findByRole("note")).textContent).toContain("only for your own forms");
  fireEvent.click(screen.getByRole("button", { name: /Submissions/ }));
  expect(screen.getByText("You cannot see the answers to this form. Your role allows this only for your own forms.")).toBeTruthy();
  expect(api.get.mock.calls.some(([path]) => String(path).includes("/submissions"))).toBe(false);
});

it("a refused deletion of an answer is shown", async () => {
  maker = "me";
  api.delete.mockRejectedValue(new ApiError("FORBIDDEN", "Not yours", 403));
  show(<FormPage />);
  fireEvent.click(await screen.findByRole("button", { name: /Submissions/ }));
  fireEvent.click(await screen.findByRole("button", { name: "Delete this answer" }));
  await waitFor(() => expect(document.body.textContent).toContain("Not yours"));
});

it("switching on the public link says what visitors will miss", async () => {
  maker = "me";
  api.post.mockResolvedValue({ enabled: true, published: true, publicUrl: "https://example.test/f", dailySubmissionQuota: null, warnings: ["The list of members is not shown to visitors."] });
  show(<FormPage />);
  fireEvent.click(await screen.findByRole("button", { name: /Public Form/ }));
  const onOff = await screen.findByRole<HTMLButtonElement>("switch");
  await waitFor(() => expect(onOff.disabled).toBe(false));
  fireEvent.click(onOff);
  expect(await screen.findByText("The list of members is not shown to visitors.")).toBeTruthy();
});

it("a draft cannot be filled in, on its page or inside another", async () => {
  status = "draft";
  show(<FillPage />);
  expect((await screen.findByRole("note")).textContent).toBe(NOT_PUBLISHED);
  expect(screen.queryByRole("button", { name: /Submit/ })).toBeNull();
  cleanup();
  show(<FormBlock blockId="b1" pageId="p1" props={{ formId: "f1" } as never} />);
  expect((await screen.findByRole("note")).textContent).toBe(NOT_PUBLISHED);
  expect(screen.getByRole<HTMLButtonElement>("button", { name: /Submit/ }).disabled).toBe(true);
});

it("without the right to fill in forms the page says so", async () => {
  capabilities.submit_forms = false;
  show(<FillPage />);
  expect((await screen.findByRole("note")).textContent).toBe("Your role does not include filling in forms.");
});

it("a form made on a page sends its answers as the server reads them, and shows the server's reason", async () => {
  const props = { targetType: "base_table", targetId: "t1", fields: [{ key: "taste", type: "text", label: "Taste", required: true }], fieldMappings: [] };
  api.post.mockRejectedValue(new ApiError("CONFLICT", "This form cannot save answers at the moment. Tell the owner of the page.", 409));
  show(<FormBlock blockId="b1" pageId="p1" props={props as never} />);
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Mint" } });
  fireEvent.click(screen.getByRole("button", { name: "Submit" }));
  expect((await screen.findByRole("alert")).textContent).toBe("This form cannot save answers at the moment. Tell the owner of the page.");
  expect(api.post).toHaveBeenCalledWith("/pages/p1/blocks/b1/submit", { values: { taste: "Mint" } });
});
