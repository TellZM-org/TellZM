/**
 * Phase 7 fix round 1, C1: a block moved while another person types in it.
 * Two real Yjs clients, each with the real binding, both orders of delivery.
 */
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup } from "@testing-library/react";
import type { Editor } from "@tiptap/core";
import * as Y from "yjs";
import type { DocNode } from "@axon/page-doc";
import { moveBlock } from "../blockCommands";
import { applyLiveReorder } from "../liveMove";
import { tableReorderOf, tableTargetAt } from "../tableActions";
import { typeText } from "./editorHarness";
import { blockTexts, cursorAtEndOfTextblock, openRoom, p, pageDoc, serverTextblocks, serverTexts, textblocks } from "./twoClients";
import type { Person, Room } from "./twoClients";

let room: Room | null = null;

afterEach(() => {
  room?.unmount();
  room = null;
  cleanup();
});

function typeAtEndOf(person: Person, match: string, text: string): void {
  act(() => {
    cursorAtEndOfTextblock(person.editor, (t) => t === match);
    typeText(person.editor, text);
  });
}

function undo(person: Person): void {
  act(() => {
    person.editor.commands.undo();
  });
}

/** Every block's text, the same on both sides and on the server. */
function expectEverywhere(r: Room, expected: string[]): void {
  const [a, b] = r.people;
  expect(blockTexts(a!.editor)).toEqual(expected);
  expect(blockTexts(b!.editor)).toEqual(expected);
  expect(serverTexts(r.server)).toEqual(expected);
}

function settle(r: Room): void {
  for (let i = 0; i < 4; i++) for (const person of r.people) r.deliver(person);
}

type Order = "move first" | "typing first" | "partly seen";

/**
 * A types `typed` at the end of the textblock `at` while B runs `move`.
 * "move first": A is offline while typing; B's move reaches the server, then A
 * reconnects. "typing first": both are online; A's typing reaches the server
 * and B first, then B's move reaches the server and A. "partly seen": the
 * first half of the typing reaches B before the move (B's copy of the block
 * holds it), the second half does not.
 */
async function concurrently(r: Room, order: Order, at: string, typed: string, move: (b: Editor) => void): Promise<void> {
  const [a, b] = r.people as [Person, Person];
  if (order === "partly seen") {
    const half = Math.ceil(typed.length / 2);
    typeAtEndOf(a, at, typed.slice(0, half));
    settle(r);
    r.drop(a);
    typeAtEndOf(a, at + typed.slice(0, half), typed.slice(half));
    act(() => move(b.editor));
    r.deliver(b);
    r.rejoin(a);
  } else if (order === "move first") {
    r.drop(a);
    typeAtEndOf(a, at, typed);
    act(() => move(b.editor));
    r.deliver(b);
    r.rejoin(a);
  } else {
    typeAtEndOf(a, at, typed);
    act(() => move(b.editor));
    r.deliver(a);
    r.deliver(b);
  }
  settle(r);
}

const toggle = (id: string, summary: string, inside: DocNode[]): DocNode => ({
  type: "toggle",
  attrs: { blockId: id },
  content: [
    { type: "toggleSummary", content: [{ type: "text", text: summary }] },
    { type: "toggleBody", content: inside },
  ],
});

const cell = (text: string): DocNode => ({ type: "tableCell", content: [{ type: "paragraph", content: text === "" ? [] : [{ type: "text", text }] }] });
const table = (id: string, rows: string[][]): DocNode => ({
  type: "table",
  attrs: { blockId: id },
  content: rows.map((cells) => ({ type: "tableRow", content: cells.map(cell) })),
});

function sortTable(editor: Editor): void {
  let cellPos = -1;
  editor.state.doc.descendants((node, pos) => {
    if (cellPos < 0 && node.type.name === "tableCell") cellPos = pos + 2;
    return cellPos < 0;
  });
  const target = tableTargetAt(editor.state, cellPos);
  if (target === null) throw new Error("no table");
  const reorder = tableReorderOf(editor.state, target, "sortAscending");
  if (reorder === null) throw new Error("nothing to sort");
  expect(applyLiveReorder(editor.view, reorder.reorders, reorder.select)).toBe(true);
}

