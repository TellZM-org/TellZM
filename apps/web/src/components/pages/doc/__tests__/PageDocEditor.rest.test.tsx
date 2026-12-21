/**
 * T026 — the single-document page editor in REST mode: the page opens ready to
 * edit for an editor and saves by itself through `PUT /pages/:pageId/document`.
 *
 * Replaces the five cases of the deleted `PageEditor.block-edits.test.tsx`: an
 * edit shows at once (it is the document), every edited block is saved, two
 * blocks edited inside one window are both saved, and a pending save is sent on
 * unmount.
 *
 * The real API client runs over a stubbed `fetch`, so the requests asserted are
 * the ones a browser would send.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { notifyManager } from "@tanstack/react-query";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import type { SaveDocumentInput } from "@axon/shared-types";
import {
  cursorAtEndOf,
  cursorAtStartOf,
  editorIn,
  paste,
  pressKey,
  refusal,
  renderEditor,
  row,
  stubFetch,
  typeText,
  nextTestUser,
  waitForEditor,
  questionDialog,
  answerWith,
} from "./editorHarness";

const socket: { id: string | undefined } = { id: undefined };
vi.mock("../../../../lib/socket", () => ({ getSocket: () => (socket.id === undefined ? null : socket) }));

const reloadPage = vi.fn();
vi.mock("../../../../lib/navigate", () => ({ reloadPage: () => reloadPage(), assignLocation: vi.fn() }));

const upload = vi.fn();
vi.mock("../../../../lib/upload", () => ({ uploadWorkspaceFile: (...args: unknown[]) => upload(...args) }));

beforeAll(() => {
  if (typeof globalThis.ClipboardEvent === "undefined") {
    class TestClipboardEvent extends Event {
      readonly clipboardData = null;
    }
    Object.defineProperty(globalThis, "ClipboardEvent", { value: TestClipboardEvent, configurable: true });
  }
});

let net: ReturnType<typeof stubFetch>;

beforeEach(() => {
  // setImmediate stays real: lazy island modules and React's scheduler need it.
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
  notifyManager.setScheduler((cb) => cb());
  net = stubFetch();
  socket.id = undefined;
  reloadPage.mockReset();
  upload.mockReset();
});

afterEach(async () => {
  cleanup();
  // A saver outlives its editor on purpose (it sends what is pending after an unmount). Let this
  // test's last requests reach this test's fetch, then drop its timers, so nothing leaks into the next.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  nextTestUser();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Lets React, Tiptap and pending promises run, and moves the clock by `ms`. */
