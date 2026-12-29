import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BaseField, BaseView } from "@axon/shared-types";
import { ViewSettingsPanel } from "../ViewSettingsPanel";

const fields: BaseField[] = [
  { id: "f-name", tableId: "t1", name: "Name", type: "text", config: { type: "text" }, position: 0, isPrimary: false, deletedAt: null },
];

const emptySortView: BaseView = {
  id: "v1",
  workspaceId: "ws1",
  source: { kind: "custom", id: "t1" },
  name: "All",
  type: "table",
  privacy: "workspace",
  createdById: "u1",
  createdAt: "",
  updatedAt: "",
  deletedAt: null,
  config: {
    filter: { op: "and", children: [] },
    sort: [],
    groupBy: null,
    visibleFieldIds: ["f-name"],
    typeConfig: { type: "table" },
  },
};

afterEach(cleanup);

describe("ViewSettingsPanel sort row", () => {
  it('shows "Order of creation" with no sort and saves field plus direction when chosen', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(
      <ViewSettingsPanel
        publishing={{ publish: vi.fn(), unpublish: vi.fn(), refusal: undefined }}
        view={emptySortView}
        fields={fields}
        open
        onOpenChange={() => undefined}
        onSave={onSave}
      />,
    );
    expect(screen.getByText(/Order of creation — no sort applied/i)).toBeTruthy();
    fireEvent.click(screen.getByText("Add sort"));
    fireEvent.change(screen.getByDisplayValue("Order of creation"), { target: { value: "f-name" } });
    fireEvent.click(screen.getByRole("button", { name: /Save view/i }));
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    const patch = onSave.mock.calls[0]![0] as { config: { sort: Array<{ fieldId: string; direction: string }> } };
    expect(patch.config.sort).toEqual([{ fieldId: "f-name", direction: "asc" }]);
  });
});