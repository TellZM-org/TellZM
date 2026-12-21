/**
 * T098 — the formatting toolbar of the page editor.
 *
 * Fixed above the editor for people who can edit: bold, italic, strike, code,
 * link, heading levels, bullet, numbered and check lists, quote, code block,
 * divider, undo and redo. It shows what is active at the cursor, keeps the
 * selection when pressed (pointer and touch), is one tab stop with arrow keys
 * between its buttons, and disables what the place does not allow. Undo and
 * redo go through the editor's commands. Inside an island it does nothing.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { Extension } from "@tiptap/core";
import { notifyManager } from "@tanstack/react-query";
import type { Editor } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import type { SaveDocumentInput } from "@axon/shared-types";
import { cursorAtEndOf, cursorAtStartOf, nextTestUser, pressKey, renderEditor, row, stubFetch, typeText, waitForEditor } from "./editorHarness";
import { destroyMounted, doc, mountDoc, paragraph, stubLayout } from "./harness";
import { FormatToolbar, linkTarget } from "../FormatToolbar";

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
  destroyMounted();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  nextTestUser();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function advance(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function open(blocks: Parameters<typeof renderEditor>[0], canEdit = true) {
  const rendered = renderEditor(blocks, { canEdit });
  const editor = await waitForEditor(rendered.container);
  await advance();
  return { ...rendered, editor };
}

const BUTTONS = [
  "Bold",
  "Italic",
  "Strikethrough",
  "Code",
  "Link",
  "Heading 1",
  "Heading 2",
  "Heading 3",
  "Heading 4",
  "Bullet list",
  "Numbered list",
  "Check list",
  "Quote",
  "Code block",
  "Divider",
  "Undo",
  "Redo",
];

function toolbar(): HTMLElement {
  return screen.getByRole("toolbar", { name: "Formatting" });
}

function button(name: string): HTMLElement {
  return within(toolbar()).getByRole("button", { name });
}

function disabled(name: string): boolean {
  return button(name).getAttribute("aria-disabled") === "true";
}

/** A press as a pointer makes it: pointerdown and mousedown (both must keep the selection), then click. Returns whether the pointerdown was let through. */
async function press(name: string): Promise<boolean> {
  const target = button(name);
  const pointerKept = fireEvent.pointerDown(target);
  fireEvent.mouseDown(target);
  fireEvent.click(target);
  await advance();
  return pointerKept;
}

function selectWord(editor: Editor, id: string, word: string): void {
  let from = -1;
  editor.state.doc.forEach((node, pos) => {
    if (node.attrs.blockId === id) {
      const at = node.textContent.indexOf(word);
      if (at >= 0) from = pos + 1 + at;
    }
  });
  if (from < 0) throw new Error(`no ${word} in ${id}`);
  editor.commands.setTextSelection({ from, to: from + word.length });
}

function topTypes(editor: Editor): string[] {
  const types: string[] = [];
  editor.state.doc.forEach((node) => types.push(node.type.name));
  return types;
}

const text = () => [row("p1", "paragraph", { text: "Hello world" }, 0), row("p2", "paragraph", { text: "Second line" }, 1)];