describe("C1: a move never puts one person's text into another block", () => {
  it("a move gives no element another block's id: one element is copied to its new place, the others are untouched", async () => {
    room = await openRoom(pageDoc(p("b1", "one"), p("b2", "two"), p("b3", "three")));
    const [, b] = room.people as [Person, Person];
    const fragment = b.provider.doc.getXmlFragment("default");
    const before = fragment.toArray();
    const idsBefore = before.map((element) => (element instanceof Y.XmlElement ? element.getAttribute("blockId") : null));
    act(() => {
      moveBlock(b.editor, 2, -1);
    });
    const after = fragment.toArray();
    // "one" is the same element; of "two" and "three" one is, and the other is a copy at its new place (N1).
    expect(after[0]).toBe(before[0]);
    expect(after.filter((element) => before.includes(element))).toHaveLength(2);
    before.forEach((element, i) => {
      if (element instanceof Y.XmlElement && !(element._item?.deleted ?? false)) expect(element.getAttribute("blockId")).toBe(idsBefore[i]);
    });
    expect(blockTexts(b.editor)).toEqual(["b1:one", "b3:three", "b2:two"]);
    // One undo step puts it back.
    undo(b);
    expect(blockTexts(b.editor)).toEqual(["b1:one", "b2:two", "b3:three"]);
  });

  it("a column moved on a live page moves only the moved column's cells", async () => {
    room = await openRoom(pageDoc(table("tb", [["a", "b", "c"], ["d", "e", "f"]])));
    const [a, b] = room.people as [Person, Person];
    const tableElement = b.provider.doc.getXmlFragment("default").get(0) as Y.XmlElement;
    const rowsBefore = (tableElement.toArray() as Y.XmlElement[]).map((row) => row.toArray());
    act(() => {
      let cellPos = -1;
      b.editor.state.doc.descendants((node, pos) => {
        if (cellPos < 0 && node.type.name === "tableCell" && node.textContent === "b") cellPos = pos + 2;
        return cellPos < 0;
      });
      const target = tableTargetAt(b.editor.state, cellPos);
      const reorder = target === null ? null : tableReorderOf(b.editor.state, target, "moveColumnAfter");
      expect(reorder).not.toBeNull();
      expect(applyLiveReorder(b.editor.view, reorder!.reorders, reorder!.select)).toBe(true);
    });
    const rowsAfter = (tableElement.toArray() as Y.XmlElement[]).map((row) => row.toArray());
    for (let r = 0; r < 2; r++) {
      expect(rowsAfter[r]![0]).toBe(rowsBefore[r]![0]);
      expect(rowsAfter[r]![1]).toBe(rowsBefore[r]![2]);
      expect(rowsAfter[r]![2]).not.toBe(rowsBefore[r]![1]);
    }
    settle(room);
    expectEverywhere(room, ["tb:a,c,b|d,f,e"]);
    expect(blockTexts(a.editor)).toEqual(["tb:a,c,b|d,f,e"]);
  });

  for (const order of ["move first", "typing first", "partly seen"] as const) {
    it(`a paragraph (${order}): the text stays in its block, once; undo of the move and of the typing`, async () => {
      room = await openRoom(pageDoc(p("b1", "one"), p("b2", "two"), p("b3", "three")));
      const [a, b] = room.people as [Person, Person];
      await concurrently(room, order, "three", " TYPED-BY-A", (editor) => moveBlock(editor, 2, -1));
      expectEverywhere(room, ["b1:one", "b3:three TYPED-BY-A", "b2:two"]);
      undo(b);
      settle(room);
      expectEverywhere(room, ["b1:one", "b2:two", "b3:three TYPED-BY-A"]);
      // The half B had seen is in B's copy of the block, as B's: A's undo cannot take it back.
      if (order === "partly seen") return;
      undo(a);
      settle(room);
      expectEverywhere(room, ["b1:one", "b2:two", "b3:three"]);
    });

    it(`a toggle (${order}): text typed inside it stays inside it`, async () => {
      room = await openRoom(pageDoc(p("b1", "one"), toggle("tg", "summary", [p("in", "inside")]), p("b3", "three")));
      const [, b] = room.people as [Person, Person];
      await concurrently(room, order, "inside", " TYPED-BY-A", (editor) => moveBlock(editor, 1, -1));
      expectEverywhere(room, ["tg:summaryinside TYPED-BY-A", "b1:one", "b3:three"]);
      undo(b);
      settle(room);
      expectEverywhere(room, ["b1:one", "tg:summaryinside TYPED-BY-A", "b3:three"]);
    });

    it(`a table row sort (${order}): text typed in a cell stays in its row`, async () => {
      room = await openRoom(pageDoc(p("b1", "one"), table("tb", [["c", "x"], ["a", "y"], ["b", "z"]])));
      const [, b] = room.people as [Person, Person];
      await concurrently(room, order, "x", " TYPED-BY-A", sortTable);
      expectEverywhere(room, ["b1:one", "tb:a,y|b,z|c,x TYPED-BY-A"]);
      undo(b);
      settle(room);
      expectEverywhere(room, ["b1:one", "tb:c,x TYPED-BY-A|a,y|b,z"]);
    });
  }

  it("a block another person really deleted is not brought back", async () => {
    room = await openRoom(pageDoc(p("b1", "one"), p("b2", "two"), p("b3", "three")));
    const [a, b] = room.people as [Person, Person];
    room.drop(a);
    typeAtEndOf(a, "three", " TYPED-BY-A");
    act(() => {
      b.editor.commands.setTextSelection(1);
      const { doc } = b.editor.state;
      const start = doc.child(0).nodeSize + doc.child(1).nodeSize;
      b.editor.view.dispatch(b.editor.state.tr.delete(start, start + doc.child(2).nodeSize));
    });
    room.deliver(b);
    room.rejoin(a);
    settle(room);
    expectEverywhere(room, ["b1:one", "b2:two"]);
  });

  it("T104: text typed into a block another person really deleted, not stored yet, is told to its author", async () => {
    room = await openRoom(pageDoc(p("b1", "one"), p("b2", "two"), p("b3", "three")));
    const [a, b] = room.people as [Person, Person];
    const lostToA: string[][] = [];
    const lostToB: string[][] = [];
    a.provider.onLostText((texts) => lostToA.push(texts));
    b.provider.onLostText((texts) => lostToB.push(texts));
    room.drop(a);
    typeAtEndOf(a, "three", " TYPED-BY-A");
    act(() => {
      const { doc } = b.editor.state;
      const start = doc.child(0).nodeSize + doc.child(1).nodeSize;
      b.editor.view.dispatch(b.editor.state.tr.delete(start, start + doc.child(2).nodeSize));
    });
    room.deliver(b);
    room.rejoin(a);
    settle(room);
    expectEverywhere(room, ["b1:one", "b2:two"]);
    expect(lostToA).toEqual([[" TYPED-BY-A"]]);
    expect(lostToB).toEqual([]);
  });

  it("T104: a deleted block whose text of this person was already stored, and text deleted on purpose, tell nobody", async () => {
    room = await openRoom(pageDoc(p("b1", "one"), p("b2", "two"), p("b3", "three")));
    const [a, b] = room.people as [Person, Person];
    const lostToA: string[][] = [];
    a.provider.onLostText((texts) => lostToA.push(texts));
    typeAtEndOf(a, "three", " STORED");
    typeAtEndOf(a, "two", " ALSO");
    settle(room);
    act(() => {
      const { doc } = b.editor.state;
      const start = doc.child(0).nodeSize + doc.child(1).nodeSize;
      b.editor.view.dispatch(b.editor.state.tr.delete(start, start + doc.child(2).nodeSize));
      // And the text of another block, deleted on purpose.
      const two = b.editor.state.doc.child(0).nodeSize + 1;
      b.editor.view.dispatch(b.editor.state.tr.delete(two + 3, two + 8));
    });
    settle(room);
    expectEverywhere(room, ["b1:one", "b2:two"]);
    expect(lostToA).toEqual([]);
  });

  it("text another person deleted on purpose is not brought back", async () => {
    room = await openRoom(pageDoc(p("b1", "one"), p("b2", "two"), p("b3", "three")));
    const [a, b] = room.people as [Person, Person];
    typeAtEndOf(a, "three", " TYPED-BY-A");
    settle(room);
    expectEverywhere(room, ["b1:one", "b2:two", "b3:three TYPED-BY-A"]);
    act(() => {
      const { doc } = b.editor.state;
      const end = doc.content.size - 1;
      b.editor.view.dispatch(b.editor.state.tr.delete(end - " TYPED-BY-A".length, end));
    });
    settle(room);
    expectEverywhere(room, ["b1:one", "b2:two", "b3:three"]);
  });

  it("a paragraph another person added and then undid keeps what this person typed into it", async () => {
    room = await openRoom(pageDoc(p("b1", "one")));
    const [a, b] = room.people as [Person, Person];
    act(() => {
      b.editor.commands.setTextSelection(b.editor.state.doc.content.size - 1);
      b.editor.commands.splitBlock();
      typeText(b.editor, "by B");
    });
    settle(room);
    typeAtEndOf(a, "by B", " and A");
    settle(room);
    undo(b);
    settle(room);
    const texts = blockTexts(a.editor).map((entry) => entry.slice(entry.indexOf(":") + 1));
    expect(texts).toEqual(["one", " and A"]);
    expect(blockTexts(b.editor)).toEqual(blockTexts(a.editor));
  });

  it("this person's own move takes nothing back (their undo neither)", async () => {
    room = await openRoom(pageDoc(p("b1", "one"), p("b2", "two"), p("b3", "three")));
    const [a] = room.people as [Person, Person];
    typeAtEndOf(a, "three", " typed");
    act(() => {
      moveBlock(a.editor, 2, -1);
    });
    settle(room);
    expectEverywhere(room, ["b1:one", "b3:three typed", "b2:two"]);
    undo(a);
    settle(room);
    expectEverywhere(room, ["b1:one", "b2:two", "b3:three typed"]);
    expect(Y.encodeStateVector(room.server).byteLength).toBeGreaterThan(0);
  });
});

