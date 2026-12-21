/**
 * Spec 079 T109: two people typing at the very same spot keep their own runs
 * of characters together. Found in a real browser in Phase 14: `[A001]` and
 * `[B001]` typed at the end of one paragraph became `[[AB000011]]`.
 *
 * The cause: when a change from the shared document arrives, y-prosemirror
 * puts the local caret back through a Yjs relative position tied to the
 * character on its RIGHT (or to the end of the text). Text the other person
 * inserted exactly at the caret lands before that character, so the caret is
 * carried past it and the next local key lands after the other person's
 * letter. Real Yjs clients with the real binding.
 */
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup } from "@testing-library/react";
import * as Y from "yjs";
import { LIVE_DROP_ORIGIN, deleteRangeUpdate } from "../PageLiveProvider";
import type { Editor } from "@tiptap/core";
import { typeText } from "./editorHarness";
import { blockTexts, cursorAtEndOfTextblock, openRoom, p, pageDoc, serverTexts } from "./twoClients";
import type { Room } from "./twoClients";

let room: Room | null = null;

afterEach(() => {
  room?.unmount();
  room = null;
  cleanup();
});

function settle(r: Room): void {
  for (let i = 0; i < 4; i++) for (const person of r.people) r.deliver(person);
}

/** The caret at the character `offset` of the paragraph whose text starts with `start`. */
function caretAt(editor: Editor, start: string, offset: number): void {
  let target = -1;
  editor.state.doc.descendants((node, pos) => {
    if (target >= 0) return false;
    if (node.isTextblock && node.textContent.startsWith(start)) target = pos + 1 + offset;
    return true;
  });
  if (target < 0) throw new Error("no such text");
  editor.commands.setTextSelection(target);
}

/** A and B type `keys` characters each, one at a time and alternately, every key delivered before the next. */
function typeAlternately(r: Room, keys: number): void {
  const [a, b] = r.people;
  for (let i = 0; i < keys; i++) {
    typeText(a!.editor, "a");
    r.deliver(a!);
    typeText(b!.editor, "b");
    r.deliver(b!);
  }
  settle(r);
}