async function advance(ms = 0): Promise<void> {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

/**
 * Waits until `check` holds, e.g. a lazily loaded island has rendered: real I/O turns, and with
 * `clock` also 20 ms of the fake clock per turn (React reveals suspended content on a timer).
 * Only use `clock` where no save timer is pending.
 */
async function until(check: () => boolean, opts: { clock?: boolean } = {}): Promise<void> {
  // Real time, up to 5 s: a lazily imported module is transformed on first use.
  const deadline = performance.now() + 5_000;
  while (!check() && performance.now() < deadline) {
    await act(async () => {
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (opts.clock === true) await vi.advanceTimersByTimeAsync(20);
    });
  }
  expect(check()).toBe(true);
}

function bodyOf(index: number): SaveDocumentInput {
  const put = net.puts()[index];
  if (put === undefined) throw new Error(`no PUT #${index}`);
  return put.body as SaveDocumentInput;
}

function status(): string {
  return screen.getByTestId("header").querySelector("[data-save-state]")?.textContent ?? "";
}

const twoParagraphs = () => [row("p1", "paragraph", { text: "Hello" }, 0), row("p2", "paragraph", { text: "World" }, 1)];

async function open(blocks = twoParagraphs(), opts: Parameters<typeof renderEditor>[1] = {}) {
  const rendered = renderEditor(blocks, opts);
  const editor = await waitForEditor(rendered.container);
  await advance();
  return { ...rendered, editor };
}

function textOf(input: SaveDocumentInput, id: string): string {
  const block = input.blocks.find((b) => b.id === id);
  if (block === undefined || "opaque" in block) return "";
  return JSON.stringify(block.content);
}

describe("PageDocEditor — saving", () => {
  it("opens editable and sends one PUT 2 s after an edit, carrying the page's contentVersion", async () => {
    const { editor } = await open();
    expect(editor.isEditable).toBe(true);
    cursorAtEndOf(editor, "p1");
    typeText(editor, "!");
    await advance(1_900);
    expect(net.puts()).toHaveLength(0);
    await advance(200);
    expect(net.puts()).toHaveLength(1);
    const put = net.puts()[0]!;
    expect(put.url).toMatch(/\/pages\/page-1\/document$/);
    expect(bodyOf(0).baseVersion).toBe(7);
    expect(textOf(bodyOf(0), "p1")).toContain("Hello!");
    await advance(30_000);
    expect(net.puts()).toHaveLength(1);
  });

  it("reads Saving… from the first change until the PUT answers, then Saved", async () => {
    let answer: (response: Response) => void = () => {};
    net.reply(() => new Promise<Response>((resolve) => (answer = resolve)));
    const { editor } = await open();
    expect(status()).toBe("Saved");
    cursorAtEndOf(editor, "p1");
    typeText(editor, "x");
    await advance();
    expect(status()).toBe("Saving…");
    await advance(2_000);
    expect(net.puts()).toHaveLength(1);
    expect(status()).toBe("Saving…");
    answer(new Response(JSON.stringify({ success: true, data: { version: 8 } }), { status: 200 }));
    await advance();
    expect(status()).toBe("Saved");
  });

  it("sends the version the previous PUT returned with the next one", async () => {
    net.setNextVersion(12);
    const { editor } = await open();
    cursorAtEndOf(editor, "p1");
    typeText(editor, "a");
    await advance(2_000);
    typeText(editor, "b");
    await advance(2_000);
    expect(net.puts()).toHaveLength(2);
    expect(bodyOf(0).baseVersion).toBe(7);
    expect(bodyOf(1).baseVersion).toBe(12);
  });

  it("sends one PUT holding both blocks when two blocks are edited inside the window", async () => {
    const { editor } = await open();
    cursorAtEndOf(editor, "p1");
    typeText(editor, "1");
    await advance(1_000);
    cursorAtEndOf(editor, "p2");
    typeText(editor, "2");
    await advance(2_000);
    expect(net.puts()).toHaveLength(1);
    expect(textOf(bodyOf(0), "p1")).toContain("Hello1");
    expect(textOf(bodyOf(0), "p2")).toContain("World2");
  });

  it("saves at least every 10 s while typing never pauses for 2 s", async () => {
    const { editor } = await open();
    cursorAtEndOf(editor, "p1");
    // A change every second from 0 s to 9 s: the 2 s pause never comes.
    typeText(editor, "x");
    for (let i = 0; i < 9; i++) {
      await advance(1_000);
      typeText(editor, "x");
    }
    await advance(999);
    expect(net.puts()).toHaveLength(0);
    await advance(1);
    expect(net.puts()).toHaveLength(1);
    expect(textOf(bodyOf(0), "p1")).toContain("Helloxxxxxxxxxx");
  });

  it("sends a change made while a PUT is in flight after it answers, with the version it returned", async () => {
    let answer: (response: Response) => void = () => {};
    net.reply(() => new Promise<Response>((resolve) => (answer = resolve)));
    const { editor } = await open();
    cursorAtEndOf(editor, "p1");
    typeText(editor, "a");
    await advance(2_000);
    expect(net.puts()).toHaveLength(1);
    typeText(editor, "b");
    await advance(5_000);
    expect(net.puts()).toHaveLength(1);
    answer(new Response(JSON.stringify({ success: true, data: { version: 31 } }), { status: 200 }));
    await advance();
    expect(net.puts()).toHaveLength(2);
    expect(bodyOf(1).baseVersion).toBe(31);
    expect(textOf(bodyOf(1), "p1")).toContain("Helloab");
  });

  it("sends a pending save on unmount, with keepalive and the 30 s give-up of every send (fix round 2, R3)", async () => {
    const { editor, unmount } = await open();
    cursorAtEndOf(editor, "p1");
    typeText(editor, "!");
    unmount();
    await advance();
    expect(net.puts()).toHaveLength(1);
    expect(net.puts()[0]!.keepalive).toBe(true);
    expect(net.puts()[0]!.signal).toBeInstanceOf(AbortSignal);
    expect(textOf(bodyOf(0), "p1")).toContain("Hello!");
  });

  it("after an unmount, still sends the change that waited behind a PUT in flight", async () => {
    let answer: (response: Response) => void = () => {};
    net.reply(() => new Promise<Response>((resolve) => (answer = resolve)));
    const { editor, unmount } = await open();
    cursorAtEndOf(editor, "p1");
    typeText(editor, "a");
    await advance(2_000);
    typeText(editor, "b");
    unmount();
    await advance();
    expect(net.puts()).toHaveLength(1);
    answer(new Response(JSON.stringify({ success: true, data: { version: 50 } }), { status: 200 }));
    await advance();
    expect(net.puts()).toHaveLength(2);
    expect(bodyOf(1).baseVersion).toBe(50);
    expect(net.puts()[1]!.keepalive).toBe(true);
  });

  it("sends a pending save when the tab is hidden", async () => {
    const { editor } = await open();
    cursorAtEndOf(editor, "p1");
    typeText(editor, "!");
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    await advance();
    visibility.mockRestore();
    expect(net.puts()).toHaveLength(1);
    expect(net.puts()[0]!.keepalive).toBe(true);
  });

  it("sends a body too large for keepalive as an ordinary request", async () => {
    const big = Array.from({ length: 40 }, (_, i) => row(`b${i}`, "paragraph", { text: "y".repeat(2_000) }, i));
    const { editor } = await open(big);
    cursorAtEndOf(editor, "b0");
    typeText(editor, "!");
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    document.dispatchEvent(new Event("visibilitychange"));
    await advance();
    visibility.mockRestore();
    expect(net.puts()).toHaveLength(1);
    expect(net.puts()[0]!.keepalive).toBe(false);
  });

  it("never saves a page only opened, even one of old stored shapes, and shows their text", async () => {
    const old = [
      row("s1", "paragraph", "plain string content", 0),
      row("s2", "heading", { text: "A **bold** title" }, 1, { props: { level: 2 } }),
      row("s3", "bulletListItem", { text: "an item" }, 2),
    ];
    const { editor, container } = await open(old);
    expect(container.textContent).toContain("plain string content");
    expect(container.textContent).toContain("A bold title");
    expect(container.textContent).toContain("an item");
    expect(editor.state.doc.child(1).type.name).toBe("heading");
    // Not even a save that would turn out to be empty: the status never leaves "Saved".
    await advance(1_000);
    expect(status()).toBe("Saved");
    await advance(15_000);
    expect(net.puts()).toHaveLength(0);
    expect(status()).toBe("Saved");
  });

  it("sends nothing when the document is back to what was loaded by the time the save is due", async () => {
    const { editor } = await open();
    cursorAtEndOf(editor, "p1");
    typeText(editor, "!");
    // The browser deletes a character itself; ProseMirror then sees this change.
    const { from } = editor.state.selection;
    editor.view.dispatch(editor.state.tr.delete(from - 1, from));
    expect(editor.state.doc.textContent).toBe("HelloWorld");
    await advance(2_000);
    expect(net.puts()).toHaveLength(0);
    expect(status()).toBe("Saved");
  });

  it("does not start a save, nor show Saving…, for a change that only gives ids", async () => {
    const { editor } = await open();
    // A node without an id gets one from the id plugin, in its own transaction.
    editor.view.dispatch(editor.state.tr.setNodeAttribute(0, "blockId", "p1-renamed").setMeta("addToHistory", false));
    await advance();
    expect(status()).toBe("Saved");
    await advance(15_000);
    expect(net.puts()).toHaveLength(0);
  });

  it("carries the X-Socket-Id header when a socket exists, and none otherwise", async () => {
    socket.id = "sock-42";
    const first = await open();
    cursorAtEndOf(first.editor, "p1");
    typeText(first.editor, "!");
    await advance(2_000);
    expect(net.puts()[0]!.headers["X-Socket-Id"]).toBe("sock-42");
    cleanup();

    socket.id = undefined;
    const second = await open();
    cursorAtEndOf(second.editor, "p1");
    typeText(second.editor, "!");
    await advance(2_000);
    expect(net.puts()[1]!.headers["X-Socket-Id"]).toBeUndefined();
  });

  it("asks before the tab closes while a save is pending, and not otherwise", async () => {
    const { editor } = await open();
    const idle = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(idle);
    expect(idle.defaultPrevented).toBe(false);

    cursorAtEndOf(editor, "p1");
    typeText(editor, "!");
    const pending = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(pending);
    expect(pending.defaultPrevented).toBe(true);

    await advance(2_000);
    const saved = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(saved);
    expect(saved.defaultPrevented).toBe(false);
  });
});

describe("PageDocEditor — refusals and failures", () => {
  it("on 409 PAGE_VERSION_CONFLICT shows the reload message and sends nothing more", async () => {
    net.reply(refusal(409, "PAGE_VERSION_CONFLICT"));
    const { editor } = await open();
    cursorAtEndOf(editor, "p1");
    typeText(editor, "!");
    await advance(2_000);
    expect(screen.getByText("This page changed elsewhere. Reload to continue.")).toBeInTheDocument();
    // "!" is not stored: Reload asks first, in the app's question dialog (T102).
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    await advance();
    expect(questionDialog()).not.toBeNull();
    expect(reloadPage).not.toHaveBeenCalled();
    answerWith("Reload");
    await advance();
    expect(reloadPage).toHaveBeenCalledTimes(1);
    typeText(editor, "more");
    await advance(60_000);
    expect(net.puts()).toHaveLength(1);
  });

  it("retries a 409 PAGE_LIVE_SESSION every 5 s for 40 s at Saving…, then asks for a reload and stops", async () => {
    for (let i = 0; i < 20; i++) net.reply(refusal(409, "PAGE_LIVE_SESSION"));
    const { editor } = await open();
    cursorAtEndOf(editor, "p1");
    typeText(editor, "!");
    await advance(2_000);
    expect(net.puts()).toHaveLength(1);
    await advance(5_000);
    expect(net.puts()).toHaveLength(2);
    expect(status()).toBe("Saving…");
    expect(screen.queryByText("This page is being edited live. Reload to join.")).toBeNull();
    await advance(35_000);
    expect(net.puts()).toHaveLength(9);
    expect(screen.getByText("This page is being edited live. Reload to join.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Reload" })).toBeInTheDocument();
    await advance(60_000);
    expect(net.puts()).toHaveLength(9);
  });

  it("on a network failure keeps the change, shows Offline, retries with backoff and on the online event", async () => {
    net.reply("network", "network", "network");
    const { editor } = await open();
    cursorAtEndOf(editor, "p1");
    typeText(editor, "!");
    await advance(2_000);
    expect(net.puts()).toHaveLength(1);
    expect(status()).toBe("Offline");
    await advance(1_000);
    expect(net.puts()).toHaveLength(2);
    expect(status()).toBe("Offline");
    await advance(1_500);
    expect(net.puts()).toHaveLength(2);
    await advance(500);
    expect(net.puts()).toHaveLength(3);
    // The third retry would wait 4 s; the browser says the network is back.
    window.dispatchEvent(new Event("online"));
    await advance();
    expect(net.puts()).toHaveLength(4);
    expect(status()).toBe("Saved");
    expect(textOf(bodyOf(3), "p1")).toContain("Hello!");
    expect(bodyOf(3).baseVersion).toBe(7);
  });

  it("treats a 5xx like a network failure", async () => {
    net.reply(refusal(503, "PAGE_WRITE_PENDING"));
    const { editor } = await open();
    cursorAtEndOf(editor, "p1");
    typeText(editor, "!");
    await advance(2_000);
    expect(status()).toBe("Offline");
    await advance(1_000);
    expect(net.puts()).toHaveLength(2);
    expect(status()).toBe("Saved");
  });

  it("on a 400 stops saving, says so in plain words and keeps the content in the editor", async () => {
    net.reply(refusal(400, "INVALID_BLOCK_CONTENT"));
    const { editor } = await open();
    cursorAtEndOf(editor, "p1");
    typeText(editor, "!");
    await advance(2_000);
    expect(screen.getByText(/could not be saved/)).toBeInTheDocument();
    expect(editor.state.doc.textContent).toContain("Hello!");
    expect(screen.getByRole("button", { name: "Reload" })).toBeInTheDocument();
    await advance(60_000);
    expect(net.puts()).toHaveLength(1);
  });

  it("on 409 BLOCK_ID_TAKEN gives the named blocks new ids and saves once more; a second is not retried", async () => {
    net.reply(refusal(409, "BLOCK_ID_TAKEN", { blockIds: ["p2"] }));
    const { editor } = await open();
    cursorAtEndOf(editor, "p1");
    typeText(editor, "!");
    await advance(2_000);
    expect(net.puts()).toHaveLength(2);
    const ids = bodyOf(1).blocks.map((b) => b.id);
    expect(ids[0]).toBe("p1");
    expect(ids[1]).not.toBe("p2");
    expect(ids[1]).toMatch(/^b_[0-9a-f]{24}$/);
    expect(editor.state.doc.child(1).attrs.blockId).toBe(ids[1]);

    net.reply(refusal(409, "BLOCK_ID_TAKEN", { blockIds: ["p1"] }), refusal(409, "BLOCK_ID_TAKEN", { blockIds: ["p1"] }));
    typeText(editor, "?");
    await advance(2_000);
    expect(net.puts()).toHaveLength(4);
    await advance(60_000);
    expect(net.puts()).toHaveLength(4);
    expect(screen.getByText(/could not be saved/)).toBeInTheDocument();
  });
});