const item = (text: string, nested?: DocNode): DocNode => ({
  type: "listItem",
  content: [{ type: "paragraph", content: [{ type: "text", text }] }, ...(nested === undefined ? [] : [nested])],
});
const bullets = (id: string | null, items: DocNode[]): DocNode => ({ type: "bulletList", attrs: { blockId: id }, content: items });
const para = (text: string): DocNode => ({ type: "paragraph", content: text === "" ? [] : [{ type: "text", text }] });

/** Every textblock, the same on both sides and on the server. */
function textblocksEverywhere(r: Room, expected: string[]): void {
  const [a, b] = r.people;
  expect(textblocks(a!.editor)).toEqual(expected);
  expect(textblocks(b!.editor)).toEqual(expected);
  expect(serverTextblocks(r.server)).toEqual(expected);
}

/** Replaces the top-level block at `index` by `nodes`, as one change. */
function replaceTopLevel(editor: Editor, index: number, nodes: DocNode[]): void {
  let pos = 0;
  for (let i = 0; i < index; i++) pos += editor.state.doc.child(i).nodeSize;
  const size = editor.state.doc.child(index).nodeSize;
  const made = nodes.map((node) => editor.schema.nodeFromJSON(node));
  editor.view.dispatch(editor.state.tr.replaceWith(pos, pos + size, made));
}

