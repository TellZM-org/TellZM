/**
 * T102 — a form deleted from the keyboard (Delete, Backspace, cut, or a
 * selection over it) is not asked about: undo brings it back with its
 * submissions. A short notice with Undo says so instead. The block menu's
 * Delete, which asks first for a form with submissions, adds no notice.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { notifyManager } from "@tanstack/react-query";
import type { Editor } from "@tiptap/core";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import type { PageBlockDTO, SaveDocumentInput } from "@axon/shared-types";
import { nextTestUser, pressKey, questionDialog, renderEditor, row, stubFetch, typeText, waitForEditor } from "./editorHarness";
import { stubLayout } from "./harness";
import { FORM_DELETED_NOTICE } from "../PageDocEditor";

vi.mock("../../../../lib/socket", () => ({ getSocket: () => null }));
vi.mock("../../../../lib/navigate", () => ({ reloadPage: vi.fn(), assignLocation: vi.fn() }));
vi.mock("../../../../lib/upload", () => ({ uploadWorkspaceFile: vi.fn() }));

beforeAll(() => {
  stubLayout();
  if (typeof globalThis.ClipboardEvent === "undefined") {
    class TestClipboardEvent extends Event {
      readonly clipboardData = null;
    }
    Object.defineProperty(globalThis, "ClipboardEvent", { value: TestClipboardEvent, configurable: true });
  }
});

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

const form = (position: number) => row("f1", "form", {}, position, { props: { title: "Survey", fields: [], submitLabel: "Send" } });
const para = (id: string, text: string, position: number) => row(id, "paragraph", { text }, position);

async function open(blocks: PageBlockDTO[] = [para("p0", "before", 0), form(1), para("p1", "after", 2)]) {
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

function positionOf(editor: Editor, id: string): number {
  let at = -1;
  editor.state.doc.forEach((node, pos) => {
    if (node.attrs.blockId === id) at = pos;
  });
  if (at < 0) throw new Error(`no block ${id}`);
  return at;
}

function selectForm(editor: Editor): void {
  act(() => {
    editor.view.focus();
    editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, positionOf(editor, "f1"))));
  });
}

function submissionReads(): number {
  return net.calls.filter((call) => call.method === "GET" && call.url.includes("/submissions")).length;
}

function notice(): HTMLElement | null {
  return screen.queryByText(FORM_DELETED_NOTICE);
}

function lastSaved(): SaveDocumentInput {
  const puts = net.puts();
  const last = puts[puts.length - 1];
  if (last === undefined) throw new Error("no PUT");
  return last.body as SaveDocumentInput;
}

describe("T102 — a form deleted from the keyboard", () => {
  it("Delete: no question, a notice with Undo; Undo brings the form back with its id, and that is saved", async () => {
    const { editor } = await open();
    selectForm(editor);
    act(() => {
      pressKey(editor, "Delete");
    });
    expect(ids(editor)).toEqual(["p0", "p1"]);
    expect(questionDialog()).toBeNull();
    expect(submissionReads()).toBe(0);
    expect(notice()).not.toBeNull();
    expect(notice()?.closest("[role]")?.getAttribute("role")).toBe("status");
    // The deletion is stored; the notice stays.
    await advance(2_500);
    expect(lastSaved().blocks.map((block) => block.id)).toEqual(["p0", "p1"]);
    expect(notice()).not.toBeNull();
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Undo deleting the form" }));
    });
    expect(ids(editor)).toEqual(["p0", "f1", "p1"]);
    expect(notice()).toBeNull();
    await advance(2_500);
    expect(lastSaved().blocks.map((block) => block.id)).toEqual(["p0", "f1", "p1"]);
  });

  it("Backspace over the selected form: the same notice", async () => {
    const { editor } = await open();
    selectForm(editor);
    act(() => {
      pressKey(editor, "Backspace");
    });
    expect(ids(editor)).toEqual(["p0", "p1"]);
    expect(questionDialog()).toBeNull();
    expect(notice()).not.toBeNull();
  });

  it("cut: the same notice", async () => {
    const { editor } = await open();
    selectForm(editor);
    act(() => {
      const event = new Event("cut", { bubbles: true, cancelable: true });
      const data = new Map<string, string>();
      Object.defineProperty(event, "clipboardData", {
        value: { setData: (type: string, value: string) => data.set(type, value), getData: (type: string) => data.get(type) ?? "", clearData: () => data.clear() },
      });
      editor.view.dom.dispatchEvent(event);
    });
    await advance();
    expect(ids(editor)).toEqual(["p0", "p1"]);
    expect(questionDialog()).toBeNull();
    expect(notice()).not.toBeNull();
  });

  it("typing over a selection that holds it: the same notice, and Undo brings back the form and the text", async () => {
    const { editor } = await open();
    act(() => {
      editor.view.focus();
      const from = positionOf(editor, "p0") + 3;
      const to = positionOf(editor, "p1") + 3;
      editor.view.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from, to)));
    });
    act(() => typeText(editor, "X"));
    expect(ids(editor)).not.toContain("f1");
    expect(questionDialog()).toBeNull();
    expect(notice()).not.toBeNull();
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Undo deleting the form" }));
    });
    expect(ids(editor)).toEqual(["p0", "f1", "p1"]);
    expect(editor.state.doc.textContent).toContain("before");
    expect(editor.state.doc.textContent).toContain("after");
  });

  it("goes with the next change of this person (Undo would undo that instead), and with Dismiss", async () => {
    const { editor } = await open();
    selectForm(editor);
    act(() => {
      pressKey(editor, "Delete");
    });
    expect(notice()).not.toBeNull();
    act(() => typeText(editor, "z"));
    expect(notice()).toBeNull();

    act(() => {
      editor.commands.undo();
      editor.commands.undo();
    });
    expect(ids(editor)).toContain("f1");
    selectForm(editor);
    act(() => {
      pressKey(editor, "Delete");
    });
    expect(notice()).not.toBeNull();
    act(() => {
      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    });
    expect(notice()).toBeNull();
    expect(ids(editor)).not.toContain("f1");
  });

  it("an undo from the keyboard that brings the form back removes the notice", async () => {
    const { editor } = await open();
    selectForm(editor);
    act(() => {
      pressKey(editor, "Delete");
    });
    expect(notice()).not.toBeNull();
    act(() => {
      pressKey(editor, "z", { ctrlKey: true });
    });
    expect(ids(editor)).toEqual(["p0", "f1", "p1"]);
    expect(notice()).toBeNull();
  });

  it("another kind of block deleted from the keyboard says nothing", async () => {
    const { editor } = await open([para("p0", "before", 0), row("b1", "button", {}, 1, { props: { label: "Go", actions: [] } }), para("p1", "after", 2)]);
    act(() => {
      editor.view.focus();
      editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, positionOf(editor, "b1"))));
    });
    act(() => {
      pressKey(editor, "Delete");
    });
    expect(ids(editor)).toEqual(["p0", "p1"]);
    expect(notice()).toBeNull();
  });
});