describe("two people typing at the same spot (T109)", () => {
  it("at the end of a paragraph: each person's letters stay together", async () => {
    room = await openRoom(pageDoc(p("p1", "Notes:"), p("p2", "after")));
    for (const person of room.people) cursorAtEndOfTextblock(person.editor, (text) => text === "Notes:");
    typeAlternately(room, 4);
    const [a, b] = room.people;
    const text = blockTexts(a!.editor)[0]!;
    expect(["p1:Notes:aaaabbbb", "p1:Notes:bbbbaaaa"]).toContain(text);
    expect(blockTexts(b!.editor)).toEqual(blockTexts(a!.editor));
    expect(serverTexts(room.server)).toEqual(blockTexts(a!.editor));
  });

  it("in the middle of a paragraph: each person's letters stay together", async () => {
    room = await openRoom(pageDoc(p("p1", "left|right")));
    for (const person of room.people) caretAt(person.editor, "left|", 5);
    typeAlternately(room, 4);
    const [a, b] = room.people;
    expect(["p1:left|aaaabbbbright", "p1:left|bbbbaaaaright"]).toContain(blockTexts(a!.editor)[0]);
    expect(blockTexts(b!.editor)).toEqual(blockTexts(a!.editor));
  });

  it("at the start of a paragraph: each person's letters stay together", async () => {
    room = await openRoom(pageDoc(p("p1", "start")));
    for (const person of room.people) caretAt(person.editor, "start", 0);
    typeAlternately(room, 4);
    const [a] = room.people;
    expect(["p1:aaaabbbbstart", "p1:bbbbaaaastart"]).toContain(blockTexts(a!.editor)[0]);
  });

  it("someone else's insertion right after my caret does not move my caret", async () => {
    room = await openRoom(pageDoc(p("p1", "abc")));
    const [a, b] = room.people;
    caretAt(a!.editor, "abc", 1);
    caretAt(b!.editor, "abc", 1);
    typeText(b!.editor, "XY");
    settle(room);
    expect(blockTexts(a!.editor)[0]).toBe("p1:aXYbc");
    typeText(a!.editor, "!");
    settle(room);
    expect(blockTexts(a!.editor)[0]).toBe("p1:a!XYbc");
  });

  it("an insertion before my caret, at another spot, still moves my caret along", async () => {
    room = await openRoom(pageDoc(p("p1", "abcdef")));
    const [a, b] = room.people;
    caretAt(a!.editor, "abcdef", 4);
    caretAt(b!.editor, "abcdef", 1);
    typeText(b!.editor, "XY");
    settle(room);
    typeText(a!.editor, "!");
    settle(room);
    expect(blockTexts(b!.editor)[0]).toBe("p1:aXYbcd!ef");
  });

  it("a selected range is still kept across someone else's typing", async () => {
    room = await openRoom(pageDoc(p("p1", "one two three")));
    const [a, b] = room.people;
    a!.editor.commands.setTextSelection({ from: 5, to: 8 });
    caretAt(b!.editor, "one two three", 0);
    typeText(b!.editor, ">> ");
    settle(room);
    const { from, to } = a!.editor.state.selection;
    expect(a!.editor.state.doc.textBetween(from, to)).toBe("two");
  });

  it("after an undo and a redo the next key goes after the redone text (batch A fix round 1)", async () => {
    room = await openRoom(pageDoc(p("p1", "X"), p("p2", "tail")));
    const [a, b] = room.people;
    caretAt(a!.editor, "X", 1);
    typeText(a!.editor, "abc");
    settle(room);
    // Past the undo manager's capture window: "abc" is one step of its own.
    await new Promise((resolve) => setTimeout(resolve, 600));
    a!.editor.commands.undo();
    settle(room);
    a!.editor.commands.redo();
    settle(room);
    typeText(a!.editor, "!");
    settle(room);
    expect(blockTexts(a!.editor)[0]).toBe("p1:Xabc!");
    // And a change of someone else afterwards keeps it there.
    caretAt(b!.editor, "tail", 4);
    typeText(b!.editor, "R");
    settle(room);
    typeText(a!.editor, "?");
    settle(room);
    expect(blockTexts(a!.editor)).toEqual(["p1:Xabc!?", "p2:tailR"]);
  });
});

describe("T084 review round 2, C: the caret's place before a large change is forgotten once that change is kept", () => {
  it("a later take-back does not send the caret back to before an earlier large change that was stored", async () => {
    room = await openRoom(pageDoc(p("b1", "first"), p("b2", "second")));
    const [a] = room.people;
    const editor = a!.editor;
    // A large change under the limit (it grows the page by more than 8,192 positions): stored, not taken back.
    act(() => {
      cursorAtEndOfTextblock(editor, (t) => t === "first");
      editor.commands.insertContent("L".repeat(20_000));
    });
    // The next key comes in a later task than the change, as in a browser.
    await act(async () => {
      await Promise.resolve();
    });
    settle(room);
    // Then a small change elsewhere, which is taken back (as a too-large change would be).
    act(() => cursorAtEndOfTextblock(editor, (t) => t === "second"));
    const doc = a!.provider.doc;
    const from = Y.decodeStateVector(Y.encodeStateVector(doc)).get(doc.clientID) ?? 0;
    act(() => typeText(editor, "x"));
    const to = Y.decodeStateVector(Y.encodeStateVector(doc)).get(doc.clientID) ?? 0;
    act(() => Y.applyUpdate(doc, deleteRangeUpdate(doc.clientID, from, to - from), LIVE_DROP_ORIGIN));
    const { selection } = editor.state;
    const $head = editor.state.doc.resolve(selection.head);
    expect(String($head.node(1).attrs.blockId)).toBe("b2");
  });
});
