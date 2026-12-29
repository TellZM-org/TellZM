import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import FormDetailPage from "../page";

const api = vi.hoisted(() => ({ get: vi.fn(), patch: vi.fn(), post: vi.fn(), delete: vi.fn() }));
vi.mock("../../../../../../src/lib/api-client", async (original) => ({ ...(await original<object>()), api }));
vi.mock("next/navigation", () => ({
  useParams: () => ({ workspaceSlug: "main", formId: "f1" }),
  useRouter: () => ({ push: vi.fn() }),
  usePathname: () => "/main/forms/f1",
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("../../../../../../src/hooks/useWorkspace", () => ({ useWorkspaceBySlug: () => ({ data: { id: "w1" } }) }));
const right = vi.hoisted(() => ({ mayEdit: true }));
vi.mock("../../../../../../src/hooks/useCapabilities", () => ({ useReach: () => () => (right.mayEdit ? undefined : "Not yours.") }));
vi.mock("../../../../../../src/hooks/useCompanySlug", () => ({ useCompanySlug: () => "acme" }));
vi.mock("../../../../../../src/components/assignments/AssignedToCard", () => ({ AssignedToCard: () => null }));

const stored = {
  id: "f1", name: "Order", description: "", status: "draft", tableId: "t1", submissionCount: 0, settings: {}, layout: [],
  fields: [{ key: "taste", type: "select", label: "Taste", required: false, options: ["Herb", "Mint"] }],
};
let server: typeof stored;

beforeEach(() => {
  right.mayEdit = true;
  server = structuredClone(stored);
  api.get.mockReset().mockImplementation(async (path: string) => (path === "/forms/f1" ? structuredClone(server) : []));
  api.patch.mockReset().mockImplementation(async (_path: string, data: Partial<typeof stored>) => {
    Object.assign(server, structuredClone(data));
  });
  api.post.mockReset().mockResolvedValue({});
});
afterEach(cleanup);

async function open() {
  const view = render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <FormDetailPage />
    </QueryClientProvider>,
  );
  return { ...view, name: await screen.findByDisplayValue("Order") };
}

/** Types the text letter by letter, with a moment for the screen after each. */
async function type(box: HTMLElement, text: string) {
  fireEvent.focus(box);
  for (let i = 1; i <= text.length; i++) {
    fireEvent.change(box, { target: { value: text.slice(0, i) } });
    await act(() => new Promise((done) => setTimeout(done, 5)));
  }
}

it("typing sends one request, when the box is left, with the whole text", async () => {
  const { name } = await open();
  await type(name, "Order for the kitchen");
  expect(api.patch).not.toHaveBeenCalled();
  fireEvent.blur(name);
  await waitFor(() => expect(server.name).toBe("Order for the kitchen"));
  expect(api.patch).toHaveBeenCalledTimes(1);
  expect(name).toHaveValue("Order for the kitchen");
});

it("leaving the page saves what is still waiting", async () => {
  const { name, unmount } = await open();
  await type(name, "Left early");
  unmount();
  await waitFor(() => expect(server.name).toBe("Left early"), { timeout: 10_000 });
});

it("a failed save is kept and sent with the next one", async () => {
  const { name } = await open();
  api.patch.mockRejectedValueOnce(new Error("Too many requests"));
  await type(name, "Second name");
  fireEvent.blur(name);
  await waitFor(() => expect(api.patch).toHaveBeenCalledTimes(1));
  expect(name).toHaveValue("Second name");
  const description = screen.getByPlaceholderText("Add description...");
  await type(description, "For lunch");
  fireEvent.blur(description);
  await waitFor(() => expect(server).toMatchObject({ name: "Second name", description: "For lunch" }));
});

it("publishing saves the last changes first", async () => {
  const { name } = await open();
  await type(name, "Final");
  fireEvent.blur(name);
  fireEvent.click(screen.getByRole("button", { name: "Publish" }));
  await waitFor(() => expect(api.post).toHaveBeenCalled());
  expect(server.name).toBe("Final");
});

it("a person who may only view gets no editor: nothing to change, no Publish, and nothing is sent", async () => {
  right.mayEdit = false;
  const { name, container } = await open();
  expect(screen.getByText(/You can view this form/)).toBeTruthy();
  expect(name).toHaveAttribute("readonly");
  expect(screen.queryByRole("button", { name: "Publish" })).toBeNull();
  const builder = container.querySelector("fieldset");
  expect(builder).toBeTruthy();
  expect(builder).toBeDisabled();
  await type(name, "Changed anyway");
  fireEvent.blur(name);
  await act(() => new Promise((done) => setTimeout(done, 50)));
  expect(api.patch).not.toHaveBeenCalled();
});

it("says when the answers to the form are refused, instead of 'No submissions yet'", async () => {
  const { ApiError } = await import("../../../../../../src/lib/api-client");
  api.get.mockImplementation(async (path: string) => {
    if (path === "/forms/f1") return structuredClone(server);
    if (path === "/forms/f1/submissions") throw new ApiError("FORBIDDEN", "no", 403);
    return [];
  });
  await open();
  fireEvent.click(screen.getByRole("button", { name: /Submissions/ }));
  expect(await screen.findByText("Your role does not let you see the answers to this form.")).toBeTruthy();
  expect(screen.queryByText("No submissions yet")).toBeNull();
});