describe("PageDocEditor — the document", () => {
  it("builds the document with the shared row rule and sends an opaque row back as { id, opaque: true }", async () => {
    const blocks = [row("p1", "paragraph", { text: "Hello" }, 0), row("odd", "", { text: "kept" }, 1), row("p2", "paragraph", { text: "World" }, 2)];
    const { editor, container } = await open(blocks);
    expect(container.querySelector('[data-kept-block="page-live:opaque"]')).not.toBeNull();
    cursorAtEndOf(editor, "p2");
    typeText(editor, "!");
    await advance(2_000);
    expect(bodyOf(0).blocks[1]).toEqual({ id: "odd", opaque: true });
    expect(bodyOf(0).blocks.map((b) => b.id)).toEqual(["p1", "odd", "p2"]);
  });

  it("joins a paragraph into the previous one with Backspace at its start", async () => {
    const { editor } = await open();
    cursorAtStartOf(editor, "p2");
    pressKey(editor, "Backspace");
    await advance(2_000);
    expect(bodyOf(0).blocks.map((b) => b.id)).toEqual(["p1"]);
    expect(textOf(bodyOf(0), "p1")).toContain("HelloWorld");
  });

  it("leaves one block when a selection across three blocks is deleted", async () => {
    const three = [row("a", "paragraph", { text: "one" }, 0), row("b", "paragraph", { text: "two" }, 1), row("c", "paragraph", { text: "three" }, 2)];
    const { editor } = await open(three);
    const start = 2; // inside "one"
    const end = editor.state.doc.content.size - 2; // inside "three"
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, start, end)));
    pressKey(editor, "Backspace");
    await advance(2_000);
    expect(editor.state.doc.childCount).toBe(1);
    expect(bodyOf(0).blocks).toHaveLength(1);
    expect(bodyOf(0).blocks[0]!.id).toBe("a");
  });

  it("keeps the direction of a right-to-left block when it is edited and split", async () => {
    const rtl = [row("r1", "paragraph", { text: "مرحبا بالعالم" }, 0, { direction: "rtl" })];
    const { editor } = await open(rtl);
    editor.commands.setTextSelection(6);
    pressKey(editor, "Enter");
    await advance(2_000);
    const blocks = bodyOf(0).blocks;
    expect(blocks).toHaveLength(2);
    for (const block of blocks) expect("direction" in block ? block.direction : undefined).toBe("rtl");
  });

  it("undoes an edit with Mod-z, and the id repair on load is not an undo step", async () => {
    const blocks = [row("p1", "paragraph", { text: "Hello" }, 0)];
    const { editor } = await open(blocks);
    cursorAtEndOf(editor, "p1");
    typeText(editor, "!");
    expect(editor.state.doc.textContent).toBe("Hello!");
    pressKey(editor, "z", { ctrlKey: true });
    expect(editor.state.doc.textContent).toBe("Hello");
    pressKey(editor, "z", { ctrlKey: true });
    expect(editor.state.doc.textContent).toBe("Hello");
    expect(editor.state.doc.child(0).attrs.blockId).toBe("p1");
  });

  it("with canEdit false is not editable, reads Read-only, offers no slash menu or handle and never saves", async () => {
    const { editor, container } = await open(twoParagraphs(), { canEdit: false });
    expect(editor.isEditable).toBe(false);
    expect(status()).toBe("Read-only");
    cursorAtEndOf(editor, "p1");
    typeText(editor, "/");
    await advance();
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(container.querySelector("[data-drag-handle]")).toBeNull();
    expect(screen.queryByRole("button", { name: /add a block/i })).toBeNull();
    await advance(15_000);
    expect(net.puts()).toHaveLength(0);
  });

  it("inserts a table from the slash menu", async () => {
    const blocks = [row("p1", "paragraph", { text: "Hello" }, 0), row("e1", "paragraph", "", 1)];
    const { editor } = await open(blocks);
    cursorAtStartOf(editor, "e1");
    typeText(editor, "/");
    await advance();
    const listbox = screen.getByRole("listbox");
    expect(listbox).toBeInTheDocument();
    fireEvent.click(screen.getByRole("option", { name: "Table" }));
    await advance();
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(editor.state.doc.child(1).type.name).toBe("table");
    // A top-level insert is a block of its own, with an id.
    expect(editor.state.doc.child(1).attrs.blockId).toMatch(/.+/);
    await advance(2_000);
    const table = bodyOf(0).blocks[1];
    expect(table !== undefined && "type" in table ? table.type : "").toBe("table");
  });

  /** Adds `node` (a top-level node with an id) after p1 and puts the cursor in its first empty text block inside `parent`. */
  async function nestedPlace(node: Record<string, unknown>, parent: string) {
    const { editor } = await open([row("p1", "paragraph", { text: "Hello" }, 0)]);
    editor.commands.insertContentAt(editor.state.doc.content.size, node);
    let at = -1;
    editor.state.doc.descendants((child, pos, holder) => {
      if (at >= 0) return false;
      if (child.isTextblock && child.content.size === 0 && holder?.type.name === parent) at = pos;
      return true;
    });
    if (at < 0) {
      editor.state.doc.descendants((child, pos) => {
        if (at < 0 && child.type.name === parent && child.isTextblock && child.content.size === 0) at = pos;
      });
    }
    expect(at).toBeGreaterThan(0);
    editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, at + 1)));
    return editor;
  }

  const optionNames = () => screen.queryAllByRole("option").map((option) => option.getAttribute("data-type") ?? option.textContent ?? "");
  const hasOption = (name: string) => screen.queryByRole("option", { name }) !== null;

  it("opens in an empty paragraph inside a callout, offers no islands or columns there, and inserts a nested block without an id", async () => {
    const editor = await nestedPlace({ type: "callout", attrs: { blockId: "c1" }, content: [{ type: "paragraph" }] }, "callout");
    typeText(editor, "/");
    await advance();
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    expect(hasOption("Heading")).toBe(true);
    expect(hasOption("Quote")).toBe(true);
    for (const name of ["Whiteboard", "Embed Data", "Form", "Columns"]) expect(hasOption(name)).toBe(false);
    fireEvent.click(screen.getByRole("option", { name: "Heading" }));
    await advance();
    expect(editor.state.doc.childCount).toBe(2);
    const callout = editor.state.doc.child(1);
    expect(callout.type.name).toBe("callout");
    expect(callout.child(0).type.name).toBe("heading");
    expect(callout.child(0).attrs.blockId).toBeNull();
    await advance(2_000);
    expect(bodyOf(0).blocks.map((block) => block.id)).toEqual(["p1", "c1"]);
  });

  it("opens in an empty list item and a quote", async () => {
    for (const [node, parent] of [
      [{ type: "bulletList", attrs: { blockId: "l1" }, content: [{ type: "listItem", content: [{ type: "paragraph" }] }] }, "listItem"],
      [{ type: "blockquote", attrs: { blockId: "q1" }, content: [{ type: "paragraph" }] }, "blockquote"],
    ] as const) {
      const editor = await nestedPlace(node, parent);
      typeText(editor, "/");
      await advance();
      expect(screen.getByRole("listbox")).toBeInTheDocument();
      expect(hasOption("Whiteboard")).toBe(false);
      cleanup();
      nextTestUser();
    }
  });

  it("in a table cell offers only text, lists and headings", async () => {
    const editor = await nestedPlace(
      { type: "table", attrs: { blockId: "t9" }, content: [{ type: "tableRow", content: [{ type: "tableCell", content: [{ type: "paragraph" }] }] }] },
      "tableCell",
    );
    typeText(editor, "/");
    await advance();
    expect(screen.getByRole("listbox")).toBeInTheDocument();
    for (const name of ["Text", "Heading", "Bullet List", "Numbered List", "Checklist"]) expect(hasOption(name)).toBe(true);
    for (const name of ["Quote", "Callout", "Table", "Toggle", "Code", "Divider", "Whiteboard", "Columns"]) expect(hasOption(name)).toBe(false);
    expect(optionNames().length).toBe(5);
  });

  it("does not open in a toggle's summary or in code, where / is text", async () => {
    for (const [node, parent] of [
      [{ type: "toggle", attrs: { blockId: "g1" }, content: [{ type: "toggleSummary" }, { type: "toggleBody", content: [{ type: "paragraph", content: [{ type: "text", text: "x" }] }] }] }, "toggleSummary"],
      [{ type: "codeBlock", attrs: { blockId: "k1" } }, "codeBlock"],
    ] as const) {
      const editor = await nestedPlace(node, parent);
      typeText(editor, "/");
      await advance();
      expect(screen.queryByRole("listbox")).toBeNull();
      expect(editor.state.doc.child(1).textContent.startsWith("/")).toBe(true);
      cleanup();
      nextTestUser();
    }
  });

  it("opens in the empty body of a toggle", async () => {
    const editor = await nestedPlace(
      { type: "toggle", attrs: { blockId: "g1" }, content: [{ type: "toggleSummary", content: [{ type: "text", text: "More" }] }, { type: "toggleBody", content: [{ type: "paragraph" }] }] },
      "toggleBody",
    );
    typeText(editor, "/");
    await advance();
    expect(screen.getByRole("listbox")).toBeInTheDocument();
  });

  it("inserts an uploaded image as a top-level image node and another file as a link", async () => {
    upload
      .mockResolvedValueOnce({ data: { attachmentId: "a1", url: "https://files.example/cat.png", filename: "cat.png", sizeBytes: 3, mimeType: "image/png" } })
      .mockResolvedValueOnce({ data: { attachmentId: "a2", url: "https://files.example/report.pdf", filename: "report.pdf", sizeBytes: 3, mimeType: "application/pdf" } });
    const { editor } = await open([row("p1", "paragraph", { text: "Hello" }, 0)]);
    cursorAtEndOf(editor, "p1");
    paste(editor, { files: [new File(["x"], "cat.png", { type: "image/png" })] });
    await advance();
    expect(upload).toHaveBeenCalledWith("ws-1", expect.any(File));
    const kinds: string[] = [];
    editor.state.doc.forEach((node) => kinds.push(node.type.name));
    expect(kinds).toEqual(["paragraph", "image"]);
    expect(editor.state.doc.child(1).attrs.url).toBe("https://files.example/cat.png");

    cursorAtEndOf(editor, "p1");
    paste(editor, { files: [new File(["x"], "report.pdf", { type: "application/pdf" })] });
    await advance();
    const first = editor.state.doc.child(0);
    let href: unknown = null;
    first.descendants((node) => {
      const link = node.marks.find((mark) => mark.type.name === "link");
      if (link !== undefined) href = link.attrs.href;
    });
    expect(href).toBe("https://files.example/report.pdf");
    expect(first.textContent).toContain("report.pdf");
    let media = 0;
    editor.state.doc.descendants((node) => {
      if (node.type.name === "media") media += 1;
    });
    expect(media).toBe(0);
  });

  it("moves the keyboard into a selected island with Enter, and Escape leads out again", async () => {
    const blocks = [row("p1", "paragraph", { text: "Hello" }, 0), row("g1", "gate", { title: "Gate", items: [] }, 1)];
    const { editor, container } = await open(blocks);
    await until(() => container.querySelector("[data-island-loading]") === null, { clock: true });
    const islandPos = editor.state.doc.child(0).nodeSize;
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, islandPos)));
    editor.view.focus();
    pressKey(editor, "Enter");
    const content = container.querySelector<HTMLElement>("[data-island-content]")!;
    expect(content.contains(document.activeElement)).toBe(true);
    expect(editor.state.doc.childCount).toBe(2);

    fireEvent.keyDown(document.activeElement ?? content, { key: "Escape" });
    expect(editor.state.selection instanceof NodeSelection).toBe(true);
    expect((editor.state.selection as NodeSelection).node.type.name).toBe("island");
    expect(content.contains(document.activeElement)).toBe(false);
  });
});

