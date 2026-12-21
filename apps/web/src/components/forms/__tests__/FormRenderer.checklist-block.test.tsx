import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { FormFieldDef } from "@axon/shared-types";
import { FormRenderer } from "../FormRenderer";

const checklistField: FormFieldDef = {
  key: "prep",
  type: "checklist",
  label: "Prep",
  required: false,
  checklistConfig: {
    blockSubmitUntilComplete: true,
    items: [
      { label: "Must one", mandatory: true },
      { label: "Optional", mandatory: false },
      { label: "Must two", mandatory: true },
    ],
  },
};

beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("checklist block submit", () => {
  it("refuses submit until every mandatory item is checked and shows progress at the field", async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <QueryClientProvider client={new QueryClient()}>
        <FormRenderer
          fields={[checklistField]}
          layout={[]}
          settings={{ submitLabel: "Send" }}
          onSubmit={onSubmit}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => {
      expect(screen.getByRole("alert")).toHaveTextContent("0/2 mandatory items complete");
    });
    expect(onSubmit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Must one"));
    fireEvent.click(screen.getByText("Must two"));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalled());
  });
});