/** The cursor in the textblock whose text starts with `text` (the other person may have part of the typing). */
function inside(editor: Editor, text: string): void {
  cursorAtEndOfTextblock(editor, (t) => t.startsWith(text));
}

describe("N2: a block restructured while another person types in it keeps their text", () => {
  for (const order of ["move first", "typing first", "partly seen"] as const) {
    it(`a list item indented (${order})`, async () => {
      room = await openRoom(pageDoc(bullets("L", [item("one"), item("two"), item("three")])));
      await concurrently(room, order, "three", " AAA", (editor) => {
        inside(editor, "three");
        editor.commands.sinkListItem("listItem");
      });
      textblocksEverywhere(room, [
        "bulletList/listItem/paragraph:one",
        "bulletList/listItem/paragraph:two",
        "bulletList/listItem/bulletList/listItem/paragraph:three AAA",
      ]);
    });

    it(`a list item outdented (${order})`, async () => {
      room = await openRoom(pageDoc(bullets("L", [item("one"), item("two", bullets(null, [item("three")]))])));
      await concurrently(room, order, "three", " AAA", (editor) => {
        inside(editor, "three");
        editor.commands.liftListItem("listItem");
      });
      textblocksEverywhere(room, ["bulletList/listItem/paragraph:one", "bulletList/listItem/paragraph:two", "bulletList/listItem/paragraph:three AAA"]);
    });

    it(`a paragraph wrapped in a toggle (${order})`, async () => {
      room = await openRoom(pageDoc(p("b1", "one"), p("b2", "two")));
      await concurrently(room, order, "two", " AAA", (editor) =>
        replaceTopLevel(editor, 1, [
          { type: "toggle", attrs: { blockId: "tg" }, content: [{ type: "toggleSummary" }, { type: "toggleBody", content: [para("two")] }] },
        ]),
      );
      textblocksEverywhere(room, ["paragraph:one", "toggle/toggleSummary:", "toggle/toggleBody/paragraph:two AAA"]);
    });

    it(`a toggle unwrapped (${order})`, async () => {
      room = await openRoom(
        pageDoc(p("b1", "one"), { type: "toggle", attrs: { blockId: "tg" }, content: [{ type: "toggleSummary", content: [{ type: "text", text: "sum" }] }, { type: "toggleBody", content: [para("inside")] }] }),
      );
      await concurrently(room, order, "inside", " AAA", (editor) => replaceTopLevel(editor, 1, [p("s1", "sum"), p("s2", "inside")]));
      textblocksEverywhere(room, ["paragraph:one", "paragraph:sum", "paragraph:inside AAA"]);
    });

    it(`a paragraph wrapped in columns (${order})`, async () => {
      room = await openRoom(pageDoc(p("b1", "one"), p("b2", "two")));
      await concurrently(room, order, "two", " AAA", (editor) =>
        replaceTopLevel(editor, 1, [
          { type: "columnList", attrs: { blockId: "cl" }, content: [{ type: "column", content: [para("two")] }, { type: "column", content: [para("")] }] },
        ]),
      );
      textblocksEverywhere(room, ["paragraph:one", "columnList/column/paragraph:two AAA", "columnList/column/paragraph:"]);
    });

    it(`a list item really deleted is not brought back (${order})`, async () => {
      room = await openRoom(pageDoc(bullets("L", [item("one"), item("two"), item("three")])));
      await concurrently(room, order, "three", " AAA", (editor) => {
        let from = -1;
        let to = -1;
        editor.state.doc.descendants((node, pos) => {
          if (node.type.name === "listItem" && node.textContent.startsWith("three")) {
            from = pos;
            to = pos + node.nodeSize;
          }
          return true;
        });
        editor.view.dispatch(editor.state.tr.delete(from, to));
      });
      textblocksEverywhere(room, ["bulletList/listItem/paragraph:one", "bulletList/listItem/paragraph:two"]);
    });
  }
});