describe("PageDocEditor — islands follow their saved settings (T095)", () => {
  const embedGets = () => net.calls.filter((call) => call.method === "GET" && /\/pages\/page-1\/embeds\/em\/data$/.test(call.url));

  function setIslandProps(editor: ReturnType<typeof editorIn>, id: string, props: Record<string, unknown>): void {
    let pos = -1;
    editor.state.doc.forEach((node, offset) => {
      if (node.attrs.blockId === id) pos = offset;
    });
    editor.view.dispatch(editor.state.tr.setNodeAttribute(pos, "props", props));
  }

  it("requests an embed's data once, after the PUT that carries its settings, and again after a second change", async () => {
    const blocks = [
      row("p1", "paragraph", { text: "Hello" }, 0),
      row("em", "embed", {}, 1, { props: { sourceType: "", sourceId: "", viewConfig: { layout: "table" } } }),
    ];
    const { editor, container } = await open(blocks);
    await until(() => container.querySelector("[data-island-loading]") === null, { clock: true });
    expect(embedGets()).toHaveLength(0);

    // What the embed's settings panel does when it is saved.
    setIslandProps(editor, "em", { sourceType: "base_table", sourceId: "t1", viewConfig: { layout: "table" } });
    await advance(1_000);
    expect(embedGets()).toHaveLength(0);
    // Its loading state shows meanwhile.
    await until(() => container.querySelector("[data-embed-loading]") !== null);

    await advance(1_000);
    expect(net.puts()).toHaveLength(1);
    await until(() => embedGets().length === 1, { clock: true });
    await advance();
    expect(embedGets()).toHaveLength(1);
    expect(net.calls.findIndex((call) => call.method === "GET" && call.url.includes("/embeds/"))).toBeGreaterThan(net.calls.findIndex((call) => call.method === "PUT"));
    expect(container.textContent).not.toContain("Failed to load");

    setIslandProps(editor, "em", { sourceType: "base_table", sourceId: "t2", viewConfig: { layout: "table" } });
    await advance(1_000);
    expect(embedGets()).toHaveLength(1);
    expect(container.querySelector("[data-embed-loading]")).not.toBeNull();
    await advance(1_000);
    expect(net.puts()).toHaveLength(2);
    await until(() => embedGets().length === 2, { clock: true });
    await advance();
    expect(embedGets()).toHaveLength(2);
    expect(container.textContent).not.toContain("Failed to load");
  });

  it("disables a button, labelled Saving…, until the PUT that carries its new settings has answered", async () => {
    const blocks = [row("p1", "paragraph", { text: "Hello" }, 0), row("bt", "button", {}, 1, { props: { label: "Run", actions: [] } })];
    const { editor } = await open(blocks);
    await until(() => screen.queryByRole("button", { name: "Run" }) !== null, { clock: true });
    expect(screen.getByRole("button", { name: "Run" })).toBeEnabled();

    setIslandProps(editor, "bt", { label: "Run", actions: [{ type: "navigate", config: {} }] });
    await advance();
    expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Run" })).toBeNull();

    await advance(2_000);
    expect(net.puts()).toHaveLength(1);
    await until(() => screen.queryByRole("button", { name: "Run" }) !== null, { clock: true });
    expect(screen.getByRole("button", { name: "Run" })).toBeEnabled();
  });
});

