import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { formatFieldDisplayText, rowsOfView, type BaseField, type FilterOp, type FilterValue } from "@axon/shared-types";
import { exampleRowFilter } from "../../data-table-api/RowFilterField";
import { ColumnHeaderQuickFilter } from "../ColumnHeaderQuickFilter";
import { CellEditor } from "../CellEditor";
import { applyGroupBy } from "../helpers/applyGroupBy";

vi.mock("../../../hooks/useWorkspace", () => ({
  useWorkspaceMembers: () => ({ data: [{ userId: "u1", isActive: true, user: { name: null, email: "ada@example.com" } }] }),
}));

const options = [
  { id: "o1", label: "Open", color: "#111111" },
  { id: "o2", label: "Late", color: "#222222" },
  { id: "o3", label: "Late", color: "#333333" },
];
const field = (id: string, type: BaseField["type"], config: object = { type }): BaseField =>
  ({ id, tableId: "t", name: id, type, config, position: 0, isPrimary: false, deletedAt: null }) as unknown as BaseField;
const state = field("state", "select", { type: "select", options });
const tags = field("tags", "multi_select", { type: "multi_select", options });
const who = field("who", "user");
const due = field("due", "date");
const fields = [state, tags, who, due];
const rows = [
  { id: "a", values: { state: "o1", tags: ["o1", "o2"], who: { userId: "u1" }, due: "2026-05-06" } },
  { id: "b", values: { state: "o2", tags: ["o3"], due: "2026-05-06T00:00:00.000Z" } },
  { id: "c", values: { due: "2026-05-07" } },
];
const shown = (fieldId: string, op: FilterOp, value: FilterValue) =>
  rowsOfView({ filter: { op: "and", children: [{ fieldId, op, value }] }, sort: [] }, rows, fields).map((r) => r.id).join("");

afterEach(cleanup);

describe("rows of a view", () => {
  it.each<[string, FilterOp, FilterValue, string]>([
    ["state", "is", "o1", "a"],
    ["state", "is_any_of", ["o1", "o2"], "ab"],
    // As the old screen saved them: the label, and one value where a list belongs.
    ["state", "is", "Open", "a"],
    ["state", "is_any_of", "o1", "a"],
    ["tags", "contains_any", "Open", "a"],
    // Two options have this label: nobody knows which one is meant.
    ["state", "is", "Late", ""],
    ["who", "is", "u1", "a"],
    ["state", "is", null, ""],
    // The same day in both ways a day is stored.
    ["due", "on", "2026-05-06", "ab"],
    ["due", "after", "2026-05-06", "c"],
    ["due", "before", "2026-05-07", "ab"],
  ])("%s %s %j", (fieldId, op, value, expected) => {
    expect(shown(fieldId, op, value)).toBe(expected);
  });
});

describe("the filter of a column", () => {
  const open = (of: BaseField) => {
    const onApply = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ColumnHeaderQuickFilter field={of} workspaceId="w" existingLeaves={[]} onApply={onApply} onClear={vi.fn()} />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByTitle("Filter this column"));
    return { onApply, apply: () => fireEvent.click(screen.getByRole("button", { name: "Apply filter" })) };
  };

  it("offers the choices by name and takes the id; nothing happens without a choice", () => {
    const { onApply, apply } = open(state);
    apply();
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Value"), { target: { value: screen.getByRole<HTMLOptionElement>("option", { name: "Open" }).value } });
    apply();
    expect(onApply).toHaveBeenCalledWith({ fieldId: "state", op: "is", value: "o1" });
  });

  it("takes several choices where a list is compared", () => {
    const { onApply, apply } = open(tags);
    fireEvent.click(screen.getByLabelText("Open"));
    fireEvent.click(screen.getAllByLabelText("Late")[0]!);
    apply();
    expect(onApply).toHaveBeenCalledWith({ fieldId: "tags", op: "contains_any", value: ["o1", "o2"] });
  });

  it("offers the people", () => {
    const { onApply, apply } = open(who);
    fireEvent.change(screen.getByLabelText("Value"), { target: { value: "u1" } });
    expect(screen.getByRole("option", { name: "ada@example.com" })).toBeTruthy();
    apply();
    expect(onApply).toHaveBeenCalledWith({ fieldId: "who", op: "is", value: "u1" });
  });
});

it("people stand in groups under their names", () => {
  const groups = applyGroupBy(rows as never, { fieldId: "who" }, fields, "month", { u1: "Ada" });
  expect(groups.map((g) => [g.label, g.records.length])).toEqual([["(none)", 2], ["Ada", 1]]);
});

it("a person who is not in the list is Somebody, never an id: a guest's list does not hold everybody (spec 086)", () => {
  const value = { userId: "hidden-id" };
  render(
    <QueryClientProvider client={new QueryClient()}>
      <CellEditor field={who} value={value} readOnly workspaceId="w" onCommit={vi.fn()} />
    </QueryClientProvider>,
  );
  expect(screen.getByText("Somebody").title).toBe("Somebody");
  const row = { id: "r9", values: { who: value } };
  expect(applyGroupBy([row] as never, { fieldId: "who" }, fields, "month", { u1: "Ada" }).map((g) => g.label)).toEqual(["Somebody"]);
  expect(formatFieldDisplayText(value, who, { userLabels: { u1: "Ada" } })).toBe("Somebody");
});

it("a value as text: names, file names and the time of day", () => {
  const labels = { userLabels: { u1: "Ada" }, relationLabels: { "rel:r1": "First order" } };
  const text = (of: BaseField, value: unknown) => formatFieldDisplayText(value, of, labels);
  expect(text(tags, ["o1", "o2"])).toBe("Open;Late");
  expect(text(who, { userId: "u1" })).toBe("Ada");
  expect(text(field("rel", "relation"), "r1")).toBe("First order");
  expect(text(field("file", "attachment"), [{ filename: "plan.pdf", url: "/x" }])).toBe("plan.pdf");
  expect(text(field("at", "datetime"), "2026-05-06T10:45:00.000Z")).toContain("45");
});

it("the example of a row filter is made of the table's own fields", () => {
  expect(exampleRowFilter(fields)).toEqual({ op: "and", children: [{ fieldId: "state", op: "is", value: "o1" }] });
});
