/**
 * Phase 7 fix round 2, N1: no local transaction may make an existing element
 * of the shared document hold another block's content. Real Yjs clients with
 * the real binding.
 */
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import { Slice } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { deleteColumn } from "@tiptap/pm/tables";
import * as Y from "yjs";
import { Y_FRAGMENT } from "@axon/page-doc";
import type { DocNode } from "@axon/page-doc";
import { moveBlock } from "../blockCommands";
import { typeText } from "./editorHarness";
import { blockTexts, cursorAtEndOfTextblock, openRoom, p, pageDoc, serverTextblocks, serverTexts, textblocks } from "./twoClients";
import type { Person, Room } from "./twoClients";

let room: Room | null = null;

// jsdom has no ClipboardEvent; `view.pasteHTML` makes one.
if (typeof globalThis.ClipboardEvent === "undefined") {
  class TestClipboardEvent extends Event {
    readonly clipboardData: DataTransfer | null = null;
  }
  Object.defineProperty(globalThis, "ClipboardEvent", { value: TestClipboardEvent, configurable: true });
}

afterEach(() => {
  room?.unmount();
  room = null;
  cleanup();
});

function settle(r: Room): void {
  for (let i = 0; i < 4; i++) for (const person of r.people) r.deliver(person);
}

/** Every element of the shared document with its blockId. */
function idsOf(doc: Y.Doc): Map<Y.XmlElement, unknown> {
  const out = new Map<Y.XmlElement, unknown>();
  for (const node of doc.getXmlFragment(Y_FRAGMENT).createTreeWalker((n) => n instanceof Y.XmlElement)) {
    if (node instanceof Y.XmlElement) out.set(node, node.getAttribute("blockId"));
  }
  return out;
}

/** The elements that are still there and now carry another blockId. */
function renamed(before: Map<Y.XmlElement, unknown>): string[] {
  const out: string[] = [];
  for (const [element, id] of before) {
    if (element._item !== null && element._item.deleted) continue;
    const now = element.getAttribute("blockId");
    if (now !== id) out.push(`${String(id)} -> ${String(now)}`);
  }
  return out;
}

/** The position of character `offset` in the textblock whose text is `text`. */
function at(editor: Editor, text: string, offset: number): number {
  let found = -1;
  editor.state.doc.descendants((node, pos) => {
    if (found >= 0) return false;
    if (node.isTextblock && node.textContent === text) found = pos + 1 + offset;
    return true;
  });
  if (found < 0) throw new Error(`no textblock "${text}"`);
  return found;
}

/** A drag of the text between `from` and `to`, dropped at `drop`: the transaction ProseMirror's drop makes. */
function dragText(editor: Editor, from: number, to: number, drop: (editor: Editor) => number): void {
  const { state } = editor;
  const slice: Slice = state.doc.slice(from, to);
  const target = drop(editor);
  const tr = state.tr.setSelection(TextSelection.create(state.doc, from, to)).deleteSelection();
  const place = tr.mapping.map(target);
  tr.replaceRange(place, place, slice);
  editor.view.dispatch(tr.setMeta("uiEvent", "drop"));
}