describe("PageDocEditor — the inline form follows its saved settings (T095)", () => {
  const form = {
    title: "Feedback",
    description: "",
    fields: [{ key: "name", label: "Name", type: "text", required: false }],
    targetType: "base_table",
    targetId: "t1",
    fieldMappings: [],
    notifyOwner: false,
    submitLabel: "Send",
    successMessage: "Thanks",
  };
  const blocks = () => [row("p1", "paragraph", { text: "Hello" }, 0), row("fm", "form", {}, 1, { props: form })];

  it("a read-only page shows the form's Submit, enabled", async () => {
    await open(blocks(), { canEdit: false });
    await until(() => screen.queryByRole("button", { name: "Send" }) !== null, { clock: true });
    expect(screen.getByRole("button", { name: "Send" })).toBeEnabled();
  });

  it("when saving stops before the form's new settings are stored, its Submit is disabled and labelled Saving…", async () => {
    net.reply(refusal(400, "INVALID_BLOCK_CONTENT"));
    const { editor } = await open(blocks());
    await until(() => screen.queryByDisplayValue("Feedback") !== null, { clock: true });
    let pos = -1;
    editor.state.doc.forEach((node, offset) => {
      if (node.attrs.blockId === "fm") pos = offset;
    });
    editor.view.dispatch(editor.state.tr.setNodeAttribute(pos, "props", { ...form, submitLabel: "Send now" }));
    await advance(2_000);
    expect(net.puts()).toHaveLength(1);
    // Saving stopped: the editor is read-only and the form shows its Submit, which the server would run with the old settings.
    await until(() => screen.queryByRole("button", { name: "Saving…" }) !== null, { clock: true });
    expect(screen.getByRole("button", { name: "Saving…" })).toBeDisabled();
    expect(screen.queryByRole("button", { name: "Send now" })).toBeNull();
  });
});

