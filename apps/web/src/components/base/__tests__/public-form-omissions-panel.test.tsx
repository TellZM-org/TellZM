import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { BaseField, BaseView } from "@axon/shared-types";
import { ViewSettingsPanel } from "../ViewSettingsPanel";

const relationField: BaseField = {
  id: "rel",
  tableId: "t1",
  name: "Linked",
  type: "relation",
  config: { type: "relation", targetTableId: "t2", cardinality: "single" },
  position: 1,
  isPrimary: false,
  deletedAt: null,
};

const personField: BaseField = { ...relationField, id: "who", name: "Owner", type: "user", config: { type: "user" } };

const view: BaseView = {
  id: "v1",
  workspaceId: "ws1",
  source: { kind: "custom", id: "t1" },
  name: "Form view",
  type: "form",
  privacy: "workspace",
  createdById: "u1",
  createdAt: "",
  updatedAt: "",
  deletedAt: null,
  config: {
    filter: { op: "and", children: [] },
    sort: [],
    groupBy: null,
    visibleFieldIds: ["who", "rel"],
    typeConfig: {
      type: "form",
      requiresAuth: false,
      visibleFieldIds: ["who", "rel"],
      token: "abc",
    },
  },
};

afterEach(cleanup);

describe("public form publisher hints", () => {
  it("names the fields a visitor does not see, with the reason, and no others", () => {
    render(
      <ViewSettingsPanel
        publishing={{ publish: vi.fn(), unpublish: vi.fn(), refusal: undefined }}
        view={view}
        fields={[personField, relationField]}
        open
        onOpenChange={() => {}}
        onSave={vi.fn()}
      />,
    );
    const panel = screen.getByText(/Hidden from visitors/i).parentElement;
    expect(panel).not.toBeNull();
    const scope = within(panel!);
    expect(scope.getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "Owner — person fields are not shown to visitors",
    ]);
  });
});
