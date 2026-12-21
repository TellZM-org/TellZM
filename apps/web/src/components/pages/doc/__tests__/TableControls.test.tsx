/**
 * T097 — table controls in the page editor.
 *
 * Shown while the cursor is in a table of an editable page (fix round 1, C1:
 * not the pointer, which crosses other rows on its way to the controls), as a
 * second row of the sticky toolbar (I1):
 * rows and columns added, deleted and moved, rows sorted by a column, the
 * header row turned on and off, the table deleted. Every action is one
 * document change and one undo step, works from the keyboard, has an
 * accessible name and keeps the table's block id. An action that cannot keep a
 * merged cell is disabled, with its reason in the accessible description.
 * Before and after follow the reading direction.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { notifyManager } from "@tanstack/react-query";
import type { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { TableMap } from "@tiptap/pm/tables";
import type { DocNode } from "@axon/page-doc";
import type { SaveDocumentInput } from "@axon/shared-types";
import { editorIn, nextTestUser, paste, pressKey, renderEditor, row, stubFetch, typeText, waitForEditor } from "./editorHarness";
import { stubLayout } from "./harness";

vi.mock("../../../../lib/socket", () => ({ getSocket: () => null }));
vi.mock("../../../../lib/navigate", () => ({ reloadPage: vi.fn(), assignLocation: vi.fn() }));
vi.mock("../../../../lib/upload", () => ({ uploadWorkspaceFile: vi.fn() }));

beforeAll(() => stubLayout());

let net: ReturnType<typeof stubFetch>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  notifyManager.setScheduler((cb) => cb());
  net = stubFetch();
});

afterEach(async () => {
  cleanup();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  nextTestUser();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function advance(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

type Cell = string | { text: string; rowspan?: number; colspan?: number; head?: boolean };

function tableJson(rows: Cell[][], opts: { header?: boolean; dir?: string } = {}): DocNode {
  return {
    type: "table",
    ...(opts.dir === undefined ? {} : { attrs: { dir: opts.dir } }),
    content: rows.map((cells, r) => ({
      type: "tableRow",
      content: cells.map((cell) => {
        const c = typeof cell === "string" ? { text: cell } : cell;
        return {
          type: (typeof cell !== "string" && cell.head !== undefined ? cell.head : (opts.header ?? true) && r === 0) ? "tableHeader" : "tableCell",
          attrs: { colspan: c.colspan ?? 1, rowspan: c.rowspan ?? 1, colwidth: null },
          content: [{ type: "paragraph", ...(c.text === "" ? {} : { content: [{ type: "text", text: c.text }] }) }],
        };
      }),
    })),
  };
}

/** The 3×3 table of the task: a header row and "M" merged over rows 1–2 of column 0. */
const MERGED: Cell[][] = [
  ["H1", "H2", "H3"],
  [{ text: "M", rowspan: 2 }, "b", "c"],
  ["e", "f"],
];

async function open(rows: Cell[][], opts: { header?: boolean; dir?: string; canEdit?: boolean } = {}) {
  const blocks = [row("p1", "paragraph", { text: "Above" }, 0), row("t1", "table", tableJson(rows, opts), 1, opts.dir === undefined ? {} : { direction: opts.dir as "rtl" })];
  const rendered = renderEditor(blocks, { canEdit: opts.canEdit ?? true });
  const editor = await waitForEditor(rendered.container);
  await advance();
  return { ...rendered, editor };
}

function table(editor: Editor): PMNode {
  let found: PMNode | null = null;
  editor.state.doc.forEach((node) => {
    if (node.type.name === "table") found = node;
  });
  if (found === null) throw new Error("no table");
  return found;
}

/** The text of each place, row by row ("·" where a merged cell continues). */
function grid(node: PMNode): string[][] {
  const rows: string[][] = [];
  const covered = new Set<string>();
  node.forEach((r, _o, ri) => {
    rows[ri] ??= [];
    let col = 0;
    r.forEach((cell) => {
      while (covered.has(`${ri}:${col}`)) rows[ri]![col++] = "·";
      rows[ri]![col] = cell.textContent;
      const span = cell.attrs.colspan as number;
      for (let dc = 1; dc < span; dc++) rows[ri]![col + dc] = "·";
      for (let dr = 0; dr < (cell.attrs.rowspan as number); dr++) for (let dc = 0; dc < span; dc++) if (dr > 0) covered.add(`${ri + dr}:${col + dc}`);
      col += span;
    });
    while (covered.has(`${ri}:${col}`)) rows[ri]![col++] = "·";
  });
  return rows;
}