describe("T098 — shown to people who can edit", () => {
  it("is a toolbar with every button, above the editor, and says how to reach it from the text", async () => {
    // That it stays in view while the page scrolls is shown in a browser only (the Chromium probe, fix round 1 M7).
    const { container } = await open(text());
    for (const name of BUTTONS) expect(button(name)).toBeInTheDocument();
    const bar = toolbar();
    expect(bar).toHaveAttribute("aria-keyshortcuts", "Alt+F10");
    const help = (bar.getAttribute("aria-describedby") ?? "").split(/\s+/).map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
    expect(help).toMatch(/Alt\+F10/);
    expect(help).toMatch(/Escape/);
    // Above the editor's text, not over it.
    const editorRoot = container.querySelector(".ProseMirror");
    expect(bar.compareDocumentPosition(editorRoot!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("is not there on a read-only page", async () => {
    await open(text(), false);
    expect(screen.queryByRole("toolbar", { name: "Formatting" })).toBeNull();
  });
});

describe("T098 — marks", () => {
  it.each([
    ["Bold", "bold"],
    ["Italic", "italic"],
    ["Strikethrough", "strike"],
    ["Code", "code"],
  ])("%s toggles its mark on the selection, shows it active, and keeps the selection", async (name, mark) => {
    const { editor } = await open(text());
    editor.view.focus();
    selectWord(editor, "p1", "world");
    await advance();
    const { from, to } = editor.state.selection;
    expect(button(name)).toHaveAttribute("aria-pressed", "false");
    const kept = await press(name);
    expect(kept).toBe(false);
    expect(editor.isActive(mark)).toBe(true);
    expect(button(name)).toHaveAttribute("aria-pressed", "true");
    expect(editor.state.selection.from).toBe(from);
    expect(editor.state.selection.to).toBe(to);
    expect(editor.view.hasFocus()).toBe(true);
    await press(name);
    expect(editor.isActive(mark)).toBe(false);
  });

  it("shows what is active where the cursor is", async () => {
    const { editor } = await open([
      row("p1", "paragraph", { type: "paragraph", content: [{ type: "text", text: "bold", marks: [{ type: "bold" }] }, { type: "text", text: " plain" }] }, 0),
    ]);
    editor.commands.setTextSelection(3);
    await advance();
    expect(button("Bold")).toHaveAttribute("aria-pressed", "true");
    editor.commands.setTextSelection(9);
    await advance();
    expect(button("Bold")).toHaveAttribute("aria-pressed", "false");
  });
});

describe("T098 — blocks", () => {
  it.each([1, 2, 3, 4])("Heading %i sets that level, shows it, keeps the block's id, and a second press turns it back to text", async (level) => {
    const { editor } = await open(text());
    cursorAtEndOf(editor, "p1");
    await press(`Heading ${level}`);
    const first = editor.state.doc.child(0);
    expect(first.type.name).toBe("heading");
    expect(first.attrs.level).toBe(level);
    expect(first.attrs.blockId).toBe("p1");
    expect(button(`Heading ${level}`)).toHaveAttribute("aria-pressed", "true");
    await press(`Heading ${level}`);
    expect(editor.state.doc.child(0).type.name).toBe("paragraph");
    expect(editor.state.doc.child(0).attrs.blockId).toBe("p1");
  });

  it.each([
    ["Bullet list", "bulletList"],
    ["Numbered list", "orderedList"],
    ["Check list", "taskList"],
    ["Quote", "blockquote"],
    ["Code block", "codeBlock"],
  ])("%s turns the block into a %s that keeps the block's id, and shows it", async (name, type) => {
    const { editor } = await open(text());
    cursorAtEndOf(editor, "p2");
    await press(name);
    expect(topTypes(editor)).toEqual(["paragraph", type]);
    expect(editor.state.doc.child(1).attrs.blockId).toBe("p2");
    expect(button(name)).toHaveAttribute("aria-pressed", "true");
    await press(name);
    expect(topTypes(editor)).toEqual(["paragraph", "paragraph"]);
    expect(editor.state.doc.child(1).attrs.blockId).toBe("p2");
  });

  it("Divider inserts a horizontal rule after the cursor's block", async () => {
    const { editor } = await open(text());
    cursorAtEndOf(editor, "p1");
    await press("Divider");
    expect(topTypes(editor)).toContain("horizontalRule");
    await advance(2_000);
    const put = net.puts()[net.puts().length - 1]?.body as SaveDocumentInput;
    expect(put.blocks.some((b) => "type" in b && b.type === "divider")).toBe(true);
  });
});

describe("T098 — undo and redo", () => {
  it("are disabled with nothing to undo, then undo and redo the last change through the editor's commands", async () => {
    const { editor } = await open(text());
    expect(disabled("Undo")).toBe(true);
    expect(disabled("Redo")).toBe(true);
    cursorAtEndOf(editor, "p1");
    typeText(editor, "!");
    await advance();
    expect(disabled("Undo")).toBe(false);
    await press("Undo");
    expect(editor.state.doc.child(0).textContent).toBe("Hello world");
    expect(disabled("Redo")).toBe(false);
    await press("Redo");
    expect(editor.state.doc.child(0).textContent).toBe("Hello world!");
  });

  it("a button right after typing is its own undo step", async () => {
    const { editor } = await open(text());
    editor.view.focus();
    cursorAtEndOf(editor, "p1");
    typeText(editor, "!");
    await advance();
    selectWord(editor, "p1", "world!");
    await press("Bold");
    expect(editor.isActive("bold")).toBe(true);
    await press("Undo");
    expect(editor.state.doc.child(0).textContent).toBe("Hello world!");
    let bold = false;
    editor.state.doc.descendants((node) => {
      if (node.marks.some((m) => m.type.name === "bold")) bold = true;
    });
    expect(bold).toBe(false);
  });

  it("a block change right after typing is its own undo step, even though it touches the typing", async () => {
    const { editor } = await open(text());
    editor.view.focus();
    cursorAtEndOf(editor, "p1");
    typeText(editor, "!");
    await advance();
    await press("Heading 2");
    expect(editor.state.doc.child(0).type.name).toBe("heading");
    await press("Undo");
    expect(editor.state.doc.child(0).type.name).toBe("paragraph");
    expect(editor.state.doc.child(0).textContent).toBe("Hello world!");
  });

  it("run whatever undo and redo commands the editor has, so another history can replace this one", async () => {
    const calls: string[] = [];
    const OtherHistory = Extension.create({
      name: "otherHistory",
      addCommands: () => ({
        // Asked with no dispatch, a command only says whether it can run.
        undo:
          () =>
          ({ dispatch }) => {
            if (dispatch !== undefined) calls.push("undo");
            return true;
          },
        redo:
          () =>
          ({ dispatch }) => {
            if (dispatch !== undefined) calls.push("redo");
            return true;
          },
      }),
    });
    const { editor } = mountDoc(doc(paragraph("p1", "Hello")), { extensions: [OtherHistory] });
    render(<FormatToolbar editor={editor} />);
    await advance();
    expect(disabled("Undo")).toBe(false);
    await press("Undo");
    await press("Redo");
    expect(calls).toEqual(["undo", "redo"]);
  });
});

describe("T098 — what the place allows", () => {
  it("in a code block the marks are disabled", async () => {
    const { editor } = await open([row("c1", "codeBlock", "let a = 1;", 0)]);
    editor.commands.setTextSelection(3);
    await advance();
    expect(disabled("Bold")).toBe(true);
    expect(disabled("Link")).toBe(true);
    expect(button("Code block")).toHaveAttribute("aria-pressed", "true");
    await press("Bold");
    expect(editor.isActive("bold")).toBe(false);
  });

  it("in a table cell text, headings and lists are allowed; quote, code block and divider are not", async () => {
    const { editor } = await open([row("t1", "table", { rows: [["A", "B"], ["c", "d"]] }, 0)]);
    let pos = -1;
    editor.state.doc.descendants((node, p) => {
      if (pos < 0 && node.type.name === "tableCell" && node.textContent === "c") pos = p + 2;
      return pos < 0;
    });
    editor.commands.setTextSelection(pos);
    await advance();
    expect(disabled("Bold")).toBe(false);
    expect(disabled("Heading 2")).toBe(false);
    expect(disabled("Bullet list")).toBe(false);
    expect(disabled("Quote")).toBe(true);
    expect(disabled("Code block")).toBe(true);
    expect(disabled("Divider")).toBe(true);
  });

  it("with an island selected nothing that would change or nest it is offered", async () => {
    const { editor } = await open([row("p1", "paragraph", { text: "Hi" }, 0), row("b1", "button", {}, 1, { props: { label: "Go", actions: [] } })]);
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, editor.state.doc.child(0).nodeSize)));
    await advance();
    for (const name of ["Bold", "Heading 1", "Bullet list", "Quote", "Code block", "Divider", "Link"]) expect(disabled(name)).toBe(true);
    await press("Quote");
    await press("Divider");
    expect(topTypes(editor)).toEqual(["paragraph", "island"]);
  });

  it("a selection over an island does not wrap it in a list or quote", async () => {
    const { editor } = await open([
      row("p1", "paragraph", { text: "One" }, 0),
      row("b1", "button", {}, 1, { props: { label: "Go", actions: [] } }),
      row("p2", "paragraph", { text: "Two" }, 2),
    ]);
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 2, editor.state.doc.content.size - 2)));
    await advance();
    expect(disabled("Bullet list")).toBe(true);
    expect(disabled("Quote")).toBe(true);
  });
});

