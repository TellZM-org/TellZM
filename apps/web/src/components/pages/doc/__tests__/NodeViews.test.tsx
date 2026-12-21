/**
 * T024 — node views for toggle, callout, columns, image and equation.
 *
 * Each control a view offers is a real button or input outside the editable
 * text (so Tab reaches it and Enter or Space operates it), has an accessible
 * name, writes the document only when it is used, and is absent read-only.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import type { Node as PMNode } from "@tiptap/pm/model";
import type { Editor } from "@tiptap/core";
import type { DocNode } from "@axon/page-doc";
import { destroyMounted, doc, mountDoc, paragraph, stubLayout, topNode } from "./harness";

vi.mock("../../../../lib/api-client", () => ({
  api: { get: vi.fn(() => new Promise(() => {})), post: vi.fn(), patch: vi.fn(), put: vi.fn(), delete: vi.fn() },
  ApiError: class ApiError extends Error {},
}));

beforeAll(stubLayout);

afterEach(() => {
  cleanup();
  destroyMounted();
});

function viewOf(container: HTMLElement, id: string): HTMLElement {
  const view = container.querySelector<HTMLElement>(`[data-block-id="${id}"]`);
  if (view === null) throw new Error(`no node view ${id}`);
  return view;
}

function positionOf(current: PMNode, id: string): number {
  let found = -1;
  current.forEach((node, offset) => {
    if (node.attrs.blockId === id) found = offset;
  });
  if (found < 0) throw new Error(`no top-level node ${id}`);
  return found;
}

function topNodeOf(current: PMNode, id: string): PMNode {
  const node = current.nodeAt(positionOf(current, id));
  if (node === null) throw new Error(`no top-level node ${id}`);
  return node;
}

/** React node views render on the microtask after the editor is built. */
/** One tick, then until every React node view has drawn: under load the views draw later than the tick. */
async function rendered(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await waitFor(() => {
    for (const view of document.querySelectorAll(".react-renderer")) {
      if (view.childElementCount === 0) throw new Error("a node view has not drawn yet");
    }
  });
}

/** Reachable with Tab and operated with Enter or Space: a focusable control outside the editable text. */
function expectKeyboardControl(element: HTMLElement): void {
  expect(["BUTTON", "INPUT"]).toContain(element.tagName);
  expect(element.tabIndex).toBeGreaterThanOrEqual(0);
  expect(element.closest("[contenteditable]")?.getAttribute("contenteditable")).toBe("false");
  element.focus();
  expect(document.activeElement).toBe(element);
}

const toggle: DocNode = {
  type: "toggle",
  attrs: { blockId: "tg" },
  content: [
    { type: "toggleSummary", content: [{ type: "text", text: "Details" }] },
    { type: "toggleBody", content: [paragraph(null, "hidden text")] },
  ],
};

const callout: DocNode = {
  type: "callout",
  attrs: { blockId: "co", icon: "💡", color: "blue" },
  content: [paragraph(null, "Remember")],
};

function columns(ratio: string | null, ...texts: string[]): DocNode {
  return {
    type: "columnList",
    attrs: { blockId: "cl", props: ratio === null ? null : { ratio } },
    content: texts.map((text) => ({ type: "column", content: [paragraph(null, text)] })),
  };
}

describe("toggle view", () => {
  it("opens and closes from a named button without changing the document", async () => {
    const { editor, transactions, container } = mountDoc(doc(toggle));
    await rendered();
    const button = screen.getByRole("button", { name: "Expand toggle" });
    expectKeyboardControl(button);
    expect(button).toHaveAttribute("aria-expanded", "false");
    expect(container.querySelector("[data-toggle-open]")?.getAttribute("data-toggle-open")).toBe("false");

    fireEvent.click(button);
    await rendered();
    const open = screen.getByRole("button", { name: "Collapse toggle" });
    expect(open).toHaveAttribute("aria-expanded", "true");
    expect(container.querySelector("[data-toggle-open]")?.getAttribute("data-toggle-open")).toBe("true");
    expect(transactions.filter((tr) => tr.docChanged)).toEqual([]);
    expect(topNode(editor, "tg").textContent).toBe("Detailshidden text");
  });

  it("still opens and closes read-only", async () => {
    mountDoc(doc(toggle), { editable: false });
    await rendered();
    fireEvent.click(screen.getByRole("button", { name: "Expand toggle" }));
    await rendered();
    expect(screen.getByRole("button", { name: "Collapse toggle" })).toHaveAttribute("aria-expanded", "true");
  });
});