const end = (editor: Editor) => editor.state.doc.content.size;
const item = (text: string): DocNode => ({ type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

type Action = { name: string; run: (editor: Editor) => void };

const ACTIONS: Action[] = [
  { name: "text dragged across two blocks, dropped after the last", run: (e) => dragText(e, at(e, "one", 1), at(e, "two", 2), end) },
  { name: "text dragged across two blocks, dropped before the first", run: (e) => dragText(e, at(e, "two", 1), at(e, "three", 2), () => 0) },
  { name: "text dragged inside one block into the middle of another", run: (e) => dragText(e, at(e, "four", 1), at(e, "four", 3), (ed) => at(ed, "one", 1)) },
  {
    name: "two paragraphs pasted over a selection across three blocks",
    run: (e) => {
      e.commands.setTextSelection({ from: at(e, "one", 1), to: at(e, "three", 2) });
      e.view.pasteHTML("<p>X</p><p>Y</p>");
    },
  },
  {
    name: "two paragraphs pasted in the middle of a block",
    run: (e) => {
      e.commands.setTextSelection(at(e, "two", 1));
      e.view.pasteHTML("<p>X</p><p>Y</p>");
    },
  },
  {
    name: "a selection across three blocks deleted",
    run: (e) => {
      e.commands.setTextSelection({ from: at(e, "one", 1), to: at(e, "three", 2) });
      e.commands.deleteSelection();
    },
  },
  {
    name: "Enter in the middle of a block",
    run: (e) => {
      e.commands.setTextSelection(at(e, "two", 1));
      e.commands.splitBlock();
    },
  },
  {
    name: "Backspace at the start of a block",
    run: (e) => {
      e.commands.setTextSelection(at(e, "three", 0));
      e.commands.joinBackward();
    },
  },
  { name: "a block moved down by its menu", run: (e) => void moveBlock(e, 0, 1) },
  {
    name: "a block moved by a plain delete and insert",
    run: (e) => {
      const node = e.state.doc.child(2);
      let pos = 0;
      for (let i = 0; i < 2; i++) pos += e.state.doc.child(i).nodeSize;
      e.view.dispatch(e.state.tr.delete(pos, pos + node.nodeSize).insert(0, node));
    },
  },
  {
    name: "two blocks turned into a list",
    run: (e) => {
      e.commands.setTextSelection({ from: at(e, "two", 1), to: at(e, "three", 1) });
      e.commands.toggleBulletList();
    },
  },
  {
    name: "a block turned into a heading",
    run: (e) => {
      e.commands.setTextSelection(at(e, "two", 1));
      e.commands.setNode("heading", { level: 2 });
    },
  },
  { name: "a block inserted at the top", run: (e) => void e.commands.insertContentAt(0, { type: "paragraph", content: [{ type: "text", text: "new" }] }) },
  {
    name: "a list item indented",
    run: (e) => {
      e.commands.setTextSelection(at(e, "b", 1));
      e.commands.sinkListItem("listItem");
    },
  },
  {
    name: "a drag undone",
    run: (e) => {
      dragText(e, at(e, "one", 1), at(e, "two", 2), end);
      e.commands.undo();
    },
  },
];

describe("N1: a local change never gives an existing element another block's id", () => {
  for (const action of ACTIONS) {
    it(action.name, async () => {
      room = await openRoom(pageDoc(p("b1", "one"), p("b2", "two"), p("b3", "three"), p("b4", "four"), { type: "bulletList", attrs: { blockId: "L" }, content: [item("a"), item("b")] }));
      const [, b] = room.people as [Person, Person];
      settle(room);
      const before = idsOf(room.server);
      const local = idsOf(b.provider.doc);
      act(() => action.run(b.editor));
      settle(room);
      expect(renamed(local)).toEqual([]);
      expect(renamed(before)).toEqual([]);
      // Both sides hold the same page.
      expect(blockTexts(room.people[0]!.editor)).toEqual(blockTexts(b.editor));
      expect(serverTexts(room.server)).toEqual(blockTexts(b.editor));
    });
  }

  it("text dragged across blocks while two others type at the ends of other blocks: everyone's text stays in its block", async () => {
    room = await openRoom(pageDoc(p("b1", "one"), p("b2", "two"), p("b3", "three"), p("b4", "four")), ["A", "B", "C"]);
    const [a, b, c] = room.people as [Person, Person, Person];
    room.drop(a);
    room.drop(c);
    act(() => {
      cursorAtEndOfTextblock(a.editor, (t) => t === "three");
      typeText(a.editor, " AAA");
    });
    act(() => {
      cursorAtEndOfTextblock(c.editor, (t) => t === "four");
      typeText(c.editor, " CCC");
    });
    act(() => dragText(b.editor, at(b.editor, "one", 1), at(b.editor, "two", 2), end));
    const bAfter = blockTexts(b.editor).map((t) => t.slice(t.indexOf(":") + 1));
    expect(bAfter).toEqual(["oo", "three", "four", "ne", "tw"]);
    room.deliver(b);
    room.rejoin(a);
    room.rejoin(c);
    settle(room);
    const expected = ["oo", "three AAA", "four CCC", "ne", "tw"];
    for (const person of [a, b, c]) expect(blockTexts(person.editor).map((t) => t.slice(t.indexOf(":") + 1))).toEqual(expected);
    expect(serverTexts(room.server).map((t) => t.slice(t.indexOf(":") + 1))).toEqual(expected);
  });
});

// ─── Regressions of the reverted T105 (phase-15b-findings-r1.md, item 1) ──────

const textOnly = (editor: Editor) => textblocks(editor).map((t) => t.slice(t.indexOf(":") + 1));
const bodyP = (t: string): DocNode => ({ type: "paragraph", ...(t === "" ? {} : { content: [{ type: "text", text: t }] }) });

function expectSameEverywhere(r: Room): void {
  const [a, b] = r.people as [Person, Person];
  expect(textblocks(a.editor)).toEqual(textblocks(b.editor));
  expect(serverTextblocks(r.server)).toEqual(textblocks(b.editor));
}

describe("nested content: what one person removes stays removed, and typing stays in its own block", () => {
  for (const order of ["the removal reaches the others first", "the typing reaches the others first", "both offline"] as const) {
    it(`an empty paragraph removed from a toggle's body is not stored again when both then type in the toggle (${order})`, async () => {
      const toggleNode: DocNode = {
        type: "toggle",
        attrs: { blockId: "T" },
        content: [
          { type: "toggleSummary", content: [{ type: "text", text: "sum" }] },
          { type: "toggleBody", content: [bodyP("one"), bodyP(""), bodyP("three")] },
        ],
      };
      room = await openRoom(pageDoc(p("b1", "intro"), toggleNode, p("b2", "outro")));
      const [a, b] = room.people as [Person, Person];
      settle(room);
      if (order === "both offline") room.drop(a);
      act(() => {
        // Backspace in the empty paragraph.
        let at = -1;
        b.editor.state.doc.descendants((node, pos) => {
          if (at < 0 && node.type.name === "paragraph" && node.content.size === 0) at = pos;
          return at < 0;
        });
        b.editor.commands.setTextSelection(at + 1);
        b.editor.commands.joinBackward();
      });
      if (order === "the removal reaches the others first") room.deliver(b);
      act(() => {
        cursorAtEndOfTextblock(a.editor, (t) => t === "sum");
        typeText(a.editor, " A");
      });
      if (order !== "both offline") room.deliver(a);
      act(() => {
        cursorAtEndOfTextblock(b.editor, (t) => t === "three");
        typeText(b.editor, " B");
      });
      room.deliver(b);
      if (order === "both offline") room.rejoin(a);
      settle(room);
      expect(serverTextblocks(room.server)).toEqual([
        "paragraph:intro",
        "toggle/toggleSummary:sum A",
        "toggle/toggleBody/paragraph:one",
        "toggle/toggleBody/paragraph:three B",
        "paragraph:outro",
      ]);
      expectSameEverywhere(room);
    });
  }

  it("a table column deleted is not stored again when both then type in the table; every row keeps the same cells", async () => {
    const cellOf = (t: string): DocNode => ({ type: "tableCell", content: [bodyP(t)] });
    const tableNode: DocNode = {
      type: "table",
      attrs: { blockId: "G" },
      content: [
        { type: "tableRow", content: [cellOf("a1"), cellOf("a2"), cellOf("a3")] },
        { type: "tableRow", content: [cellOf("b1"), cellOf("b2"), cellOf("b3")] },
      ],
    };
    room = await openRoom(pageDoc(p("b1", "intro"), tableNode));
    const [a, b] = room.people as [Person, Person];
    settle(room);
    act(() => {
      b.editor.commands.setTextSelection(at(b.editor, "a2", 1));
      deleteColumn(b.editor.state, b.editor.view.dispatch);
    });
    room.deliver(b);
    act(() => {
      cursorAtEndOfTextblock(a.editor, (t) => t === "a1");
      typeText(a.editor, "x");
    });
    room.deliver(a);
    act(() => {
      cursorAtEndOfTextblock(b.editor, (t) => t === "b3");
      typeText(b.editor, "y");
    });
    settle(room);
    expect(blockTexts(b.editor)).toEqual(["b1:intro", "G:a1x,a3|b1,b3y"]);
    expect(serverTexts(room.server)).toEqual(blockTexts(b.editor));
    expect(blockTexts(a.editor)).toEqual(blockTexts(b.editor));
  });

  for (const order of ["online", "offline"] as const) {
    it(`Enter at the start of a list item another person is typing in keeps their text in that item (${order})`, async () => {
      room = await openRoom(pageDoc({ type: "bulletList", attrs: { blockId: "L" }, content: [item("alpha"), item("bravo"), item("charlie")] }));
      const [a, b] = room.people as [Person, Person];
      settle(room);
      if (order === "offline") room.drop(a);
      act(() => {
        cursorAtEndOfTextblock(a.editor, (t) => t === "bravo");
        typeText(a.editor, " AAA");
      });
      if (order === "online") room.deliver(a);
      act(() => {
        b.editor.commands.setTextSelection(at(b.editor, order === "online" ? "bravo AAA" : "bravo", 0));
        b.editor.commands.splitListItem("listItem");
      });
      room.deliver(b);
      if (order === "offline") room.rejoin(a);
      settle(room);
      expect(textOnly(b.editor)).toEqual(["alpha", "", "bravo AAA", "charlie"]);
      expectSameEverywhere(room);
    });
  }
});