describe("T098 — keyboard", () => {
  it("is one tab stop; the arrows, Home and End move between buttons; Alt+F10 enters and Escape leaves", async () => {
    const { editor } = await open(text());
    editor.view.focus();
    cursorAtEndOf(editor, "p1");
    const stops = within(toolbar())
      .getAllByRole("button")
      .filter((b) => b.getAttribute("tabindex") === "0");
    expect(stops).toHaveLength(1);
    pressKey(editor, "F10", { altKey: true });
    await advance();
    expect(document.activeElement).toBe(button("Bold"));
    fireEvent.keyDown(button("Bold"), { key: "ArrowRight" });
    expect(document.activeElement).toBe(button("Italic"));
    fireEvent.keyDown(button("Italic"), { key: "ArrowLeft" });
    fireEvent.keyDown(button("Bold"), { key: "ArrowLeft" });
    expect(document.activeElement).toBe(button("Redo"));
    fireEvent.keyDown(button("Redo"), { key: "Home" });
    expect(document.activeElement).toBe(button("Bold"));
    fireEvent.keyDown(button("Bold"), { key: "End" });
    expect(document.activeElement).toBe(button("Redo"));
    expect(button("Redo")).toHaveAttribute("tabindex", "0");
    expect(button("Bold")).toHaveAttribute("tabindex", "-1");
    // A keyboard press acts on the editor's selection and leaves focus in the toolbar.
    fireEvent.keyDown(button("Redo"), { key: "Home" });
    fireEvent.click(button("Bold"));
    await advance();
    expect(editor.isActive("bold")).toBe(true);
    fireEvent.keyDown(button("Bold"), { key: "Escape" });
    await advance();
    expect(editor.view.hasFocus()).toBe(true);
  });

  it("follows the direction of the block at the cursor", async () => {
    const { editor } = await open([row("r1", "paragraph", { text: "مرحبا بالعالم" }, 0, { direction: "rtl" })]);
    cursorAtEndOf(editor, "r1");
    await advance();
    expect(toolbar()).toHaveAttribute("dir", "rtl");
    button("Bold").focus();
    fireEvent.keyDown(button("Bold"), { key: "ArrowLeft" });
    expect(document.activeElement).toBe(button("Italic"));
  });
});

