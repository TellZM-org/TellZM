import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { FormFieldDef } from "@axon/shared-types";
import { FormRenderer } from "../FormRenderer";

const fields: FormFieldDef[] = [
  { key: "name", type: "text", label: "Name", required: false },
  { key: "email", type: "email", label: "Email", required: false },
];

function renderDraftForm(onSubmit: () => Promise<void>) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <FormRenderer
        fields={fields}
        layout={[]}
        settings={{ submitLabel: "Send" }}
        draftKey="public-visitor"
        onSubmit={onSubmit}
      />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("public form draft after submit", () => {
  it("clears draft on success and does not write the old answers back from a pending save", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    renderDraftForm(async () => {
      await onSubmit();
    });
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Prior Visitor" } });
    fireEvent.change(screen.getByLabelText("Email"), { target: { value: "prior@example.com" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(screen.getByText("Submitted successfully!")).toBeTruthy());
    expect(localStorage.getItem("axon.formdraft.public-visitor")).toBeNull();
    await waitFor(
      async () => {
        await new Promise((r) => setTimeout(r, 550));
        expect(localStorage.getItem("axon.formdraft.public-visitor")).toBeNull();
      },
      { timeout: 2000 },
    );
  });

});