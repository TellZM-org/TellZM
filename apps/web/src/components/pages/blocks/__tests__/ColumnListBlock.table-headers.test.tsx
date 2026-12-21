/**
 * Spec 079, phase 8 fix round 1 (I1): a table nested in a column island and
 * stored as `{headers, rows}` shows its headers as the header row, and an edit
 * of a cell keeps them.
 */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { ColumnListBlock } from "../ColumnListBlock";

afterEach(cleanup);

const block = {
  content: { columns: [{ blocks: [{ type: "table", content: { headers: ["Topic", "Owner"], rows: [["Cadence", "Weekly"]] }, props: {} }] }] },
  props: { columnCount: 1, ratio: "1:1" },
};

describe("ColumnListBlock, a nested table stored with its headers", () => {
  it("shows the headers as the header row and the stored rows as the body", () => {
    const { container } = render(<ColumnListBlock block={block} readOnly onUpdate={() => {}} />);
    expect([...container.querySelectorAll("th")].map((th) => th.textContent)).toEqual(["Topic", "Owner"]);
    expect([...container.querySelectorAll("tbody td")].map((td) => td.textContent)).toEqual(["Cadence", "Weekly"]);
  });

  it("an edit of a cell keeps the header row", () => {
    const updates: unknown[] = [];
    const { container } = render(<ColumnListBlock block={block} onUpdate={(content) => updates.push(content)} />);
    const cell = container.querySelector("tbody td input") as HTMLInputElement;
    fireEvent.change(cell, { target: { value: "Daily" } });
    expect(updates).toHaveLength(1);
    const columns = (updates[0] as { columns: Array<{ blocks: Array<{ content: unknown }> }> }).columns;
    expect(columns[0]!.blocks[0]!.content).toEqual({ rows: [["Topic", "Owner"], ["Daily", "Weekly"]] });
  });
});