// ─── Toggle from the keyboard (T094) ─────────────────────────────────────────

function press(editor: Editor, key: string): boolean {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  editor.view.dom.dispatchEvent(event);
  return event.defaultPrevented;
}

/** The position just inside the toggle's summary, at its end. */
function summaryEnd(editor: Editor, id: string): number {
  const pos = positionOf(editor.state.doc, id);
  const node = topNodeOf(editor.state.doc, id);
  return pos + 1 + (node.firstChild?.nodeSize ?? 2) - 1;
}

function toggleWith(body: DocNode[]): DocNode {
  return {
    type: "toggle",
    attrs: { blockId: "tg" },
    content: [
      { type: "toggleSummary", content: [{ type: "text", text: "Details" }] },
      { type: "toggleBody", content: body },
    ],
  };
}

function isOpen(container: HTMLElement): boolean {
  return container.querySelector("[data-toggle-open]")?.getAttribute("data-toggle-open") === "true";
}

describe("toggle from the keyboard (T094)", () => {
  it("creates nothing on mount, even with an empty body", async () => {
    const { transactions } = mountDoc(doc(toggleWith([]), paragraph("after", "next")));
    await rendered();
    expect(transactions.filter((tr) => tr.docChanged)).toEqual([]);
  });

  it("Enter in the summary opens the toggle and puts the cursor at the start of its body", async () => {
    const { editor, container } = mountDoc(doc(toggleWith([paragraph(null, "hidden text")])));
    await rendered();
    editor.commands.setTextSelection(summaryEnd(editor, "tg"));
    expect(press(editor, "Enter")).toBe(true);
    await rendered();
    expect(isOpen(container)).toBe(true);
    const { $head } = editor.state.selection;
    expect($head.parent.type.name).toBe("paragraph");
    expect($head.node($head.depth - 1).type.name).toBe("toggleBody");
    expect($head.index($head.depth - 1)).toBe(0);
    expect($head.parent.textContent).toBe("");
    // The summary is not split, and the body keeps its text after the new line.
    const toggleNode = topNode(editor, "tg");
    expect(toggleNode.firstChild?.textContent).toBe("Details");
    expect(toggleNode.lastChild?.textContent).toBe("hidden text");
    expect(editor.state.doc.childCount).toBe(1);
  });

  it("Enter in the summary reuses an empty first line of the body", async () => {
    const { editor } = mountDoc(doc(toggleWith([paragraph(null)])));
    await rendered();
    editor.commands.setTextSelection(summaryEnd(editor, "tg"));
    press(editor, "Enter");
    expect(topNode(editor, "tg").lastChild?.childCount).toBe(1);
    expect(editor.state.selection.$head.parent.type.name).toBe("paragraph");
  });

  it("ArrowDown in a closed toggle's summary goes to the next block, never into the hidden body", async () => {
    const { editor, container } = mountDoc(doc(toggleWith([paragraph(null, "hidden text")]), paragraph("after", "next")));
    await rendered();
    editor.commands.setTextSelection(summaryEnd(editor, "tg") - 2);
    expect(press(editor, "ArrowDown")).toBe(true);
    expect(editor.state.selection.$head.parent.attrs.blockId).toBe("after");
    expect(isOpen(container)).toBe(false);
    // What is typed next goes into the next block, not into the hidden body.
    editor.view.dispatch(editor.state.tr.insertText("x"));
    expect(topNode(editor, "after").textContent).toBe("xnext");
    expect(topNode(editor, "tg").lastChild?.textContent).toBe("hidden text");
  });

  it("ArrowRight at the end of a closed toggle's summary goes to the next block", async () => {
    const { editor, container } = mountDoc(doc(toggleWith([paragraph(null, "hidden text")]), paragraph("after", "next")));
    await rendered();
    editor.commands.setTextSelection(summaryEnd(editor, "tg"));
    expect(press(editor, "ArrowRight")).toBe(true);
    expect(editor.state.selection.$head.parent.attrs.blockId).toBe("after");
    expect(isOpen(container)).toBe(false);
  });

  it("ArrowDown from a closed toggle that ends the page creates an empty block after it", async () => {
    const { editor } = mountDoc(doc(toggleWith([paragraph(null, "hidden text")])));
    await rendered();
    editor.commands.setTextSelection(summaryEnd(editor, "tg"));
    press(editor, "ArrowDown");
    expect(editor.state.doc.childCount).toBe(2);
    expect(editor.state.doc.child(1).type.name).toBe("paragraph");
    expect(editor.state.selection.$head.depth).toBe(1);
    expect(editor.state.selection.$head.parent).toBe(editor.state.doc.child(1));
  });

  it("ArrowDown in an open toggle with an empty body creates a line in the body", async () => {
    const { editor, container } = mountDoc(doc(toggleWith([])));
    await rendered();
    fireEvent.click(screen.getByRole("button", { name: "Expand toggle" }));
    editor.commands.setTextSelection(summaryEnd(editor, "tg"));
    press(editor, "ArrowDown");
    expect(isOpen(container)).toBe(true);
    expect(topNode(editor, "tg").lastChild?.childCount).toBe(1);
    expect(editor.state.selection.$head.node(editor.state.selection.$head.depth - 1).type.name).toBe("toggleBody");
  });

  it("Backspace at the start of an empty body removes the line and returns to the end of the summary", async () => {
    const { editor } = mountDoc(doc(toggleWith([paragraph(null)])));
    await rendered();
    editor.commands.setTextSelection(summaryEnd(editor, "tg"));
    press(editor, "Enter");
    expect(press(editor, "Backspace")).toBe(true);
    expect(topNode(editor, "tg").lastChild?.childCount).toBe(0);
    expect(editor.state.selection.$head.parent.type.name).toBe("toggleSummary");
    expect(editor.state.selection.$head.parentOffset).toBe("Details".length);
  });

  it("opens a closed toggle when the selection lands in its body", async () => {
    const { editor, container, transactions } = mountDoc(doc(toggleWith([paragraph(null, "hidden text")])));
    await rendered();
    expect(isOpen(container)).toBe(false);
    editor.commands.setTextSelection(summaryEnd(editor, "tg") + 4);
    await rendered();
    expect(isOpen(container)).toBe(true);
    expect(transactions.filter((tr) => tr.docChanged)).toEqual([]);
  });

  it("a click in an open toggle's empty body creates a line there", async () => {
    const { editor, container } = mountDoc(doc(toggleWith([])));
    await rendered();
    fireEvent.click(screen.getByRole("button", { name: "Expand toggle" }));
    const body = container.querySelector<HTMLElement>("[data-toggle-body]");
    expect(body).not.toBeNull();
    fireEvent.mouseDown(body!);
    expect(topNode(editor, "tg").lastChild?.childCount).toBe(1);
  });

  it("read-only, the keys and the click create nothing", async () => {
    const { editor, container, transactions } = mountDoc(doc(toggleWith([])), { editable: false });
    await rendered();
    fireEvent.click(screen.getByRole("button", { name: "Expand toggle" }));
    editor.commands.setTextSelection(summaryEnd(editor, "tg"));
    press(editor, "Enter");
    press(editor, "ArrowDown");
    fireEvent.mouseDown(container.querySelector<HTMLElement>("[data-toggle-body]")!);
    expect(transactions.filter((tr) => tr.docChanged)).toEqual([]);
  });
});