/** A types into the `nth` empty textblock (0-based) while B runs `change`, in one of the two delivery orders. */
async function typeIntoEmpty(r: Room, order: "move first" | "typing first", nth: number, typed: string, change: (b: Editor) => void): Promise<void> {
  const [a, b] = r.people as [Person, Person];
  const typeIt = () =>
    act(() => {
      let found = -1;
      let seen = 0;
      a.editor.state.doc.descendants((node, pos) => {
        if (found >= 0) return false;
        if (node.isTextblock && node.content.size === 0) {
          if (seen === nth) found = pos + 1;
          seen += 1;
        }
        return true;
      });
      if (found < 0) throw new Error("no such empty block");
      a.editor.commands.setTextSelection(found);
      typeText(a.editor, typed);
    });
  if (order === "move first") {
    r.drop(a);
    typeIt();
    act(() => change(b.editor));
    r.deliver(b);
    r.rejoin(a);
  } else {
    typeIt();
    act(() => change(b.editor));
    r.deliver(a);
    r.deliver(b);
  }
  settle(r);
}

/** The cursor in B's `nth` empty textblock. */
function inEmpty(editor: Editor, nth: number): number {
  let found = -1;
  let seen = 0;
  editor.state.doc.descendants((node, pos) => {
    if (found >= 0) return false;
    if (node.isTextblock && node.content.size === 0) {
      if (seen === nth) found = pos + 1;
      seen += 1;
    }
    return true;
  });
  if (found < 0) throw new Error("no such empty block");
  return found;
}