describe("T098 — link", () => {
  it("asks for the address in the page, makes a bare host https, and never uses window.prompt", async () => {
    const prompt = vi.spyOn(window, "prompt");
    const { editor } = await open(text());
    editor.view.focus();
    selectWord(editor, "p1", "world");
    await press("Link");
    const input = screen.getByRole("textbox", { name: "Link address" });
    expect(document.activeElement).toBe(input);
    fireEvent.change(input, { target: { value: "example.com/docs" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await advance();
    expect(editor.getAttributes("link").href).toBe("https://example.com/docs");
    expect(screen.queryByRole("textbox", { name: "Link address" })).toBeNull();
    expect(prompt).not.toHaveBeenCalled();
    expect(button("Link")).toHaveAttribute("aria-pressed", "true");
  });

  it("edits and removes an existing link", async () => {
    const { editor } = await open([
      row("p1", "paragraph", { type: "paragraph", content: [{ type: "text", text: "site", marks: [{ type: "link", attrs: { href: "https://a.example" } }] }, { type: "text", text: " after" }] }, 0),
    ]);
    editor.view.focus();
    editor.commands.setTextSelection(3);
    await press("Link");
    const input = screen.getByRole("textbox", { name: "Link address" });
    expect(input).toHaveValue("https://a.example");
    fireEvent.change(input, { target: { value: "https://b.example" } });
    fireEvent.click(screen.getByRole("button", { name: "Apply link" }));
    await advance();
    editor.commands.setTextSelection(2);
    expect(editor.getAttributes("link").href).toBe("https://b.example");
    // The whole link changed, not only the cursor's letter.
    editor.commands.setTextSelection(5);
    expect(editor.getAttributes("link").href).toBe("https://b.example");
    await press("Link");
    fireEvent.click(screen.getByRole("button", { name: "Remove link" }));
    await advance();
    expect(editor.state.doc.child(0).textContent).toBe("site after");
    let linked = false;
    editor.state.doc.descendants((node) => {
      if (node.marks.some((m) => m.type.name === "link")) linked = true;
    });
    expect(linked).toBe(false);
  });

  it("refuses an address the page may not hold, says why, and changes nothing", async () => {
    const { editor } = await open(text());
    selectWord(editor, "p1", "world");
    const before = editor.state.doc;
    await press("Link");
    const input = screen.getByRole("textbox", { name: "Link address" });
    fireEvent.change(input, { target: { value: "javascript:alert(1)" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await advance();
    expect(screen.getByRole("alert").textContent).toMatch(/https:\/\//);
    expect(editor.state.doc.eq(before)).toBe(true);
    fireEvent.keyDown(screen.getByRole("textbox", { name: "Link address" }), { key: "Escape" });
    await advance();
    expect(screen.queryByRole("textbox", { name: "Link address" })).toBeNull();
    expect(editor.state.doc.eq(before)).toBe(true);
  });

  it("reads an address the way the toolbar will store it", () => {
    expect(linkTarget("example.com")).toEqual({ href: "https://example.com" });
    expect(linkTarget("  sub.example.co.uk:8080/a?b#c ")).toEqual({ href: "https://sub.example.co.uk:8080/a?b#c" });
    expect(linkTarget("https://x.test")).toEqual({ href: "https://x.test" });
    expect(linkTarget("mailto:a@b.test")).toEqual({ href: "mailto:a@b.test" });
    expect(linkTarget("/pages/1")).toEqual({ href: "/pages/1" });
    expect(linkTarget("#top")).toEqual({ href: "#top" });
    expect("error" in linkTarget("javascript:alert(1)")).toBe(true);
    expect("error" in linkTarget("ftp://x.test")).toBe(true);
    expect("error" in linkTarget("")).toBe(true);
  });
});

describe("T098 — inside an island", () => {
  it("does nothing and shows itself disabled while the focus is in an island", async () => {
    const { editor, container } = await open([row("p1", "paragraph", { text: "Hi" }, 0), row("b1", "button", {}, 1, { props: { label: "Go", actions: [] } })]);
    const inside = container.querySelector<HTMLElement>("[data-island-content]");
    if (inside === null) throw new Error("no island content");
    const field = document.createElement("input");
    field.setAttribute("aria-label", "island field");
    inside.appendChild(field);
    act(() => field.focus());
    await advance();
    expect(toolbar()).toHaveAttribute("aria-disabled", "true");
    for (const name of BUTTONS) expect(disabled(name)).toBe(true);
    const before = editor.state.doc;
    await press("Heading 1");
    await press("Bold");
    expect(editor.state.doc.eq(before)).toBe(true);
    cursorAtStartOf(editor, "p1");
    act(() => editor.view.focus());
    await advance();
    expect(disabled("Bold")).toBe(false);
  });
});
