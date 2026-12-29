// @vitest-environment jsdom
/** A form on a page can make its own table: the columns go into that table, in the form the server takes. */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const api = vi.hoisted(() => ({ get: vi.fn(), post: vi.fn() }));
vi.mock("../../../../lib/api-client", async (importOriginal) => ({ ...(await importOriginal<typeof import("../../../../lib/api-client")>()), api }));
vi.mock("next/navigation", () => ({ useParams: () => ({ workspaceSlug: "ws" }) }));

import { FormConfigPanel } from "../FormConfigPanel";

beforeEach(() => {
  api.get.mockImplementation(async (path: string) => (path === "/workspaces" ? [{ id: "w1", slug: "ws" }] : []));
  api.post.mockReset().mockImplementation(async (path: string, body: { name: string }) =>
    path.endsWith("/fields") ? { id: `col-${body.name}` } : { id: "t1", name: body.name, primaryFieldId: "col-primary" });
});
afterEach(cleanup);

it("makes the table with its columns and saves the form with them", async () => {
  const onSave = vi.fn();
  render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><FormConfigPanel onSave={onSave} onClose={() => {}} /></QueryClientProvider>);
  await waitFor(() => expect(api.get).toHaveBeenCalledWith("/workspaces/w1/base-tables"));
  fireEvent.click(screen.getByRole("button", { name: /new table/i }));
  fireEvent.change(screen.getByPlaceholderText(/^Table name/), { target: { value: "Requests" } });
  fireEvent.change(screen.getByPlaceholderText("Field name"), { target: { value: "Name" } });
  fireEvent.click(screen.getByRole("button", { name: /add field/i }));
  fireEvent.change(screen.getAllByPlaceholderText("Field name")[1]!, { target: { value: "Urgent" } });
  fireEvent.change(screen.getAllByRole("combobox")[1]!, { target: { value: "checkbox" } });
  fireEvent.click(screen.getByRole("button", { name: "Create Table & Save" }));

  await waitFor(() => expect(onSave).toHaveBeenCalled());
  expect(api.post.mock.calls).toEqual([
    ["/workspaces/w1/base-tables", { name: "Requests" }],
    ["/base-tables/t1/fields", { name: "Urgent", type: "checkbox", config: { type: "checkbox" } }],
  ]);
  expect(onSave.mock.calls[0]![0]).toMatchObject({
    targetId: "t1",
    fieldMappings: [{ formFieldKey: "name", targetFieldId: "col-primary" }, { formFieldKey: "urgent", targetFieldId: "col-Urgent" }],
  });
});