/** Puts the cursor at the end of the cell holding exactly this text. */
function cursorInCell(editor: Editor, text: string): void {
  let target = -1;
  editor.state.doc.descendants((node, pos) => {
    if (target >= 0) return false;
    if ((node.type.name === "tableCell" || node.type.name === "tableHeader") && node.textContent === text) {
      target = pos + node.nodeSize - 2;
      return false;
    }
    return true;
  });
  if (target < 0) throw new Error(`no cell ${text}`);
  editor.commands.setTextSelection(target);
}

function controls(): HTMLElement {
  return screen.getByRole("toolbar", { name: "Table" });
}

function control(name: string): HTMLElement {
  return within(controls()).getByRole("button", { name });
}

function isDisabled(name: string): boolean {
  return control(name).getAttribute("aria-disabled") === "true";
}

/** The accessible description of a control (its reason when disabled). */
function description(name: string): string {
  const ids = (control(name).getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
  return ids.map((id) => document.getElementById(id)?.textContent ?? "").join(" ").trim();
}

async function press(name: string): Promise<void> {
  const button = control(name);
  fireEvent.pointerDown(button);
  fireEvent.mouseDown(button);
  fireEvent.click(button);
  await advance();
}

function undo(editor: Editor): void {
  pressKey(editor, "z", { ctrlKey: true });
}

const ACTIONS = [
  "Add row above",
  "Add row below",
  "Add column before",
  "Add column after",
  "Delete row",
  "Delete column",
  "Move row up",
  "Move row down",
  "Move column before",
  "Move column after",
  "Sort ascending by this column",
  "Sort descending by this column",
  "Header row",
  "Delete table",
];

describe("T097 — showing the controls", () => {
  it("shows them while the cursor is in a table, with every action named, and not elsewhere", async () => {
    const { editor } = await open(MERGED);
    editor.commands.setTextSelection(2);
    await advance();
    expect(screen.queryByRole("toolbar", { name: "Table" })).toBeNull();
    cursorInCell(editor, "b");
    await advance();
    for (const name of ACTIONS) expect(control(name)).toBeInTheDocument();
    expect(control("Header row")).toHaveAttribute("aria-pressed", "true");
  });

  it("the pointer over a table shows nothing: only the cursor in it does", async () => {
    const { editor, container } = await open(MERGED);
    editor.commands.setTextSelection(2);
    await advance();
    const cell = Array.from(container.querySelectorAll("td")).find((td) => td.textContent === "c");
    if (cell === undefined) throw new Error("no cell c");
    fireEvent.mouseMove(cell);
    fireEvent.mouseOver(cell);
    await advance();
    expect(screen.queryByRole("toolbar", { name: "Table" })).toBeNull();
  });

  it("act on the cursor's cell however the pointer crosses the other rows on its way (C1)", async () => {
    const { editor, container } = await open([["H1", "H2"], ["r1", "1"], ["r2", "2"]]);
    cursorInCell(editor, "r2");
    await advance();
    // On its way up to the controls the pointer crosses r1 and the header row.
    for (const text of ["2", "1", "r1", "H2", "H1"]) {
      const cell = Array.from(container.querySelectorAll("td, th")).find((el) => el.textContent === text);
      if (cell === undefined) throw new Error(`no cell ${text}`);
      fireEvent.mouseMove(cell);
      fireEvent.mouseOver(cell);
    }
    await advance();
    await press("Delete row");
    expect(grid(table(editor))).toEqual([
      ["H1", "H2"],
      ["r1", "1"],
    ]);
  });

  it("are the second row of the sticky toolbar, after the formatting toolbar, and say how to reach them", async () => {
    const { editor } = await open(MERGED);
    cursorInCell(editor, "b");
    await advance();
    const bar = controls();
    const wrapper = bar.closest("[data-format-toolbar]");
    expect(wrapper).not.toBeNull();
    const formatting = within(wrapper as HTMLElement).getByRole("toolbar", { name: "Formatting" });
    expect(formatting.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(bar).toHaveAttribute("aria-keyshortcuts", "Shift+F10");
    const help = (bar.getAttribute("aria-describedby") ?? "").split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
    expect(help).toMatch(/Shift\+F10/);
  });

  it("are not there on a read-only page", async () => {
    const { container } = await open(MERGED, { canEdit: false });
    const cell = Array.from(container.querySelectorAll("td")).find((td) => td.textContent === "b");
    if (cell !== undefined) fireEvent.mouseMove(cell);
    editorIn(container).commands.setTextSelection(10);
    await advance();
    expect(screen.queryByRole("toolbar", { name: "Table" })).toBeNull();
  });
});

describe("T097 — each action on a 3×3 table with a merged cell, the cursor in a plain cell", () => {
  it("adds a row above and below; a row added inside the merged cell's rows extends it", async () => {
    const { editor } = await open(MERGED);
    cursorInCell(editor, "b");
    await advance();
    await press("Add row above");
    expect(grid(table(editor))).toEqual([
      ["H1", "H2", "H3"],
      ["", "", ""],
      ["M", "b", "c"],
      ["·", "e", "f"],
    ]);
    expect(table(editor).attrs.blockId).toBe("t1");
    undo(editor);
    cursorInCell(editor, "b");
    await advance();
    await press("Add row below");
    expect(grid(table(editor))).toEqual([
      ["H1", "H2", "H3"],
      ["M", "b", "c"],
      ["·", "", ""],
      ["·", "e", "f"],
    ]);
  });

  it("adds a column before and after", async () => {
    const { editor } = await open(MERGED);
    cursorInCell(editor, "b");
    await advance();
    await press("Add column before");
    expect(grid(table(editor))).toEqual([
      ["H1", "", "H2", "H3"],
      ["M", "", "b", "c"],
      ["·", "", "e", "f"],
    ]);
    expect(table(editor).child(0).child(1).type.name).toBe("tableHeader");
    undo(editor);
    cursorInCell(editor, "b");
    await advance();
    await press("Add column after");
    expect(grid(table(editor))).toEqual([
      ["H1", "H2", "", "H3"],
      ["M", "b", "", "c"],
      ["·", "e", "", "f"],
    ]);
  });

  it("deletes a column; deleting a row the merged cell spans is disabled with its reason", async () => {
    const { editor } = await open(MERGED);
    cursorInCell(editor, "b");
    await advance();
    expect(isDisabled("Delete row")).toBe(true);
    expect(description("Delete row")).toContain("A merged cell spans this row.");
    const before = table(editor);
    await press("Delete row");
    expect(table(editor).eq(before)).toBe(true);
    await press("Delete column");
    expect(grid(table(editor))).toEqual([
      ["H1", "H3"],
      ["M", "c"],
      ["·", "f"],
    ]);
  });

  it("moves a column either way, the merged cell with its own column", async () => {
    const { editor } = await open(MERGED);
    cursorInCell(editor, "b");
    await advance();
    await press("Move column before");
    expect(grid(table(editor))).toEqual([
      ["H2", "H1", "H3"],
      ["b", "M", "c"],
      ["e", "·", "f"],
    ]);
    // The cursor went with the column: once more is refused at the edge.
    expect(isDisabled("Move column before")).toBe(true);
    expect(description("Move column before")).toContain("This column is already first.");
    await press("Move column after");
    await press("Move column after");
    expect(grid(table(editor))).toEqual([
      ["H1", "H3", "H2"],
      ["M", "c", "b"],
      ["·", "f", "e"],
    ]);
    expect(table(editor).attrs.blockId).toBe("t1");
  });

  it("does not move a row into the header or through the merged cell, and does not sort", async () => {
    const { editor } = await open(MERGED);
    cursorInCell(editor, "b");
    await advance();
    expect(isDisabled("Move row up")).toBe(true);
    expect(description("Move row up")).toContain("The header row stays first.");
    expect(isDisabled("Move row down")).toBe(true);
    expect(description("Move row down")).toContain("A merged cell spans this row.");
    expect(isDisabled("Sort ascending by this column")).toBe(true);
    expect(description("Sort descending by this column")).toContain("A merged cell spans several rows.");
    const before = table(editor);
    await press("Move row down");
    await press("Sort ascending by this column");
    expect(table(editor).eq(before)).toBe(true);
  });

  it("turns the header row off and on", async () => {
    const { editor } = await open(MERGED);
    cursorInCell(editor, "b");
    await advance();
    await press("Header row");
    expect(table(editor).child(0).child(0).type.name).toBe("tableCell");
    expect(control("Header row")).toHaveAttribute("aria-pressed", "false");
    await press("Header row");
    expect(table(editor).child(0).child(0).type.name).toBe("tableHeader");
    expect(grid(table(editor))).toEqual([
      ["H1", "H2", "H3"],
      ["M", "b", "c"],
      ["·", "e", "f"],
    ]);
  });

  it("deletes the table", async () => {
    const { editor } = await open(MERGED);
    cursorInCell(editor, "b");
    await advance();
    await press("Delete table");
    const types: string[] = [];
    editor.state.doc.forEach((node) => types.push(node.type.name));
    expect(types).toEqual(["paragraph"]);
    expect(screen.queryByRole("toolbar", { name: "Table" })).toBeNull();
  });
});

describe("T097 — the cursor in the merged cell", () => {
  it("offers what keeps it, and disables the rest with the reason", async () => {
    const { editor } = await open(MERGED);
    cursorInCell(editor, "M");
    await advance();
    expect(isDisabled("Delete row")).toBe(true);
    expect(isDisabled("Move row down")).toBe(true);
    expect(isDisabled("Move row up")).toBe(true);
    await press("Add row below");
    expect(grid(table(editor))).toEqual([
      ["H1", "H2", "H3"],
      ["M", "b", "c"],
      ["·", "e", "f"],
      ["", "", ""],
    ]);
    await press("Move column after");
    expect(grid(table(editor))).toEqual([
      ["H2", "H1", "H3"],
      ["b", "M", "c"],
      ["e", "·", "f"],
      ["", "", ""],
    ]);
  });
});

describe("T097 — sorting", () => {
  it("sorts the body by the cursor's column, numbers as numbers, empty cells last, the header row staying", async () => {
    const { editor } = await open([["Name", "Qty"], ["b", "10"], ["", ""], ["a", "2"]]);
    cursorInCell(editor, "10");
    await advance();
    await press("Sort ascending by this column");
    expect(grid(table(editor)).map((r) => r[1])).toEqual(["Qty", "2", "10", ""]);
    await press("Sort descending by this column");
    expect(grid(table(editor)).map((r) => r[1])).toEqual(["Qty", "10", "2", ""]);
    // The cursor stayed in its row ("10").
    expect(editor.state.selection.$from.parent.textContent).toBe("10");
  });

  it("moves a body row down and back up", async () => {
    const { editor } = await open([["H"], ["a"], ["b"]]);
    cursorInCell(editor, "a");
    await advance();
    await press("Move row down");
    expect(grid(table(editor))).toEqual([["H"], ["b"], ["a"]]);
    expect(isDisabled("Move row down")).toBe(true);
    await press("Move row up");
    expect(grid(table(editor))).toEqual([["H"], ["a"], ["b"]]);
  });
});

describe("T097 — the last row and column", () => {
  it("cannot be deleted", async () => {
    const { editor } = await open([["only"]], { header: false });
    cursorInCell(editor, "only");
    await advance();
    expect(isDisabled("Delete row")).toBe(true);
    expect(description("Delete row")).toContain("A table keeps at least one row.");
    expect(isDisabled("Delete column")).toBe(true);
    expect(description("Delete column")).toContain("A table keeps at least one column.");
    await press("Delete row");
    await press("Delete column");
    expect(grid(table(editor))).toEqual([["only"]]);
  });
});

describe("T097 — one change, one undo step, saved", () => {
  it("an action right after typing is undone on its own, and the saved table keeps its id", async () => {
    const { editor } = await open([["H1", "H2"], ["a", "b"]]);
    cursorInCell(editor, "a");
    typeText(editor, "x");
    await advance();
    await press("Add row below");
    expect(table(editor).childCount).toBe(3);
    undo(editor);
    expect(table(editor).childCount).toBe(2);
    expect(grid(table(editor))).toEqual([
      ["H1", "H2"],
      ["ax", "b"],
    ]);
    // Right after the undo, the action acts on the table as it is now.
    await press("Add column after");
    // (The cursor is back in "ax": the column goes after it.)
    expect(grid(table(editor))).toEqual([
      ["H1", "", "H2"],
      ["ax", "", "b"],
    ]);
    await advance(2_000);
    const put = net.puts()[net.puts().length - 1]?.body as SaveDocumentInput;
    expect(put.blocks.map((b) => b.id)).toEqual(["p1", "t1"]);
  });
});

describe("T097 — one undo step even where the change touches the typing", () => {
  it("typing in a cell, then turning the header row off: one undo brings the header back and keeps the typing", async () => {
    const { editor } = await open([["H1", "H2"], ["a", "b"]]);
    cursorInCell(editor, "a");
    typeText(editor, "x");
    await advance();
    // The table's whole inside is rewritten, which touches the typed text: history would merge the two without the step break.
    await press("Header row");
    expect(control("Header row")).toHaveAttribute("aria-pressed", "false");
    undo(editor);
    await advance();
    expect(table(editor).child(0).child(0).type.name).toBe("tableHeader");
    expect(grid(table(editor))).toEqual([
      ["H1", "H2"],
      ["ax", "b"],
    ]);
  });
});

describe("T097 — keyboard", () => {
  it("Shift+F10 in a cell moves to the controls, arrows move between them, Enter acts, Escape returns to the cell", async () => {
    const { editor } = await open([["H1", "H2"], ["a", "b"]]);
    editor.view.focus();
    cursorInCell(editor, "a");
    await advance();
    pressKey(editor, "F10", { shiftKey: true });
    await advance();
    const first = control("Add row above");
    expect(document.activeElement).toBe(first);
    expect(first).toHaveAttribute("tabindex", "0");
    fireEvent.keyDown(first, { key: "ArrowRight" });
    expect(document.activeElement).toBe(control("Add row below"));
    fireEvent.keyDown(document.activeElement!, { key: "End" });
    expect(document.activeElement).toBe(control("Delete table"));
    fireEvent.keyDown(document.activeElement!, { key: "Home" });
    fireEvent.keyDown(document.activeElement!, { key: "ArrowRight" });
    fireEvent.keyDown(document.activeElement!, { key: "Enter" });
    fireEvent.click(document.activeElement!);
    await advance();
    expect(table(editor).childCount).toBe(3);
    fireEvent.keyDown(document.activeElement!, { key: "Escape" });
    await advance();
    expect(editor.view.hasFocus()).toBe(true);
    expect(editor.state.selection.$from.parent.textContent).toBe("a");
  });
});

describe("T097 — right to left", () => {
  it("follows the table's direction: the controls read right to left, and before is the side the row starts on", async () => {
    const { editor } = await open(
      [
        ["أ", "ب"],
        ["ج", "د"],
      ],
      { dir: "rtl" },
    );
    cursorInCell(editor, "د");
    await advance();
    expect(controls()).toHaveAttribute("dir", "rtl");
    await press("Add column before");
    // Before = the logical place before, which a right-to-left table shows on the right.
    expect(grid(table(editor))).toEqual([
      ["أ", "", "ب"],
      ["ج", "", "د"],
    ]);
    // In a right-to-left toolbar ArrowLeft goes to the next control.
    const first = control("Add row above");
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(control("Add row below"));
  });
});

describe("T097 fix round 1 — header row and header column (M4)", () => {
  it("turning the header row off and on again gives the same table, also with a header column", async () => {
    const keys: Cell[][] = [
      [{ text: "k1", head: true }, { text: "v1", head: false }],
      [{ text: "k2", head: true }, { text: "v2", head: false }],
    ];
    const { editor } = await open(keys);
    const before = table(editor);
    cursorInCell(editor, "v2");
    await advance();
    expect(control("Header row")).toHaveAttribute("aria-pressed", "false");
    await press("Header row");
    expect(table(editor).child(0).child(1).type.name).toBe("tableHeader");
    await press("Header row");
    // The first column stays a header column all the way: the same table as before.
    expect(table(editor).eq(before)).toBe(true);
    // And from a header row with a header column, off and on again.
    await press("Header row");
    const on = table(editor);
    await press("Header row");
    expect(table(editor).child(0).child(0).type.name).toBe("tableHeader");
    expect(table(editor).child(0).child(1).type.name).toBe("tableCell");
    await press("Header row");
    expect(table(editor).eq(on)).toBe(true);
  });

  it("a row added beside a header cell that spans two rows has no header cell in the body", async () => {
    const { editor } = await open([
      [{ text: "A", rowspan: 2, head: true }, { text: "B", head: true }],
      [{ text: "b2", head: false }],
      [{ text: "c1", head: false }, { text: "c2", head: false }],
    ]);
    cursorInCell(editor, "c2");
    await advance();
    await press("Add row above");
    const added = table(editor).child(2);
    expect(Array.from({ length: added.childCount }, (_, i) => added.child(i).type.name)).toEqual(["tableCell", "tableCell"]);
  });

  it("a column added after a header column is not a header column; one added in a header row is a header cell there only", async () => {
    const { editor } = await open([
      [{ text: "H", head: true }, { text: "x", head: true }],
      [{ text: "k", head: true }, { text: "v", head: false }],
    ]);
    cursorInCell(editor, "k");
    await advance();
    await press("Add column after");
    const types = [0, 1].map((r) => Array.from({ length: table(editor).child(r).childCount }, (_, i) => table(editor).child(r).child(i).type.name));
    expect(types).toEqual([
      ["tableHeader", "tableHeader", "tableHeader"],
      ["tableHeader", "tableCell", "tableCell"],
    ]);
  });
});

/** Every cell's text in the document's tables, in order, empty ones left out. */
function cellTexts(editor: Editor): string[] {
  const out: string[] = [];
  editor.state.doc.descendants((node) => {
    if (node.type.name === "tableCell" || node.type.name === "tableHeader") {
      if (node.textContent !== "") out.push(node.textContent);
      return false;
    }
    return true;
  });
  return out;
}

function tableProblems(editor: Editor): unknown {
  return TableMap.get(table(editor)).problems ?? null;
}

const RAGGED: DocNode = {
  type: "table",
  content: [
    { type: "tableRow", content: ["a", "b", "c"].map((t) => ({ type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: t }] }] })) },
    { type: "tableRow", content: ["d", "e"].map((t) => ({ type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: t }] }] })) },
  ],
};

