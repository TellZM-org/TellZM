/**
 * T099 — the block menu on the handle: Duplicate, Move up, Move down, Delete.
 *
 * A click, or Enter on the handle, opens it; dragging still moves the block,
 * and a drag is never taken for a click. Duplicate gives new ids and copies an
 * island's settings (a whiteboard or form as the old Clone did: the same
 * settings under a new id); it is not offered for an opaque block or a block
 * holding a nested island. Deleting a form with submissions asks first, as it
 * does when that cannot be found out. Focus goes to the next block after
 * Delete and back to the handle after Escape.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, within } from "@testing-library/react";
import { notifyManager } from "@tanstack/react-query";
import type { Editor } from "@tiptap/core";
import { NodeSelection } from "@tiptap/pm/state";
import type { PageBlockDTO, SaveDocumentInput } from "@axon/shared-types";
import { answerWith, cursorAtEndOf, jsonResponse, nextTestUser, pressKey, questionDialog, renderEditor, row, stubFetch, typeText, waitForEditor } from "./editorHarness";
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
  vi.restoreAllMocks();
});

async function advance(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/** Lets real I/O run (a `Response` body is read asynchronously) until `check` holds. */
async function until(check: () => boolean): Promise<void> {
  const deadline = performance.now() + 5_000;
  while (!check() && performance.now() < deadline) {
    await act(async () => {
      await new Promise<void>((resolve) => setImmediate(resolve));
      await vi.advanceTimersByTimeAsync(0);
    });
  }
  expect(check()).toBe(true);
}

async function open(blocks: PageBlockDTO[]) {
  const rendered = renderEditor(blocks);
  const editor = await waitForEditor(rendered.container);
  await advance();
  return { ...rendered, editor };
}

function ids(editor: Editor): unknown[] {
  const out: unknown[] = [];
  editor.state.doc.forEach((node) => out.push(node.attrs.blockId));
  return out;
}

/** Puts the gutter beside the top-level block with this id (the selection in it, the editor focused). */
async function besides(editor: Editor, id: string): Promise<void> {
  act(() => editor.view.focus());
  let pos = -1;
  editor.state.doc.forEach((node, p) => {
    if (node.attrs.blockId === id) pos = p;
  });
  const node = editor.state.doc.nodeAt(pos);
  if (node === null) throw new Error(`no block ${id}`);
  if (node.isTextblock) cursorAtEndOf(editor, id);
  else editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, pos)));
  await advance();
}

function handle(): HTMLElement {
  return screen.getByRole("button", { name: "Move block" });
}

async function openMenu(): Promise<HTMLElement> {
  fireEvent.click(handle());
  await advance();
  return screen.getByRole("menu", { name: "Block actions" });
}

function item(name: string): HTMLElement {
  return within(screen.getByRole("menu", { name: "Block actions" })).getByRole("menuitem", { name });
}

async function choose(name: string): Promise<void> {
  fireEvent.click(item(name));
  await advance();
}

function lastPut(): SaveDocumentInput {
  const put = net.puts()[net.puts().length - 1];
  if (put === undefined) throw new Error("no PUT");
  return put.body as SaveDocumentInput;
}

const three = () => [row("a", "paragraph", { text: "one" }, 0), row("b", "paragraph", { text: "two" }, 1), row("c", "paragraph", { text: "three" }, 2)];
const buttonIsland = (id: string, position: number) => row(id, "button", {}, position, { props: { label: "Go", actions: [{ type: "open_url", url: "https://x.test" }] } });

