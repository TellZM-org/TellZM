/**
 * T084, item 2 (UAT walk row 10): a block the server replaces (an assistant tool's `update_block` with
 * `replace: true`, a change of its type) while someone types in it. The server deletes the element and inserts
 * a new one under the same `blockId`, as a move does; the rescue took it for a move and put the person's text
 * back into the tool's text, and the caret fell to the end of the page.
 *
 * Two real editors over the real binding; the server's write is `applyServerOp` on the server's document, sent
 * to the room as the registry sends it (with `replaced` naming the replaced blocks).
 */
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup } from "@testing-library/react";
import * as Y from "yjs";
import { applyServerOp } from "@axon/page-doc";
import type { CanonicalBlock, DocNode, ServerOp } from "@axon/page-doc";
import { typeText } from "./editorHarness";
import { moveBlock } from "../blockCommands";
import { PAGE, blockTexts, cursorAtEndOfTextblock, openRoom, p, pageDoc, serverTexts } from "./twoClients";
import type { Person, Room } from "./twoClients";

let room: Room | null = null;

afterEach(() => {
  room?.unmount();
  room = null;
  cleanup();
});

function para(id: string, text: string): CanonicalBlock {
  return { id, type: "paragraph", content: { type: "paragraph", content: text === "" ? [] : [{ type: "text", text }] }, props: {}, direction: "auto" };
}

function heading(id: string, text: string): CanonicalBlock {
  return { id, type: "heading", content: { type: "heading", attrs: { level: 2 }, content: [{ type: "text", text }] }, props: { level: 2 }, direction: "auto" };
}

function typeAtEndOf(person: Person, match: string, text: string): void {
  act(() => {
    cursorAtEndOfTextblock(person.editor, (t) => t === match);
    typeText(person.editor, text);
  });
}

function settle(r: Room): void {
  for (let i = 0; i < 4; i++) for (const person of r.people) r.deliver(person);
}

/** A write of the server (a tool, REST): applied to its document and sent to everyone online, as the registry does. */
function serverWrite(r: Room, op: ServerOp, replaced: string[] | null): void {
  const before = Y.encodeStateVector(r.server);
  expect(applyServerOp(r.server, op, "server")).toEqual({ ok: true });
  const update = Y.encodeStateAsUpdate(r.server, before);
  act(() => {
    for (const person of r.people) {
      if (person.socket.connected) person.socket.serve("page:update", replaced === null ? { pageId: PAGE, update } : { pageId: PAGE, update, replaced });
    }
  });
}

/** The top-level block holding the caret. */
function caretBlock(person: Person): string {
  const { doc, selection } = person.editor.state;
  const $head = doc.resolve(selection.head);
  return String($head.node(1).attrs.blockId);
}

function lostOf(person: Person): Array<{ texts: string[]; kind: string }> {
  const told: Array<{ texts: string[]; kind: string }> = [];
  person.provider.onLostText((texts, kind) => told.push({ texts, kind }));
  return told;
}