describe("PageDocEditor — table cells (ported from PageEditor.block-edits and TableBlock)", () => {
  const table = () => [row("t1", "table", { rows: [["Name", "Role"], ["Ann", "Lead"]] }, 0), row("p1", "paragraph", { text: "after" }, 1)];

  /** The position just inside the cell holding `text` (at the end of its text). */
  function endOfCell(editor: ReturnType<typeof editorIn>, text: string): number {
    let found = -1;
    editor.state.doc.descendants((node, pos) => {
      if (found < 0 && (node.type.name === "tableCell" || node.type.name === "tableHeader") && node.textContent === text) found = pos + node.nodeSize - 2;
    });
    if (found < 0) throw new Error(`no cell ${text}`);
    return found;
  }

  it("shows a header edit at once and saves it", async () => {
    const { editor, container } = await open(table());
    editor.commands.setTextSelection(endOfCell(editor, "Role"));
    typeText(editor, "s");
    expect(container.querySelector("th:nth-child(2)")?.textContent).toBe("Roles");
    await advance(2_000);
    expect(textOf(bodyOf(0), "t1")).toContain("Roles");
    expect(bodyOf(0).blocks.map((b) => b.id)).toEqual(["t1", "p1"]);
  });

  it("adds a row with Tab in the last cell, and the new row can be typed into and is saved", async () => {
    const { editor, container } = await open(table());
    editor.commands.setTextSelection(endOfCell(editor, "Lead"));
    pressKey(editor, "Tab");
    expect(container.querySelectorAll("tr")).toHaveLength(3);
    typeText(editor, "Bo");
    expect(container.querySelectorAll("tr")[2]?.textContent).toBe("Bo");
    await advance(2_000);
    expect(textOf(bodyOf(0), "t1")).toContain("Bo");
  });

  it("read-only, a cell cannot be typed into", async () => {
    const { editor, container } = await open(table(), { canEdit: false });
    editor.commands.setTextSelection(endOfCell(editor, "Role"));
    typeText(editor, "s");
    pressKey(editor, "Tab");
    expect(container.querySelector("th:nth-child(2)")?.textContent).toBe("Role");
    expect(container.querySelectorAll("tr")).toHaveLength(2);
  });
});