describe("T099 — opening the menu", () => {
  it("a click on the handle opens it with the four entries, focus on the first; Escape closes it and returns to the handle", async () => {
    const { editor } = await open(three());
    await besides(editor, "b");
    expect(handle()).toHaveAttribute("aria-haspopup", "menu");
    const menu = await openMenu();
    expect(handle()).toHaveAttribute("aria-expanded", "true");
    expect(within(menu).getAllByRole("menuitem").map((el) => el.textContent)).toEqual(["Duplicate", "Move up", "Move down", "Delete"]);
    expect(document.activeElement).toBe(item("Duplicate"));
    fireEvent.keyDown(item("Duplicate"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(item("Move up"));
    fireEvent.keyDown(item("Move up"), { key: "End" });
    expect(document.activeElement).toBe(item("Delete"));
    fireEvent.keyDown(item("Delete"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(item("Duplicate"));
    fireEvent.keyDown(item("Duplicate"), { key: "Escape" });
    await advance();
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(handle());
    expect(ids(editor)).toEqual(["a", "b", "c"]);
  });

  it("Enter on the handle opens it (the handle is a button); the arrow keys on the handle still move the block", async () => {
    const { editor } = await open(three());
    await besides(editor, "b");
    handle().focus();
    fireEvent.keyDown(handle(), { key: "ArrowDown" });
    await advance();
    expect(ids(editor)).toEqual(["a", "c", "b"]);
    expect(screen.queryByRole("menu")).toBeNull();
    // A browser turns Enter on a button into a click.
    fireEvent.keyDown(handle(), { key: "Enter" });
    fireEvent.click(handle());
    await advance();
    expect(screen.getByRole("menu", { name: "Block actions" })).toBeInTheDocument();
  });

  it("a drag is not taken for a click: no menu after a drag, and the drag still starts the block's move", async () => {
    const { editor } = await open(three());
    await besides(editor, "b");
    const data = { clearData: vi.fn(), setData: vi.fn(), setDragImage: vi.fn(), effectAllowed: "" };
    fireEvent.pointerDown(handle());
    fireEvent.dragStart(handle(), { dataTransfer: data });
    expect(editor.view.dragging).not.toBeNull();
    fireEvent.dragEnd(handle(), { dataTransfer: data });
    fireEvent.click(handle());
    await advance();
    expect(screen.queryByRole("menu")).toBeNull();
    // The next plain click opens it.
    fireEvent.pointerDown(handle());
    fireEvent.click(handle());
    await advance();
    expect(screen.getByRole("menu", { name: "Block actions" })).toBeInTheDocument();
  });
});

describe("T099 fix round 1 — the handle (M1, M2)", () => {
  it("a second click on the handle closes the menu", async () => {
    const { editor } = await open(three());
    await besides(editor, "b");
    await openMenu();
    // A real click: the pointer goes down on the handle (outside the menu), then the click.
    fireEvent.pointerDown(handle());
    fireEvent.mouseDown(handle());
    fireEvent.click(handle());
    await advance();
    expect(screen.queryByRole("menu")).toBeNull();
    expect(handle()).toHaveAttribute("aria-expanded", "false");
  });

  it("Enter on the handle right after a drag opens the menu", async () => {
    const { editor } = await open(three());
    await besides(editor, "b");
    const data = { clearData: vi.fn(), setData: vi.fn(), setDragImage: vi.fn(), effectAllowed: "" };
    fireEvent.pointerDown(handle());
    fireEvent.dragStart(handle(), { dataTransfer: data });
    fireEvent.dragEnd(handle(), { dataTransfer: data });
    await advance();
    handle().focus();
    fireEvent.keyDown(handle(), { key: "Enter" });
    fireEvent.click(handle());
    await advance();
    expect(screen.getByRole("menu", { name: "Block actions" })).toBeInTheDocument();
  });
});

describe("T099 fix round 1 — the block is found by its id when the entry runs (M6)", () => {
  it("Move down moves the block the menu was opened on, even after a block was put before it", async () => {
    const { editor } = await open(three());
    await besides(editor, "b");
    await openMenu();
    // Meanwhile another change puts a block at the top (a remote edit, an assistant's insert).
    const para = editor.schema.nodes.paragraph?.create({ blockId: "z" }, editor.schema.text("new"));
    if (para === undefined) throw new Error("no paragraph type");
    editor.view.dispatch(editor.state.tr.insert(0, para));
    await choose("Move down");
    expect(ids(editor)).toEqual(["z", "a", "c", "b"]);
  });

  it("Duplicate copies the block the menu was opened on, even after a block was put before it", async () => {
    const { editor } = await open(three());
    await besides(editor, "b");
    await openMenu();
    const para = editor.schema.nodes.paragraph?.create({ blockId: "z" }, editor.schema.text("new"));
    if (para === undefined) throw new Error("no paragraph type");
    editor.view.dispatch(editor.state.tr.insert(0, para));
    await choose("Duplicate");
    expect(editor.state.doc.child(3).textContent).toBe("two");
    expect(ids(editor).slice(0, 3)).toEqual(["z", "a", "b"]);
  });
});

describe("T099 fix round 2 — only the block's id counts (N3)", () => {
  const GONE = "This block is no longer there.";

  function said(container: HTMLElement): string {
    return container.querySelector("[aria-live='polite']:not([role])")?.textContent ?? "";
  }

  /** A change from elsewhere (another person, an assistant): the top-level block with this id goes. */
  function removeById(editor: Editor, id: string): void {
    let from = -1;
    let size = 0;
    editor.state.doc.forEach((node, offset) => {
      if (node.attrs.blockId === id) {
        from = offset;
        size = node.nodeSize;
      }
    });
    editor.view.dispatch(editor.state.tr.delete(from, from + size));
  }

  function insertAbove(editor: Editor, id = "z"): void {
    const para = editor.schema.nodes.paragraph?.create({ blockId: id }, editor.schema.text("new"));
    if (para === undefined) throw new Error("no paragraph type");
    editor.view.dispatch(editor.state.tr.insert(0, para));
  }

  it("the menu open on a block that goes: it closes, nothing changes, it is said, and the focus is in the text", async () => {
    const { editor, container } = await open(three());
    await besides(editor, "b");
    await openMenu();
    act(() => removeById(editor, "b"));
    await advance();
    expect(screen.queryByRole("menu")).toBeNull();
    expect(ids(editor)).toEqual(["a", "c"]);
    expect(said(container)).toBe(GONE);
    expect(document.activeElement).toBe(editor.view.dom);
  });

  for (const entry of ["Duplicate", "Move up", "Move down", "Delete"]) {
    it(`${entry} chosen as its block goes acts on no other block`, async () => {
      const { editor, container } = await open(three());
      await besides(editor, "b");
      await openMenu();
      const el = item(entry);
      // The removal and the press land before the menu renders again.
      act(() => {
        removeById(editor, "b");
        fireEvent.click(el);
      });
      await advance();
      expect(ids(editor)).toEqual(["a", "c"]);
      expect(editor.state.doc.textContent).toBe("onethree");
      expect(screen.queryByRole("menu")).toBeNull();
      expect(said(container)).toBe(GONE);
      expect(document.activeElement).toBe(editor.view.dom);
    });
  }

  it("the block goes while the pointer is down on an entry: once the press ends, the focus is in the text, not on nothing (fix round 3, R2-4)", async () => {
    const { editor, container } = await open(three());
    await besides(editor, "b");
    await openMenu();
    const entry = item("Delete");
    entry.addEventListener("pointerdown", () => removeById(editor, "b"), { once: true });
    act(() => {
      fireEvent.pointerDown(entry);
    });
    // What the browser does on the press: the focus moves to what was pressed, and that is gone, so to nothing.
    act(() => {
      (document.activeElement as HTMLElement | null)?.blur();
    });
    expect(document.activeElement).toBe(document.body);
    act(() => {
      fireEvent.pointerUp(document.body);
      fireEvent.click(document.body);
    });
    await advance();
    expect(ids(editor)).toEqual(["a", "c"]);
    expect(said(container)).toBe(GONE);
    expect(document.activeElement).toBe(editor.view.dom);
  });

  it("Move up and Delete after a block was put above find their block by its id", async () => {
    const { editor } = await open(three());
    await besides(editor, "b");
    await openMenu();
    insertAbove(editor);
    await choose("Move up");
    expect(ids(editor)).toEqual(["z", "b", "a", "c"]);
    await besides(editor, "b");
    await openMenu();
    insertAbove(editor, "y");
    await choose("Delete");
    expect(ids(editor)).toEqual(["y", "z", "a", "c"]);
  });

  it("the keyboard move of a block that goes moves nothing, and says so", async () => {
    const { editor, container } = await open(three());
    await besides(editor, "b");
    handle().focus();
    const h = handle();
    act(() => {
      removeById(editor, "b");
      fireEvent.keyDown(h, { key: "ArrowDown" });
    });
    await advance();
    expect(ids(editor)).toEqual(["a", "c"]);
    expect(said(container)).toBe(GONE);
    expect(document.activeElement).toBe(editor.view.dom);
  });

  it("the keyboard move after a block was put above moves its own block", async () => {
    const { editor } = await open(three());
    await besides(editor, "b");
    handle().focus();
    const h = handle();
    act(() => {
      insertAbove(editor);
      fireEvent.keyDown(h, { key: "ArrowDown" });
    });
    await advance();
    expect(ids(editor)).toEqual(["z", "a", "c", "b"]);
  });

  it("a drag whose block goes before the drop moves nothing, and says so; one put above changes nothing for it", async () => {
    const { editor, container } = await open(three());
    const { view } = editor;
    const data = { clearData: vi.fn(), setData: vi.fn(), setDragImage: vi.fn(), effectAllowed: "" };
    const drop = (pos: number) => {
      vi.spyOn(view, "posAtCoords").mockReturnValue({ pos, inside: -1, affinity: 1 });
      const event = new Event("drop", { bubbles: true, cancelable: true });
      Object.defineProperty(event, "dataTransfer", { value: { getData: () => "", types: [], files: [], dropEffect: "move" } });
      Object.defineProperty(event, "clientX", { value: 10 });
      Object.defineProperty(event, "clientY", { value: 10 });
      act(() => {
        view.dom.dispatchEvent(event);
      });
    };
    await besides(editor, "b");
    fireEvent.pointerDown(handle());
    fireEvent.dragStart(handle(), { dataTransfer: data });
    act(() => removeById(editor, "b"));
    // Dropped at the end of the page.
    drop(view.state.doc.content.size - 1);
    await advance();
    expect(ids(editor)).toEqual(["a", "c"]);
    expect(said(container)).toBe(GONE);
    expect(document.activeElement).toBe(view.dom);

    await besides(editor, "a");
    fireEvent.pointerDown(handle());
    fireEvent.dragStart(handle(), { dataTransfer: data });
    act(() => insertAbove(editor));
    drop(view.state.doc.content.size - 1);
    await advance();
    expect(ids(editor)).toEqual(["z", "c", "a"]);
  });
});

describe("T099 — a text block", () => {
  it("Duplicate puts a copy after it under a new id, one undo step, and saves it", async () => {
    const { editor } = await open(three());
    await besides(editor, "b");
    await openMenu();
    await choose("Duplicate");
    const now = ids(editor);
    expect(now).toHaveLength(4);
    expect(now.slice(0, 2)).toEqual(["a", "b"]);
    expect(now[2]).toMatch(/^b_[0-9a-f]{24}$/);
    expect(editor.state.doc.child(2).textContent).toBe("two");
    expect(editor.state.selection.$from.node(1).attrs.blockId).toBe(now[2]);
    await advance(2_000);
    expect(lastPut().blocks.map((b) => b.id)).toEqual(now);
  });

  it("Move up and Move down move it by one and keep its id; at the ends they are disabled with the reason", async () => {
    const { editor } = await open(three());
    await besides(editor, "a");
    await openMenu();
    expect(item("Move up")).toHaveAttribute("aria-disabled", "true");
    expect(document.getElementById(item("Move up").getAttribute("aria-describedby") ?? "")?.textContent).toBe("This block is already first.");
    await choose("Move up");
    // A disabled entry does nothing and the menu stays open.
    expect(ids(editor)).toEqual(["a", "b", "c"]);
    expect(screen.getByRole("menu", { name: "Block actions" })).toBeInTheDocument();
    await choose("Move down");
    expect(ids(editor)).toEqual(["b", "a", "c"]);
    expect(document.activeElement).toBe(handle());
    await openMenu();
    await choose("Move up");
    expect(ids(editor)).toEqual(["a", "b", "c"]);
  });

  it("Delete right after typing in the block is undone on its own: the typing stays", async () => {
    const { editor } = await open(three());
    await besides(editor, "b");
    typeText(editor, "!");
    await advance();
    await openMenu();
    await choose("Delete");
    expect(ids(editor)).toEqual(["a", "c"]);
    pressKey(editor, "z", { ctrlKey: true });
    await advance();
    expect(ids(editor)).toEqual(["a", "b", "c"]);
    expect(editor.state.doc.child(1).textContent).toBe("two!");
  });

  it("Delete removes it and puts the focus in the next block", async () => {
    const { editor } = await open(three());
    await besides(editor, "b");
    await openMenu();
    await choose("Delete");
    expect(ids(editor)).toEqual(["a", "c"]);
    expect(editor.view.hasFocus()).toBe(true);
    expect(editor.state.selection.$from.node(1).attrs.blockId).toBe("c");
  });

  it("Delete of the last block puts the focus in the one before", async () => {
    const { editor } = await open(three());
    await besides(editor, "c");
    await openMenu();
    await choose("Delete");
    expect(ids(editor)).toEqual(["a", "b"]);
    expect(editor.state.selection.$from.node(1).attrs.blockId).toBe("b");
  });

  it("Delete of the only block leaves one empty paragraph to type in", async () => {
    const { editor } = await open([row("only", "paragraph", { text: "x" }, 0)]);
    await besides(editor, "only");
    await openMenu();
    await choose("Delete");
    expect(editor.state.doc.childCount).toBe(1);
    expect(editor.state.doc.child(0).type.name).toBe("paragraph");
    expect(editor.state.doc.textContent).toBe("");
    expect(editor.state.doc.child(0).attrs.blockId).not.toBe("only");
  });
});

describe("T099 — an island", () => {
  it("Duplicate copies its type and settings under a new id", async () => {
    const { editor } = await open([row("p1", "paragraph", { text: "Hi" }, 0), buttonIsland("i1", 1)]);
    await besides(editor, "i1");
    await openMenu();
    await choose("Duplicate");
    const copy = editor.state.doc.child(2);
    expect(copy.type.name).toBe("island");
    expect(copy.attrs.blockId).not.toBe("i1");
    expect(copy.attrs.blockType).toBe("button");
    expect(copy.attrs.props).toEqual(editor.state.doc.child(1).attrs.props);
    expect(copy.attrs.content).toEqual(editor.state.doc.child(1).attrs.content);
    expect(copy.attrs.props).not.toBe(editor.state.doc.child(1).attrs.props);
  });

  it("a whiteboard is duplicated as the old Clone did: the same whiteboard under a new block", async () => {
    const { editor } = await open([row("w1", "whiteboard", {}, 0, { props: { whiteboardId: "board-1" } })]);
    await besides(editor, "w1");
    await openMenu();
    await choose("Duplicate");
    expect(editor.state.doc.childCount).toBe(2);
    expect(editor.state.doc.child(1).attrs.props).toEqual({ whiteboardId: "board-1" });
    expect(editor.state.doc.child(1).attrs.blockId).not.toBe("w1");
  });

  it("Move down and Move up keep its id", async () => {
    const { editor } = await open([buttonIsland("i1", 0), row("p1", "paragraph", { text: "Hi" }, 1)]);
    await besides(editor, "i1");
    await openMenu();
    await choose("Move down");
    expect(ids(editor)).toEqual(["p1", "i1"]);
    await openMenu();
    await choose("Move up");
    expect(ids(editor)).toEqual(["i1", "p1"]);
  });

  it("Delete of an island without people's data asks nothing and focuses the next block", async () => {
    const { editor } = await open([buttonIsland("i1", 0), row("p1", "paragraph", { text: "Hi" }, 1)]);
    await besides(editor, "i1");
    await openMenu();
    await choose("Delete");
    expect(ids(editor)).toEqual(["p1"]);
    expect(questionDialog()).toBeNull();
    expect(editor.view.hasFocus()).toBe(true);
  });

  it("Duplicate is not offered for an opaque block only", async () => {
    const { editor } = await open([row("o1", "", { text: "kept" }, 0), row("p1", "paragraph", { text: "after" }, 1)]);
    expect(editor.state.doc.child(0).attrs.blockType).toBe("page-live:opaque");
    await besides(editor, "o1");
    await openMenu();
    expect(within(screen.getByRole("menu")).queryByRole("menuitem", { name: "Duplicate" })).toBeNull();
    expect(item("Delete")).toBeInTheDocument();
  });

  it("columns that hold an island are duplicated with the island's settings, as the old Clone did (I2)", async () => {
    const columns = row(
      "col",
      "columnList",
      {
        type: "columnList",
        content: [
          { type: "column", content: [{ type: "island", attrs: { blockType: "button", content: {}, props: { label: "x", actions: [] } } }] },
          { type: "column", content: [{ type: "paragraph", content: [{ type: "text", text: "right" }] }] },
        ],
      },
      0,
      { props: { columnCount: 2, ratio: "1:1" } },
    );
    const { editor } = await open([columns, row("p1", "paragraph", { text: "after" }, 1)]);
    await besides(editor, "col");
    await openMenu();
    await choose("Duplicate");
    expect(ids(editor)).toHaveLength(3);
    const copy = editor.state.doc.child(1);
    expect(copy.type.name).toBe("columnList");
    expect(copy.attrs.blockId).not.toBe("col");
    expect(copy.textContent).toBe("right");
    let island: { props: unknown; blockId: unknown } | null = null;
    copy.descendants((node) => {
      if (node.type.name === "island") island = { props: node.attrs.props, blockId: node.attrs.blockId };
    });
    expect(island).toEqual({ props: { label: "x", actions: [] }, blockId: null });
  });
});

describe("T099 — deleting a form", () => {
  const form = (position = 0) => row("f1", "form", {}, position, { props: { title: "Survey", fields: [], submitLabel: "Send" } });
  const submissions = (pageId: string, blockId: string) => `/pages/${pageId}/blocks/${blockId}/submissions`;

  it("with submissions it asks first, in the app's dialog (T102): Cancel keeps it, Delete deletes it", async () => {
    const confirm = vi.spyOn(window, "confirm");
    const { editor } = await open([form(), row("p1", "paragraph", { text: "after" }, 1)]);
    net.replyTo("GET", () => Promise.resolve(jsonResponse(200, { success: true, data: { items: [{ id: "s1" }], nextCursor: null } })));
    await besides(editor, "f1");
    await openMenu();
    await choose("Delete");
    await until(() => questionDialog() !== null);
    expect(questionDialog()?.textContent).toContain("This form has submissions. Delete the form anyway?");
    expect(net.calls.some((call) => call.method === "GET" && call.url.includes(submissions("page-1", "f1")))).toBe(true);
    answerWith("Cancel");
    await until(() => questionDialog() === null);
    expect(ids(editor)).toEqual(["f1", "p1"]);
    net.replyTo("GET", () => Promise.resolve(jsonResponse(200, { success: true, data: { items: [{ id: "s1" }], nextCursor: null } })));
    await besides(editor, "f1");
    await openMenu();
    await choose("Delete");
    await until(() => questionDialog() !== null);
    answerWith("Delete");
    await until(() => ids(editor).length === 1);
    expect(confirm).not.toHaveBeenCalled();
    // The menu asked: no notice is added about it.
    expect(screen.queryByText("Form deleted. Undo brings it back with its submissions.")).toBeNull();
    expect(ids(editor)).toEqual(["p1"]);
    expect(editor.view.hasFocus()).toBe(true);
  });

  it("after the question the form is found by its id: a block before it went meanwhile (M6)", async () => {
    let answer: () => void = () => {};
    const { editor } = await open([row("p0", "paragraph", { text: "before" }, 0), form(1), row("p1", "paragraph", { text: "after" }, 2)]);
    // The submissions are counted slowly: meanwhile the page changes.
    net.replyTo("GET", () => new Promise<Response>((resolve) => {
      answer = () => resolve(jsonResponse(200, { success: true, data: { items: [], nextCursor: null } }));
    }));
    await besides(editor, "f1");
    await openMenu();
    await choose("Delete");
    editor.view.dispatch(editor.state.tr.delete(0, editor.state.doc.child(0).nodeSize));
    expect(ids(editor)).toEqual(["f1", "p1"]);
    answer();
    await until(() => ids(editor).length === 1);
    expect(ids(editor)).toEqual(["p1"]);
  });

  it("after the question nothing is deleted when the page can no longer be edited (M6)", async () => {
    let answer: () => void = () => {};
    const { editor } = await open([form(0), row("p1", "paragraph", { text: "after" }, 1)]);
    net.replyTo("GET", () => new Promise<Response>((resolve) => {
      answer = () => resolve(jsonResponse(200, { success: true, data: { items: [], nextCursor: null } }));
    }));
    await besides(editor, "f1");
    await openMenu();
    await choose("Delete");
    act(() => editor.setEditable(false));
    answer();
    await act(async () => {
      for (let i = 0; i < 20; i++) {
        await new Promise<void>((resolve) => setImmediate(resolve));
        await vi.advanceTimersByTimeAsync(0);
      }
    });
    expect(ids(editor)).toEqual(["f1", "p1"]);
  });

  it("without submissions it deletes without asking", async () => {
    const { editor } = await open([form(), row("p1", "paragraph", { text: "after" }, 1)]);
    net.replyTo("GET", () => Promise.resolve(jsonResponse(200, { success: true, data: { items: [], nextCursor: null } })));
    await besides(editor, "f1");
    await openMenu();
    await choose("Delete");
    await until(() => ids(editor).length === 1);
    expect(questionDialog()).toBeNull();
  });

  it("when the submissions cannot be read it asks", async () => {
    const { editor } = await open([form(), row("p1", "paragraph", { text: "after" }, 1)]);
    net.replyTo("GET", "network");
    await besides(editor, "f1");
    await openMenu();
    await choose("Delete");
    await until(() => questionDialog() !== null);
    expect(questionDialog()?.textContent).toContain("The form's submissions could not be checked. Delete the form anyway?");
    answerWith("Cancel");
    await until(() => questionDialog() === null);
    expect(ids(editor)).toEqual(["f1", "p1"]);
  });
});