describe("T084 item 2: a block the server replaces holds the replacing content only", () => {
  it("(a) the person's saved text is not put back; the caret stays in the block; nothing is told lost", async () => {
    room = await openRoom(pageDoc(p("b1", "one"), p("b2", "Hello"), p("b3", "three")));
    const [a] = room.people as [Person, Person];
    const told = lostOf(a);
    typeAtEndOf(a, "Hello", " TYPEDBYB");
    settle(room);
    expect(serverTexts(room.server)).toEqual(["b1:one", "b2:Hello TYPEDBYB", "b3:three"]);
    // The caret is still at the end of the block when the tool replaces it.
    serverWrite(room, { op: "replace", blockId: "b2", block: para("b2", "REPLACEDBYTOOL alpha") }, ["b2"]);
    settle(room);
    for (const person of room.people) expect(blockTexts(person.editor)).toEqual(["b1:one", "b2:REPLACEDBYTOOL alpha", "b3:three"]);
    expect(serverTexts(room.server)).toEqual(["b1:one", "b2:REPLACEDBYTOOL alpha", "b3:three"]);
    expect(caretBlock(a)).toBe("b2");
    expect(told).toEqual([]);
    // The next keys land in the replaced block, not at the end of the page.
    act(() => typeText(a.editor, "!"));
    settle(room);
    expect(serverTexts(room.server)).toEqual(["b1:one", "b2:REPLACEDBYTOOL alpha!", "b3:three"]);
  });

  it("(b) text typed and not yet sent when the block is replaced is not put back, and its author is told", async () => {
    room = await openRoom(pageDoc(p("b1", "one"), p("b2", "bravo"), p("b3", "three")));
    const [a, b] = room.people as [Person, Person];
    const told = lostOf(a);
    typeAtEndOf(a, "bravo", " Kb0x");
    settle(room);
    // Typed, not delivered: still in A's queue when the replace comes.
    act(() => typeText(a.editor, " Kb1x"));
    serverWrite(room, { op: "replace", blockId: "b2", block: para("b2", "REPLACEDBYTOOL bravo") }, ["b2"]);
    expect(told).toEqual([{ texts: [" Kb1x"], kind: "replaced" }]);
    expect(caretBlock(a)).toBe("b2");
    act(() => typeText(a.editor, " Kb2x"));
    settle(room);
    const expected = ["b1:one", "b2:REPLACEDBYTOOL bravo Kb2x", "b3:three"];
    expect(blockTexts(a.editor)).toEqual(expected);
    expect(blockTexts(b.editor)).toEqual(expected);
    expect(serverTexts(room.server)).toEqual(expected);
  });

  it("a type change by the server (paragraph to heading) is a replace too", async () => {
    room = await openRoom(pageDoc(p("b1", "one"), p("b2", "two")));
    const [a] = room.people as [Person, Person];
    const told = lostOf(a);
    room.drop(a);
    typeAtEndOf(a, "two", " OFFLINE");
    room.rejoin(a); // delivered before the write: stored
    settle(room);
    act(() => typeText(a.editor, " LATE"));
    serverWrite(room, { op: "replace", blockId: "b2", block: heading("b2", "Now a heading") }, ["b2"]);
    settle(room);
    expect(blockTexts(a.editor)).toEqual(["b1:one", "b2:Now a heading"]);
    expect(serverTexts(room.server)).toEqual(["b1:one", "b2:Now a heading"]);
    expect(told).toEqual([{ texts: [" LATE"], kind: "replaced" }]);
  });

  /**
   * Review round 2, A: A's earlier words are stored, A goes offline and types more, a tool rewrites the block, A comes
   * back. The tool's text must stay as the tool wrote it (an unrelated sentence shares most letters with any other),
   * and what A typed offline is told, not spliced in.
   */
  async function offlineRewrite(original: string, stored: string, unsent: string, rewrite: string): Promise<void> {
    room = await openRoom(pageDoc(p("b1", "one"), p("b2", original), p("b3", "three")));
    const [a, b] = room.people as [Person, Person];
    const told = lostOf(a);
    typeAtEndOf(a, original, stored);
    settle(room);
    expect(serverTexts(room.server)[1]).toBe(`b2:${original}${stored}`);
    room.drop(a);
    typeAtEndOf(a, `${original}${stored}`, unsent);
    serverWrite(room, { op: "replace", blockId: "b2", block: para("b2", rewrite) }, ["b2"]);
    room.rejoin(a);
    settle(room);
    const expected = ["b1:one", `b2:${rewrite}`, "b3:three"];
    expect(blockTexts(a.editor)).toEqual(expected);
    expect(blockTexts(b.editor)).toEqual(expected);
    expect(serverTexts(room.server)).toEqual(expected);
    expect(told).toEqual([{ texts: [unsent], kind: "replaced" }]);
  }

  it("offline during an unrelated rewrite by a tool: the tool's text stays as written, the offline text is told (English)", async () => {
    await offlineRewrite(
      "The meeting notes from Tuesday cover the release plan",
      " SAVED-EARLIER",
      " UNSENT-NOW",
      "The release plan was moved to the next quarter after the team reviewed the open issues and the testing schedule.",
    );
  });

  it("offline during an unrelated rewrite by a tool: the tool's text stays as written, the offline text is told (Arabic)", async () => {
    await offlineRewrite(
      "خطة الإصدار",
      " محفوظ سابقا",
      " لم يرسل بعد",
      "نقلت خطة الإصدار إلى الربع القادم بعد أن راجع الفريق المسائل المفتوحة وجدول الاختبارات كاملا.",
    );
  });

  it("offline while a tool only drops the person's stored words: they stay dropped, the offline text is told", async () => {
    await offlineRewrite("Status report for the launch", " SAVED-EARLIER", " UNSENT-NOW", "Status report for the launch");
  });

  it("review round 1, finding 3 as ruled in round 2: offline typing in a block another person moved and typed into is told, not put back", async () => {
    room = await openRoom(pageDoc(p("b1", "the first block of the page"), p("b2", "two"), p("b3", "three")));
    const [a, b] = room.people as [Person, Person];
    const told = lostOf(a);
    room.drop(a);
    typeAtEndOf(a, "the first block of the page", " OFFLINE-A");
    act(() => {
      moveBlock(b.editor, 0, 1);
    });
    typeAtEndOf(b, "the first block of the page", "!");
    room.deliver(b);
    room.rejoin(a);
    settle(room);
    const expected = ["b2:two", "b1:the first block of the page!", "b3:three"];
    expect(blockTexts(a.editor)).toEqual(expected);
    expect(serverTexts(room.server)).toEqual(expected);
    expect(told).toEqual([{ texts: [" OFFLINE-A"], kind: "replaced" }]);
  });

  it("a server move (not listed as replaced) still keeps the text typed into the block meanwhile", async () => {
    room = await openRoom(pageDoc(p("b1", "one"), p("b2", "two"), p("b3", "three")));
    const [a, b] = room.people as [Person, Person];
    const told = lostOf(a);
    typeAtEndOf(a, "three", " TYPED-BY-A");
    serverWrite(room, { op: "move", blockId: "b3", toIndex: 0 }, null);
    settle(room);
    const expected = ["b3:three TYPED-BY-A", "b1:one", "b2:two"];
    expect(blockTexts(a.editor)).toEqual(expected);
    expect(blockTexts(b.editor)).toEqual(expected);
    expect(serverTexts(room.server)).toEqual(expected);
    expect(caretBlock(a)).toBe("b3");
    expect(told).toEqual([]);
  });

  it("a server move while A is offline: the moved copy is a copy, so A's text goes into it at the re-join", async () => {
    room = await openRoom(pageDoc(p("b1", "one"), p("b2", "two"), p("b3", "three")));
    const [a] = room.people as [Person, Person];
    room.drop(a);
    typeAtEndOf(a, "three", " TYPED-OFFLINE");
    serverWrite(room, { op: "move", blockId: "b3", toIndex: 0 }, null);
    room.rejoin(a);
    settle(room);
    expect(blockTexts(a.editor)).toEqual(["b3:three TYPED-OFFLINE", "b1:one", "b2:two"]);
    expect(serverTexts(room.server)).toEqual(["b3:three TYPED-OFFLINE", "b1:one", "b2:two"]);
  });
});