describe("T097 fix round 1 — a table whose rows have different lengths (C2), each way in", () => {
  it("loaded from storage: read even, nothing saved on opening, and every action keeps the other cells' text", async () => {
    const blocks = [row("p1", "paragraph", { text: "Above" }, 0), row("t1", "table", RAGGED, 1)];
    const rendered = renderEditor(blocks);
    const editor = await waitForEditor(rendered.container);
    await advance(3_000);
    expect(tableProblems(editor)).toBeNull();
    expect(cellTexts(editor)).toEqual(["a", "b", "c", "d", "e"]);
    expect(net.puts()).toHaveLength(0);
    cursorInCell(editor, "c");
    await advance();
    await press("Delete column");
    expect(cellTexts(editor)).toEqual(["a", "b", "d", "e"]);
    undo(editor);
    cursorInCell(editor, "a");
    await advance();
    await press("Move column after");
    expect(cellTexts(editor)).toEqual(["b", "a", "c", "e", "d"]);
  });

  it("pasted: the table extension's own repair evens it as it arrives", async () => {
    const { editor } = await open([["x"]]);
    cursorAtEndOfFirstParagraph(editor);
    paste(editor, { html: "<table><tr><td>a</td><td>b</td><td>c</td></tr><tr><td>d</td><td>e</td></tr></table>" });
    await advance();
    let pasted: PMNode | null = null;
    editor.state.doc.forEach((node) => {
      if (node.type.name === "table" && node.textContent.includes("a")) pasted = node;
    });
    expect(pasted).not.toBeNull();
    expect(TableMap.get(pasted as unknown as PMNode).problems ?? null).toBeNull();
    expect((pasted as unknown as PMNode).textContent).toBe("abcde");
  });

  it("from another change (a remote edit, an assistant's insert): the same repair evens it as it arrives", async () => {
    const { editor } = await open([["x"]]);
    const node = editor.schema.nodeFromJSON({ ...RAGGED, attrs: { blockId: "t9" } });
    editor.view.dispatch(editor.state.tr.insert(editor.state.doc.content.size, node).setMeta("addToHistory", false));
    await advance();
    let inserted: PMNode | null = null;
    editor.state.doc.forEach((n) => {
      if (n.attrs.blockId === "t9") inserted = n;
    });
    expect(inserted).not.toBeNull();
    expect(TableMap.get(inserted as unknown as PMNode).problems ?? null).toBeNull();
    expect((inserted as unknown as PMNode).textContent).toBe("abcde");
  });
});

