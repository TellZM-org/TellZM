/**
 * T084, fourth round: the browser's spelling check is off on a page that holds a very large block.
 *
 * Found profiling the UAT finding "on a page holding a block of about 1 MB every paste stalls the tab": in Chromium
 * the stall is the spelling checker (four 150 KB pastes into one paragraph held the tab 0.1, 0.5, 1.6 and 4.0 s, then
 * 18 s once idle; a paste into another paragraph of such a page about 80 s, also with the check off for the large
 * paragraph alone). With the check off for the whole editor: 0.1 to 0.3 s and nothing after.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup } from "@testing-library/react";
import { LARGE_BLOCK_CHARS, largeBlockSpellcheck } from "../largeBlockSpellcheck";
import type { DocNode } from "@axon/page-doc";
import { destroyMounted, doc, mountDoc, paragraph } from "./harness";

vi.mock("../../../../lib/api-client", () => ({
  api: {
    get: vi.fn(() => new Promise(() => {})),
    post: vi.fn(() => new Promise(() => {})),
    patch: vi.fn(() => new Promise(() => {})),
    put: vi.fn(() => new Promise(() => {})),
    delete: vi.fn(() => new Promise(() => {})),
  },
  ApiError: class ApiError extends Error {},
}));

afterEach(() => {
  cleanup();
  destroyMounted();
});

const spellcheckOf = (container: HTMLElement): string | null => container.querySelector(".ProseMirror")?.getAttribute("spellcheck") ?? null;

describe("spelling check on a page with a very large block", () => {
  it("is left as it is on a page of ordinary blocks", () => {
    const { container } = mountDoc(doc(paragraph("b1", "an ordinary paragraph"), paragraph("b2", "x".repeat(LARGE_BLOCK_CHARS))), { extensions: [largeBlockSpellcheck] });
    expect(spellcheckOf(container)).toBeNull();
  });

  it("is switched off for the whole editor while one block is over the limit", () => {
    const { container } = mountDoc(doc(paragraph("small", "an ordinary paragraph"), paragraph("large", "word ".repeat(LARGE_BLOCK_CHARS / 5 + 1))), { extensions: [largeBlockSpellcheck] });
    expect(spellcheckOf(container)).toBe("false");
  });

  it("follows the block as it grows over the limit and shrinks under it", () => {
    const { editor, container } = mountDoc(doc(paragraph("b1", "x".repeat(LARGE_BLOCK_CHARS - 10))), { extensions: [largeBlockSpellcheck] });
    expect(spellcheckOf(container)).toBeNull();
    act(() => {
      editor.commands.insertContentAt(editor.state.doc.content.size - 1, "y".repeat(20));
    });
    expect(spellcheckOf(container)).toBe("false");
    act(() => {
      editor.commands.deleteRange({ from: 1, to: 100 });
    });
    expect(spellcheckOf(container)).toBeNull();
  });

  it("review round 1, M1: a long list or table of ordinary items leaves the spelling on; one very large item switches it off", () => {
    const item = (text: string): DocNode => ({ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
    const list = (id: string, items: DocNode[]): DocNode => ({ type: "bulletList", attrs: { blockId: id }, content: items });
    const cell = (text: string): DocNode => ({ type: "tableCell", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });
    const table = (id: string, rows: DocNode[][]): DocNode => ({ type: "table", attrs: { blockId: id }, content: rows.map((cells) => ({ type: "tableRow", content: cells })) });
    const line = "an ordinary line of some sixty characters, written by a person. ";
    // Each over the limit as a whole, none of their texts near it.
    const longList = list("l1", Array.from({ length: 1_000 }, () => item(line)));
    const longTable = table("t1", Array.from({ length: 300 }, () => [cell(line), cell(line), cell(line)]));
    const ordinary = mountDoc(doc(paragraph("b1", "before"), longList, longTable), { extensions: [largeBlockSpellcheck] });
    expect(ordinary.editor.state.doc.child(1).content.size).toBeGreaterThan(LARGE_BLOCK_CHARS);
    expect(ordinary.editor.state.doc.child(2).content.size).toBeGreaterThan(LARGE_BLOCK_CHARS);
    expect(spellcheckOf(ordinary.container)).toBeNull();
    cleanup();
    destroyMounted();
    const oneLarge = mountDoc(doc(list("l2", [item("short"), item("x".repeat(LARGE_BLOCK_CHARS + 1))])), { extensions: [largeBlockSpellcheck] });
    expect(spellcheckOf(oneLarge.container)).toBe("false");
  });
});
