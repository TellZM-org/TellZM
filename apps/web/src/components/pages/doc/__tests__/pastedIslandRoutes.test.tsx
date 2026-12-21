/**
 * Clipboard HTML can carry an island with any settings. A button or an embed
 * pasted into the real editor with a hostile `props.pageId` still calls this
 * page's route for its own (new) block id. The real API client runs; only
 * `fetch` is replaced.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, screen, waitFor } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { API_URL } from "../../../../lib/api-client";
import { destroyMounted, doc, mountDoc, paragraph } from "./harness";

const HOSTILE = "../invites/T/accept?x=";
const fetchMock = vi.fn();

beforeAll(() => {
  if (typeof globalThis.ClipboardEvent === "undefined") {
    class TestClipboardEvent extends Event {
      readonly clipboardData = null;
    }
    Object.defineProperty(globalThis, "ClipboardEvent", { value: TestClipboardEvent, configurable: true });
  }
});

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => new Response(JSON.stringify({ success: true, data: {} }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  cleanup();
  destroyMounted();
  vi.unstubAllGlobals();
});

function attr(value: unknown): string {
  return JSON.stringify(value).replace(/&/g, "&amp;").replace(/'/g, "&#39;");
}

function pasteIsland(editor: Editor, blockType: string, props: Record<string, unknown>): string {
  const html = `<div data-island="" data-block-id="b_other_page_row" data-block-type="${blockType}" data-props='${attr(props)}'></div>`;
  act(() => {
    editor.commands.setTextSelection(editor.state.doc.content.size - 1);
    editor.view.pasteHTML(html);
  });
  let id: string | null = null;
  editor.state.doc.forEach((node) => {
    if (node.type.name === "island" && node.attrs.blockType === blockType) id = typeof node.attrs.blockId === "string" ? node.attrs.blockId : null;
  });
  if (id === null) throw new Error("the island was not pasted");
  return id;
}

function urls(): string[] {
  return fetchMock.mock.calls.map((call) => String(call[0]));
}

describe("a pasted island with hostile settings", () => {
  it("a button click goes to this page's execute route", async () => {
    const { editor } = mountDoc(doc(paragraph("a", "one")));
    const id = pasteIsland(editor, "button", { label: "Go", pageId: HOSTILE, actions: [] });
    expect(id).not.toBe("b_other_page_row");
    fireEvent.click(await screen.findByRole("button", { name: "Go" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(urls()).toEqual([`${API_URL}/pages/page-1/blocks/${id}/execute`]);
  });

  it("an embed reads this page's embed route on render", async () => {
    const { editor } = mountDoc(doc(paragraph("a", "one")));
    const id = pasteIsland(editor, "embed", { sourceType: "base_table", sourceId: "t1", pageId: HOSTILE });
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(new Set(urls())).toEqual(new Set([`${API_URL}/pages/page-1/embeds/${id}/data`]));
  });
});