const emptyItem = (nested?: DocNode): DocNode => ({ type: "listItem", content: [{ type: "paragraph" }, ...(nested === undefined ? [] : [nested])] });

describe("N3: text typed into an empty block that another person moves or restructures", () => {
  for (const order of ["move first", "typing first"] as const) {
    it(`an empty paragraph moved down (${order})`, async () => {
      room = await openRoom(pageDoc(p("b1", "one"), p("b2", ""), p("b3", "three")));
      await typeIntoEmpty(room, order, 0, "AAA", (editor) => void moveBlock(editor, 1, 1));
      expectEverywhere(room, ["b1:one", "b3:three", "b2:AAA"]);
    });

    it(`an empty list item indented (${order})`, async () => {
      room = await openRoom(pageDoc(bullets("L", [item("i1"), emptyItem()])));
      await typeIntoEmpty(room, order, 0, "AAA", (editor) => {
        editor.commands.setTextSelection(inEmpty(editor, 0));
        editor.commands.sinkListItem("listItem");
      });
      textblocksEverywhere(room, ["bulletList/listItem/paragraph:i1", "bulletList/listItem/bulletList/listItem/paragraph:AAA"]);
    });

    it(`an empty list item outdented (${order})`, async () => {
      room = await openRoom(pageDoc(bullets("L", [item("i1", bullets(null, [emptyItem()]))])));
      await typeIntoEmpty(room, order, 0, "AAA", (editor) => {
        editor.commands.setTextSelection(inEmpty(editor, 0));
        editor.commands.liftListItem("listItem");
      });
      textblocksEverywhere(room, ["bulletList/listItem/paragraph:i1", "bulletList/listItem/paragraph:AAA"]);
    });

    it(`two empty list items lifted out of the list, typed into the second (${order})`, async () => {
      room = await openRoom(pageDoc(p("b0", "zero"), bullets("L", [emptyItem(), emptyItem()])));
      await typeIntoEmpty(room, order, 1, "AAA", (editor) => {
        editor.commands.setTextSelection({ from: inEmpty(editor, 0), to: inEmpty(editor, 1) });
        editor.commands.liftListItem("listItem");
      });
      textblocksEverywhere(room, ["paragraph:zero", "paragraph:", "paragraph:AAA"]);
    });

    it(`an empty paragraph really deleted stays deleted (${order})`, async () => {
      room = await openRoom(pageDoc(p("b1", "one"), p("b2", ""), p("b3", "three")));
      await typeIntoEmpty(room, order, 0, "AAA", (editor) => {
        const first = editor.state.doc.child(0).nodeSize;
        editor.view.dispatch(editor.state.tr.delete(first, first + editor.state.doc.child(1).nodeSize));
      });
      textblocksEverywhere(room, ["paragraph:one", "paragraph:three"]);
    });
  }
});
