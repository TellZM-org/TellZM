import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FormFieldDef } from "@axon/shared-types";
import { NewProcessDialog } from "../NewProcessDialog";
import { FormRenderer } from "../../forms/FormRenderer";

vi.mock("../../../hooks/useForms", () => ({
  useForms: () => ({ data: [{ id: "f1", name: "Intake", status: "published" }] }),
}));
vi.mock("../../../hooks/useBaseTables", () => ({
  useBaseTables: () => ({ data: [{ id: "t1", name: "Master" }] }),
}));
vi.mock("../../../hooks/useFormProcess", () => ({
  useCreateFormProcessTemplate: () => ({
    mutateAsync: vi.fn().mockResolvedValue({ templateId: "tpl-new" }),
    isPending: false,
  }),
}));

afterEach(cleanup);

describe("process UI polish", () => {
  it("Create + open editor reports the new template id and steps inputs stay inside their column", async () => {
    const onCreated = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <NewProcessDialog workspaceId="w1" ownerUserId="u1" open onClose={() => undefined} onCreated={onCreated} />
      </QueryClientProvider>,
    );
    fireEvent.change(screen.getByPlaceholderText("e.g. Vendor onboarding"), { target: { value: "Vendor flow" } });
    fireEvent.change(screen.getByDisplayValue("— select a published form —"), { target: { value: "f1" } });
    fireEvent.change(screen.getByDisplayValue("— select a data table —"), { target: { value: "t1" } });
    fireEvent.click(screen.getByRole("button", { name: "Create + open editor" }));
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith("tpl-new"));

    const stepsField: FormFieldDef = {
      key: "steps",
      type: "steps",
      label: "Steps",
      required: false,
      stepsConfig: { defaultCount: 2, perRow: 1 },
    };
    const { container } = render(
      <QueryClientProvider client={new QueryClient()}>
        <FormRenderer fields={[stepsField]} layout={[]} settings={{}} onSubmit={vi.fn()} />
      </QueryClientProvider>,
    );
    const input = container.querySelector('input[type="text"]');
    expect(input?.className).toContain("min-w-0");
  });
});