/**
 * T084, fourth round (UAT re-walk, finding R3): the "not saved" message quoted whole blocks. The paragraph on UAT
 * was stored as one text holding newlines (seeded content, an API write). The first key typed into such a paragraph
 * makes the browser read the paragraph again from the screen, and the editor then writes every line after the
 * first as new text with line breaks between: in the shared document those lines are this person's own, not sent
 * yet, and every one of them was quoted as text they had typed. What the block already held is not theirs to lose.
 */
describe("T084 round 4: what is told as not saved is only what the person typed and was not sent", () => {
  /** A paragraph whose lines are separated by line breaks, as a pasted table in plain text is. */
  function lines(id: string, ...texts: string[]): DocNode {
    const content: DocNode[] = [];
    texts.forEach((text, i) => {
      if (i > 0) content.push({ type: "hardBreak" });
      content.push({ type: "text", text });
    });
    return { type: "paragraph", attrs: { blockId: id }, content };
  }

  /** The caret at the end of the line `line` of the block whose text contains it. */
  function caretAfter(person: Person, line: string): void {
    let at = -1;
    person.editor.state.doc.descendants((node, pos) => {
      if (node.isText && node.text === line) at = pos + node.nodeSize;
      return true;
    });
    if (at < 0) throw new Error(`no line ${line}`);
    act(() => {
      person.editor.commands.setTextSelection(at);
    });
  }

  it("a paragraph of several lines with line breaks: only the words typed since the last save are quoted", async () => {
    room = await openRoom(pageDoc(p("b1", "one"), lines("b2", "| P0 | down |", "| P1 | broken |", "| P2 | minor |"), p("b3", "three")));
    const [a] = room.people as [Person, Person];
    const told = lostOf(a);
    caretAfter(a, "| P1 | broken |");
    act(() => typeText(a.editor, " Kb0x"));
    settle(room); // stored
    act(() => typeText(a.editor, " Kb1x Kb2x"));
    serverWrite(room, { op: "replace", blockId: "b2", block: para("b2", "REPLACEDBYTOOL bravo") }, ["b2"]);
    expect(told).toEqual([{ texts: [" Kb1x Kb2x"], kind: "replaced" }]);
  });

  it("a paragraph stored as one text with newlines: the lines the editor rewrote with the first key are not quoted, the typed words are", async () => {
    const stored = "| Sev | Definition |\n| P0 | down |\n| P1 | broken |\n| P2 | minor |";
    room = await openRoom(pageDoc(p("b1", "one"), p("b2", stored), p("b3", "three")));
    const [a, b] = room.people as [Person, Person];
    const told = lostOf(a);
    // What the browser's first key does to such a paragraph: everything from the first newline on is written again,
    // as lines with breaks between, with the typed words in their place (after the P1 line).
    const firstKey = (typed: string) =>
      act(() => {
        const { state, view } = a.editor;
        let start = -1;
        let end = -1;
        state.doc.descendants((node, pos) => {
          if (node.isTextblock && node.attrs.blockId === "b2") {
            start = pos + 1 + stored.indexOf("\n");
            end = pos + node.nodeSize - 1;
          }
          return true;
        });
        const text = (value: string) => state.schema.text(value);
        const br = () => state.schema.nodes["hardBreak"]!.create();
        view.dispatch(state.tr.replaceWith(start, end, [br(), text("| P0 | down |"), br(), text(`| P1 | broken |${typed}`), br(), text("| P2 | minor |")]));
      });
    firstKey(" Kb0x Kb1x");
    expect(blockTexts(a.editor)[1]).toBe("b2:| Sev | Definition || P0 | down || P1 | broken | Kb0x Kb1x| P2 | minor |");
    // Not delivered: all of it is still in A's queue when the tool replaces the block.
    serverWrite(room, { op: "replace", blockId: "b2", block: para("b2", "REPLACEDBYTOOL bravo") }, ["b2"]);
    expect(told).toEqual([{ texts: [" Kb0x Kb1x"], kind: "replaced" }]);
    settle(room);
    const expected = ["b1:one", "b2:REPLACEDBYTOOL bravo", "b3:three"];
    expect(blockTexts(a.editor)).toEqual(expected);
    expect(blockTexts(b.editor)).toEqual(expected);
  });

  /** The caret at the very start of the block whose text is `match`. */
  function caretAtStartOf(person: Person, match: string): void {
    let at = -1;
    person.editor.state.doc.descendants((node, pos) => {
      if (at < 0 && node.isTextblock && node.textContent === match) at = pos + 1;
      return true;
    });
    if (at < 0) throw new Error(`no block ${match}`);
    act(() => {
      person.editor.commands.setTextSelection(at);
    });
  }

  it("review round 1, M2: typed words that repeat what the block already says next to them are still quoted", async () => {
    room = await openRoom(pageDoc(p("b1", "one"), p("b2", "the cat"), p("b3", "three")));
    const [a] = room.people as [Person, Person];
    const told = lostOf(a);
    caretAtStartOf(a, "the cat");
    act(() => typeText(a.editor, "the "));
    expect(blockTexts(a.editor)[1]).toBe("b2:the the cat");
    serverWrite(room, { op: "replace", blockId: "b2", block: para("b2", "REPLACEDBYTOOL") }, ["b2"]);
    // Four characters were added. Which four of "the the" the shared document holds as this person's is the editor's
    // reading of each key (a typed character equal to the one after it is written after it): "he t". They are told
    // with the rest of the words they are in (review round 2, N2), so nothing typed is missing from the quote;
    // before the first fix it was lined up with the block's own "the " and less than the word was told.
    expect(told).toEqual([{ texts: ["the the"], kind: "replaced" }]);
  });

  it("review round 1, M2: the same at the end; a word typed over itself is told too (review round 2: never less than what was typed)", async () => {
    room = await openRoom(pageDoc(p("b1", "one"), p("b2", "the cat sat"), p("b3", "three")));
    const [a] = room.people as [Person, Person];
    const told = lostOf(a);
    typeAtEndOf(a, "the cat sat", " sat");
    // "cat" selected and typed again, then one new word: only the new words are this person's loss.
    let from = -1;
    a.editor.state.doc.descendants((node, pos) => {
      if (node.isTextblock && node.textContent === "the cat sat sat") from = pos + 1 + "the ".length;
      return true;
    });
    act(() => {
      a.editor.commands.setTextSelection({ from, to: from + 3 });
      typeText(a.editor, "cat big");
    });
    expect(blockTexts(a.editor)[1]).toBe("b2:the cat big sat sat");
    serverWrite(room, { op: "replace", blockId: "b2", block: para("b2", "REPLACEDBYTOOL") }, ["b2"]);
    expect(told).toHaveLength(1);
    expect(told[0]!.kind).toBe("replaced");
    // Everything typed since the last save: "cat big" over the selected word, and " sat" at the end.
    const quoted = told[0]!.texts.join("");
    expect(quoted).toContain("cat big");
    expect(quoted).toContain("sat");
    expect(quoted.replace(/cat big|sat|\s/g, "")).toBe("");
  });

  // ─── Review round 2, N2: a quote never leaves out anything the person typed ──────────────────────────────────

  /** Selects `part` of the block whose text is `whole` (its first occurrence). */
  function select(person: Person, whole: string, part: string): void {
    let from = -1;
    person.editor.state.doc.descendants((node, pos) => {
      if (from < 0 && node.isTextblock && node.textContent === whole) from = pos + 1 + whole.indexOf(part);
      return true;
    });
    if (from < 0 || !whole.includes(part)) throw new Error(`no ${part} in ${whole}`);
    act(() => {
      person.editor.commands.setTextSelection({ from, to: from + part.length });
    });
  }

  /** What A is told was not saved when the server replaces b2 after `edit`, as one string. */
  async function quoteAfter(stored: string, edit: (a: Person) => void): Promise<string> {
    room = await openRoom(pageDoc(p("b1", "one"), p("b2", stored), p("b3", "three")));
    const [a] = room.people as [Person, Person];
    const told = lostOf(a);
    edit(a);
    serverWrite(room, { op: "replace", blockId: "b2", block: para("b2", "REPLACEDBYTOOL") }, ["b2"]);
    expect(told.map((entry) => entry.kind)).toEqual(["replaced"]);
    const quote = told[0]!.texts.join("");
    room.unmount();
    room = null;
    cleanup();
    return quote;
  }

  /**
   * What a quote is compared by. The words must be exact. A space at either end is not counted: the editor keeps the
   * old space where the first key typed over a selection is a space, and writes a space typed next to another on its
   * other side, so the quote can have that one space less or at the other end; the message trims its ends anyway.
   */
  const words = (text: string): string => text.trim();

  const TYPED_OVER: Array<{ stored: string; selected: string; typed: string }> = [
    { stored: "Status: We shipped the fix on Thursday. More below.", selected: " We shipped the fix on Thursday.", typed: " We ship on Friday." },
    { stored: "The review was hard and went on for hours.", selected: "The review was hard and went on for hours.", typed: "The review went well." },
    { stored: "We decided to launch next week, with the plan as it is.", selected: "We decided to launch next week, with the plan as it is.", typed: "We decided to postpone the launch until next month." },
    { stored: "الحالة: أرسلنا الإصلاح يوم الخميس. المزيد أدناه.", selected: " أرسلنا الإصلاح يوم الخميس.", typed: " سنرسل يوم الجمعة." },
    { stored: "كانت المراجعة صعبة واستمرت ساعات.", selected: "كانت المراجعة صعبة واستمرت ساعات.", typed: "كانت المراجعة جيدة." },
  ];

  for (const { stored, selected, typed } of TYPED_OVER) {
    it(`review round 2, N2: typed over a selection, every typed character is quoted: ${typed}`, async () => {
      const quote = await quoteAfter(stored, (a) => {
        select(a, stored, selected);
        act(() => typeText(a.editor, typed));
      });
      expect(words(quote)).toBe(words(typed));
    });

    it(`review round 2, N2: deleted, then typed: ${typed}`, async () => {
      const quote = await quoteAfter(stored, (a) => {
        select(a, stored, selected);
        act(() => {
          a.editor.commands.deleteSelection();
        });
        act(() => typeText(a.editor, typed));
      });
      expect(words(quote)).toBe(words(typed));
    });
  }

  it("review round 2, N2: old text removed elsewhere in the block does not take letters out of what was typed", async () => {
    const stored = "First sentence stays. Second sentence goes away. Third stays.";
    const typed = " We ship on Friday.";
    const quote = await quoteAfter(stored, (a) => {
      select(a, stored, " Second sentence goes away.");
      act(() => {
        a.editor.commands.deleteSelection();
      });
      typeAtEndOf(a, "First sentence stays. Third stays.", typed);
    });
    expect(words(quote)).toBe(words(typed));
  });
});
