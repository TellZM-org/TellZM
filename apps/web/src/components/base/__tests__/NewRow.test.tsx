// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BaseField, FieldTypeConfig } from "@axon/shared-types";
import { TableGrid } from "../TableGrid";

const field = (id: string, name: string, config: FieldTypeConfig): BaseField =>
  ({ id, tableId: "t", name, type: config.type, config, position: 0, isPrimary: false, deletedAt: null });
const fields = [
  field("name", "Name", { type: "text" }),
  field("price", "Price", { type: "number" }),
  field("tags", "Tags", { type: "multi_select", options: [{ id: "o1", label: "Fresh", color: "#34D399" }] }),
];

const onCreate = vi.fn();
let name: HTMLElement;
let price: HTMLElement;
const settle = () => act(() => void vi.advanceTimersByTime(5));
/** As a browser does it: the press, then the old field loses the focus, then the new one gets it. */
function clickInto(target: HTMLElement) {
  fireEvent.mouseDown(target);
  if (document.activeElement !== document.body) (document.activeElement as HTMLElement).blur();
  target.focus();
  settle();
}

beforeEach(() => {
  vi.useFakeTimers();
  onCreate.mockClear();
  render(
    <>
      <TableGrid fields={fields} records={[]} onRecordCreate={onCreate} />
      <button type="button">elsewhere</button>
    </>,
  );
  [name, price] = [screen.getByRole("textbox"), screen.getByRole("spinbutton")] as [HTMLElement, HTMLElement];
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the empty row at the end of a table", () => {
  it("is saved once with every cell when the person clicks elsewhere", () => {
    clickInto(name);
    fireEvent.change(name, { target: { value: "Chair" } });
    clickInto(price);
    fireEvent.change(price, { target: { value: "12" } });
    expect(onCreate).not.toHaveBeenCalled();
    clickInto(screen.getByText("elsewhere"));
    expect(onCreate.mock.calls).toEqual([[{ name: "Chair", price: 12 }]]);
    expect((name as HTMLInputElement).value).toBe("");
  });

  it("is not saved by a button of the row that does not take the focus", () => {
    clickInto(name);
    fireEvent.change(name, { target: { value: "Chair" } });
    const option = screen.getByText("Fresh");
    fireEvent.mouseDown(option);
    name.blur();
    fireEvent.click(option);
    settle();
    expect(onCreate).not.toHaveBeenCalled();
    clickInto(screen.getByText("elsewhere"));
    expect(onCreate.mock.calls).toEqual([[{ name: "Chair", tags: ["o1"] }]]);
  });

  it("is saved by Enter and is ready for the next row", () => {
    clickInto(price);
    fireEvent.change(price, { target: { value: "5" } });
    fireEvent.keyDown(price, { key: "Enter" });
    settle();
    expect(onCreate.mock.calls).toEqual([[{ price: 5 }]]);
    expect(document.activeElement).toBe(name);
  });

  it("makes nothing when nothing was typed", () => {
    clickInto(name);
    clickInto(price);
    clickInto(screen.getByText("elsewhere"));
    expect(onCreate).not.toHaveBeenCalled();
  });
});