describe("T097 fix round 3 — a table the page format leaves short (R2-5, R2-3)", () => {
  /** One row of `n` cells above `n` rows without cells: far more fillers than the format allows, so it stays short. */
  function shortTable(n: number): DocNode {
    const cellNode = (t: string) => ({ type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text: t }] }] });
    return {
      type: "table",
      content: [{ type: "tableRow", content: Array.from({ length: n }, (_, i) => cellNode(`c${i}`)) }, ...Array.from({ length: n }, () => ({ type: "tableRow" }))],
    };
  }

  function rowLengths(node: PMNode): number[] {
    const out: number[] = [];
    node.forEach((r) => out.push(r.childCount));
    return out;
  }

  it("loaded, then one key typed in it: only that cell changes, the editor adds no cell", async () => {
    const blocks = [row("p1", "paragraph", { text: "Above" }, 0), row("t1", "table", shortTable(60), 1)];
    const rendered = renderEditor(blocks);
    const editor = await waitForEditor(rendered.container);
    await advance();
    const before = rowLengths(table(editor));
    expect(before[1]).toBe(0);
    cursorInCell(editor, "c0");
    await advance();
    typeText(editor, "y");
    await advance();
    expect(rowLengths(table(editor))).toEqual(before);
    expect(cellTexts(editor).slice(0, 2)).toEqual(["c0y", "c1"]);
    expect(cellTexts(editor)).toHaveLength(60);
  });

  it("the same table arriving from another change is left as it is; a small uneven one in the same change is still evened", async () => {
    const { editor } = await open([["x"]]);
    const short = editor.schema.nodeFromJSON({ ...shortTable(60), attrs: { blockId: "t8" } });
    const small = editor.schema.nodeFromJSON({ ...RAGGED, attrs: { blockId: "t9" } });
    editor.view.dispatch(editor.state.tr.insert(editor.state.doc.content.size, [short, small]).setMeta("addToHistory", false));
    await advance();
    const byId = (id: string) => {
      let found: PMNode | null = null;
      editor.state.doc.forEach((n) => {
        if (n.attrs.blockId === id) found = n;
      });
      if (found === null) throw new Error(`no ${id}`);
      return found as PMNode;
    };
    expect(rowLengths(byId("t8"))[1]).toBe(0);
    expect(TableMap.get(byId("t9")).problems ?? null).toBeNull();
  });

  it("its actions are disabled with a reason that names the cause and promises no repair on reopening", async () => {
    const blocks = [row("p1", "paragraph", { text: "Above" }, 0), row("t1", "table", shortTable(60), 1)];
    const rendered = renderEditor(blocks);
    const editor = await waitForEditor(rendered.container);
    await advance();
    cursorInCell(editor, "c0");
    await advance();
    expect(isDisabled("Add row below")).toBe(true);
    const reason = description("Add row below");
    expect(reason).toMatch(/different lengths/);
    expect(reason).not.toMatch(/opened again|reopen/i);
  });
});

function cursorAtEndOfFirstParagraph(editor: Editor): void {
  editor.commands.setTextSelection(editor.state.doc.child(0).nodeSize - 1);
}
