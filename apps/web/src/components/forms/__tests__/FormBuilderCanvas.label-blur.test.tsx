import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { FormFieldDef } from "@axon/shared-types";
import { FormBuilderCanvas } from "../FormBuilderCanvas";

vi.mock("../../../hooks/useOptionSources", () => ({ useOptionSources: () => ({ data: [] }) }));
vi.mock("../../../hooks/useCompanySlug", () => ({ useCompanySlug: () => "" }));

const baseField: FormFieldDef = {
  key: "field_1",
  label: "Old",
  type: "text",
  required: false,
  options: [],
  width: "full",
};

describe("FormBuilderCanvas label blur", () => {
  it("persists label and key together when the box is left immediately", () => {
    const onUpdate = vi.fn();
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={client}>
        <FormBuilderCanvas fields={[baseField]} layout={[]} settings={{}} onUpdate={onUpdate} />
      </QueryClientProvider>,
    );
    const input = screen.getByDisplayValue("Old");
    fireEvent.change(input, { target: { value: "Customer Name" } });
    fireEvent.blur(input);
    expect(onUpdate).toHaveBeenCalledWith({
      fields: [expect.objectContaining({ label: "Customer Name", key: "customer_name" })],
    });
  });
});