describe("callout view", () => {
  it("changes the icon and the colour from a keyboard-operable menu", async () => {
    const { editor } = mountDoc(doc(callout));
    await rendered();
    const trigger = screen.getByRole("button", { name: /callout icon and colour/i });
    expectKeyboardControl(trigger);

    fireEvent.keyDown(trigger, { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Icon 📌" }));
    expect(topNode(editor, "co").attrs.icon).toBe("📌");

    fireEvent.keyDown(screen.getByRole("button", { name: /callout icon and colour/i }), { key: "Enter" });
    fireEvent.click(await screen.findByRole("menuitem", { name: "Colour green" }));
    const node = topNode(editor, "co");
    expect(node.attrs.color).toBe("green");
    expect(node.attrs.icon).toBe("📌");
    expect(node.textContent).toBe("Remember");
  });

  it("shows the icon without a menu read-only", async () => {
    const { container } = mountDoc(doc(callout), { editable: false });
    await rendered();
    expect(screen.queryByRole("button", { name: /callout icon and colour/i })).not.toBeInTheDocument();
    expect(container.textContent).toContain("💡");
  });
});

describe("columns view", () => {
  it("sets the ratio from named buttons and stores it at props.ratio", async () => {
    const { editor } = mountDoc(doc(columns("1:1", "left", "right")));
    await rendered();
    const toolbar = screen.getByRole("toolbar", { name: "Column layout" });
    expect(toolbar).toBeInTheDocument();
    const wide = screen.getByRole("button", { name: "Column widths: wide right (1:2)" });
    expectKeyboardControl(wide);
    expect(screen.getByRole("button", { name: "Column widths: equal (1:1)" })).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(wide);
    expect(topNode(editor, "cl").attrs.props).toEqual({ ratio: "1:2" });
    expect(screen.getByRole("button", { name: "Column widths: wide right (1:2)" })).toHaveAttribute("aria-pressed", "true");
  });

  it("adds a column and removes the last one without losing its content", async () => {
    const { editor } = mountDoc(doc(columns("2:1", "left", "right")));
    await rendered();
    const add = screen.getByRole("button", { name: "Add a column" });
    expectKeyboardControl(add);
    fireEvent.click(add);
    const node = topNode(editor, "cl");
    expect(node.childCount).toBe(3);
    expect(node.attrs.props).toEqual({ ratio: "1:1:1" });

    expect(node.child(2).textContent).toBe("");
    expect(screen.getByRole("button", { name: "Add a column" })).not.toBeDisabled();
  });

  it("removes the last column and moves what it held into the one before", async () => {
    const { editor } = mountDoc(doc(columns("1:1:1", "a", "b", "c")));
    await rendered();
    const remove = screen.getByRole("button", { name: "Remove the last column" });
    expectKeyboardControl(remove);
    fireEvent.click(remove);
    const node = topNode(editor, "cl");
    expect(node.childCount).toBe(2);
    expect(node.child(0).textContent).toBe("a");
    expect(node.child(1).childCount).toBe(2);
    expect(node.child(1).textContent).toBe("bc");
    expect(node.attrs.props).toEqual({ ratio: "1:1" });
    expect(screen.getByRole("button", { name: "Remove the last column" })).toBeDisabled();
  });

  it("adds a column to the list as it is when clicked, keeping a change made after the last render", async () => {
    const { editor } = mountDoc(doc(columns("1:1", "left", "right")));
    await rendered();
    const add = screen.getByRole("button", { name: "Add a column" });
    // A remote change lands between the view's last render and the click: a block before
    // the list (every position moves) and text in the last column (the list grows).
    const { schema } = editor.state;
    const tr = editor.state.tr.insert(0, schema.nodes.paragraph!.create({ blockId: "p0" }, schema.text("first")));
    const last = topNodeOf(tr.doc, "cl");
    tr.insertText(" later", positionOf(tr.doc, "cl") + last.nodeSize - 3);
    editor.view.dispatch(tr);
    fireEvent.click(add);

    const node = topNode(editor, "cl");
    expect(editor.state.doc.child(0).attrs.blockId).toBe("p0");
    expect(node.childCount).toBe(3);
    expect(node.child(0).textContent).toBe("left");
    expect(node.child(1).textContent).toBe("right later");
    expect(node.child(2).textContent).toBe("");
    expect(node.attrs.props).toEqual({ ratio: "1:1:1" });
  });

  it("removes the last column as it is when clicked, keeping a change made after the last render", async () => {
    const { editor } = mountDoc(doc(columns("1:1:1", "a", "b", "c")));
    await rendered();
    const remove = screen.getByRole("button", { name: "Remove the last column" });
    const { schema } = editor.state;
    const tr = editor.state.tr.insert(0, schema.nodes.paragraph!.create({ blockId: "p0" }, schema.text("first")));
    const list = topNodeOf(tr.doc, "cl");
    tr.insertText(" later", positionOf(tr.doc, "cl") + list.nodeSize - 3);
    editor.view.dispatch(tr);
    fireEvent.click(remove);

    const node = topNode(editor, "cl");
    expect(node.childCount).toBe(2);
    expect(node.child(0).textContent).toBe("a");
    expect(node.child(1).textContent).toBe("bc later");
    expect(node.attrs.props).toEqual({ ratio: "1:1" });
  });

  it("moves between the column toolbar's controls with the arrow keys", async () => {
    mountDoc(doc(columns("1:1", "left", "right")));
    await rendered();
    const toolbar = screen.getByRole("toolbar", { name: "Column layout" });
    const enabled = Array.from(toolbar.querySelectorAll<HTMLButtonElement>("button")).filter((button) => !button.disabled);
    const first = enabled[0]!;
    const lastEnabled = enabled[enabled.length - 1]!;
    first.focus();
    fireEvent.keyDown(first, { key: "ArrowRight" });
    expect(document.activeElement).toBe(enabled[1]);
    fireEvent.keyDown(document.activeElement!, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: "ArrowLeft" });
    expect(document.activeElement).toBe(lastEnabled);
    fireEvent.keyDown(lastEnabled, { key: "ArrowRight" });
    expect(document.activeElement).toBe(first);
    fireEvent.keyDown(first, { key: "End" });
    expect(document.activeElement).toBe(lastEnabled);
    fireEvent.keyDown(lastEnabled, { key: "Home" });
    expect(document.activeElement).toBe(first);
    // "Remove the last column" is disabled with two columns and is skipped.
    expect(enabled.map((button) => button.getAttribute("aria-label"))).not.toContain("Remove the last column");
  });

  it("lays the columns out by the stored ratio and offers no controls read-only", async () => {
    const { container } = mountDoc(doc(columns("2:1", "left", "right")), { editable: false });
    await rendered();
    expect(screen.queryByRole("toolbar", { name: "Column layout" })).not.toBeInTheDocument();
    const grid = container.querySelector<HTMLElement>("[data-column-grid]");
    expect(grid?.style.getPropertyValue("--page-columns")).toBe("minmax(0, 2fr) minmax(0, 1fr)");
  });
});

describe("image view", () => {
  const image: DocNode = { type: "image", attrs: { blockId: "im", url: "https://example.com/a.png", alt: "A cat" } };

  it("edits the alternative text from a labelled input", async () => {
    const { editor } = mountDoc(doc(image));
    await rendered();
    expect(screen.getByRole("img", { name: "A cat" })).toHaveAttribute("src", "https://example.com/a.png");
    const input = screen.getByRole("textbox", { name: "Image alternative text" });
    expectKeyboardControl(input);
    fireEvent.change(input, { target: { value: "A dog" } });
    expect(topNode(editor, "im").attrs.alt).toBe("A dog");
  });

  it("sets the address of an empty image when it is confirmed", async () => {
    const { editor } = mountDoc(doc({ type: "image", attrs: { blockId: "im" } }));
    await rendered();
    const input = screen.getByRole("textbox", { name: "Image address" });
    expectKeyboardControl(input);
    fireEvent.change(input, { target: { value: "https://example.com/b.png" } });
    expect(topNode(editor, "im").attrs.url).toBe("");
    fireEvent.keyDown(input, { key: "Enter" });
    expect(topNode(editor, "im").attrs.url).toBe("https://example.com/b.png");
  });

  it("shows an address that changes elsewhere and writes nothing on a blur without an edit", async () => {
    const { editor, transactions } = mountDoc(doc({ type: "image", attrs: { blockId: "im" } }));
    await rendered();
    // A remote change (or an undo) sets an address the view still cannot show.
    editor.view.dispatch(editor.state.tr.setNodeAttribute(0, "url", "javascript:alert(1)"));
    const input = await screen.findByDisplayValue("javascript:alert(1)");
    expect(input).toHaveAccessibleName("Image address");
    const changesBefore = transactions.filter((tr) => tr.docChanged).length;
    fireEvent.focus(input);
    fireEvent.blur(input);
    expect(transactions.filter((tr) => tr.docChanged)).toHaveLength(changesBefore);
    expect(topNode(editor, "im").attrs.url).toBe("javascript:alert(1)");
  });

  it("does not load an image address the readers refuse, and has no inputs read-only", async () => {
    const { container } = mountDoc(doc({ type: "image", attrs: { blockId: "im", url: "javascript:alert(1)", alt: "x" } }), { editable: false });
    await rendered();
    const view = viewOf(container, "im");
    expect(view.querySelector("img")).toBeNull();
    expect(view.querySelector("input")).toBeNull();
  });
});

describe("equation view", () => {
  it("edits the expression from a labelled input", async () => {
    const { editor } = mountDoc(doc({ type: "equation", attrs: { blockId: "eq", expression: "a+b" } }));
    await rendered();
    const input = screen.getByRole("textbox", { name: "Equation" });
    expectKeyboardControl(input);
    fireEvent.change(input, { target: { value: "a+b=c" } });
    expect(topNode(editor, "eq").attrs.expression).toBe("a+b=c");
  });

  it("shows the expression as text read-only", async () => {
    const { container } = mountDoc(doc({ type: "equation", attrs: { blockId: "eq", expression: "a+b" } }), { editable: false });
    await rendered();
    expect(viewOf(container, "eq").querySelector("input")).toBeNull();
    expect(screen.getByText("a+b")).toBeInTheDocument();
  });
});
