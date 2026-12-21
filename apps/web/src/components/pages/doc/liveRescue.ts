/**
 * The author keeps what they typed (spec 079, Phase 7 fix round 1, C1, step 2).
 *
 * Another person's move deletes a block's element and inserts a clone of it as
 * they had it; so does a change of structure written as a new element (a list
 * item indented or outdented, a block wrapped in a toggle or in columns, a
 * toggle unwrapped). Text this person typed into the element meanwhile, which
 * the other person had not received, goes with the deleted element. When a
 * transaction from the room deletes text this client wrote, the elements
 * deleted above that text are looked at from the outermost in, and the first
 * that reappears in the same transaction is where the text goes: an element
 * with its `blockId` inserted then, or, without one (only top-level blocks
 * carry an id: a list item, its paragraph, a table row or cell, a toggle's
 * body never do), an element of the same kind inserted then, anywhere in the
 * page, that is a copy of it (the same shape, its text less some of this
 * client's characters). This client puts its text into the reappeared element
 * at the same place, as a local change of its own (fix round 2, N2). A block
 * that was empty for the other person has no text element in their copy: a
 * missing text element counts as empty text, one is made to hold the text,
 * and copies of the same kind are matched in page order, so of two empty
 * list items the text goes back into the one it was typed in (fix round 3,
 * N3).
 *
 * Never for this person's own changes or undo (only transactions from the
 * room), never for an element that was really deleted (nothing reappears), and
 * never twice: the text of the deleted element is lined up with the text of
 * the one that reappeared, character by character, and only this client's
 * characters with no counterpart are put back. The other person's copy may
 * hold part of what this person typed (they had received it): that part is
 * not added again. It reaches inside the moved element to any depth (the text
 * of a toggle's body, a table's cells).
 *
 * Text that went with an element that was really deleted (nothing reappears)
 * stays deleted, but its author is told (T104): `lost` names the characters
 * of this client from which on such text counts (those not stored yet: the
 * other person cannot have seen them), and gets that text, one string per
 * text element, in page order. Nothing the person typed is left out of it;
 * lines the editor itself wrote again are (`addedSince`, `LostText.clean`;
 * T084, fourth round and its review rounds).
 *
 * A block the server replaced (an assistant tool or a REST write putting other
 * content into it, its type changed) comes back with the same `blockId` too,
 * but it is not a move: it holds the replacing content only (T084, item 2).
 * The room names those ids with the update (`RescueContext.replaced`); at a
 * join, where no such list exists, an element that came back with its id
 * counts as moved only when it is a copy of the one that went. This client's
 * text that was not stored yet is told as `replaced`; text that was stored is
 * in the version the server took before it replaced the block.
 */
import * as Y from "yjs";

type Segment = { text: string; attrs: Record<string, unknown>; own: boolean };

/** The shared types a page document is made of. */
type YNode = Y.XmlElement | Y.XmlText | Y.XmlFragment;

function asNode(value: unknown): YNode | null {
  return value instanceof Y.XmlElement || value instanceof Y.XmlText || value instanceof Y.XmlFragment ? value : null;
}

type Visibility = (item: Y.Item) => boolean;

function createdBefore(item: Y.Item, tr: Y.Transaction): boolean {
  return item.id.clock < (tr.beforeState.get(item.id.client) ?? 0);
}

function insertedNow(item: Y.Item | null, tr: Y.Transaction): boolean {
  return item !== null && !createdBefore(item, tr);
}

/** Whether the item was there just before the transaction. */
function visibleBefore(tr: Y.Transaction): Visibility {
  return (item) => createdBefore(item, tr) && (!item.deleted || Y.isDeleted(tr.deleteSet, item.id));
}

const visibleNow: Visibility = (item) => !item.deleted;

function children(type: YNode, visible: Visibility): Y.Item[] {
  const out: Y.Item[] = [];
  for (let item = type._start; item !== null; item = item.right) if (item.countable && visible(item)) out.push(item);
  return out;
}

function typeOf(item: Y.Item): YNode | null {
  return item.content instanceof Y.ContentType ? asNode(item.content.type) : null;
}

/** An attribute of an element as it was set, also on an element deleted in this transaction. */
function attributeOf(element: Y.XmlElement, key: string): unknown {
  const item = element._map.get(key);
  if (item === undefined) return undefined;
  const content = item.content.getContent();
  return content[content.length - 1];
}

/**
 * The text of an XmlText as segments, with their formatting, as seen by `visible`. `seen`: this client's characters
 * with a clock below it count as others' (at a join: the server had them, so whoever changed the block had them too,
 * and their absence from it is a deletion, not a copy that missed them; review round 2).
 */
function segmentsOf(text: Y.XmlText, visible: Visibility, own: Set<Y.Item>, seen = 0): Segment[] {
  const segments: Segment[] = [];
  const attrs: Record<string, unknown> = {};
  for (let item = text._start; item !== null; item = item.right) {
    if (!visible(item)) continue;
    const content = item.content;
    if (content instanceof Y.ContentFormat) {
      if (content.value === null) delete attrs[content.key];
      else attrs[content.key] = content.value;
    } else if (content instanceof Y.ContentString) {
      const mine = own.has(item);
      const split = mine ? Math.min(content.str.length, Math.max(0, seen - item.id.clock)) : 0;
      if (split > 0) segments.push({ text: content.str.slice(0, split), attrs: { ...attrs }, own: false });
      if (split < content.str.length) segments.push({ text: content.str.slice(split), attrs: { ...attrs }, own: mine });
    } else if (item.countable) {
      // An embed: one place, never carried.
      segments.push({ text: "￼", attrs: {}, own: false });
    }
  }
  return segments;
}

/**
 * This client's characters of `text` from clock `from` on, as they were before the transaction. Counted per
 * character, not per item: Yjs merges a run typed in several steps into one item, whose first clock may be older
 * than `from` while its end is not (T084: stored text and the text typed after it share an item).
 */
function ownTextSince(text: Y.XmlText, visible: Visibility, own: Set<Y.Item>, from: number): string {
  let out = "";
  for (let item = text._start; item !== null; item = item.right) {
    if (!visible(item) || !own.has(item) || !(item.content instanceof Y.ContentString)) continue;
    out += item.content.str.slice(Math.max(0, from - item.id.clock));
  }
  return out;
}

/**
 * One place of a block's text: a character of a text element, or a boundary (a line break, an element inside it).
 * `item` is the item that holds it, `offset` the character's place in that item.
 */
type Place = { char: string; text: Y.XmlText | null; item: Y.Item; offset: number };

/**
 * The text of a block, place by place, as `visible` sees it: the characters of every text element in it, in order,
 * with one boundary for each line break or element between them. A paragraph stored as one text with newlines and
 * the same paragraph as lines with breaks between give the same places.
 */
function placesOf(node: YNode, visible: Visibility, out: Place[] = []): Place[] {
  if (node instanceof Y.XmlText) {
    for (let item = node._start; item !== null; item = item.right) {
      if (!visible(item)) continue;
      if (item.content instanceof Y.ContentString) {
        const str = item.content.str;
        for (let k = 0; k < str.length; k++) out.push({ char: str[k]!, text: node, item, offset: k });
      } else if (item.countable) out.push({ char: "\n", text: null, item, offset: 0 });
    }
    return out;
  }
  for (const item of children(node, visible)) {
    const child = typeOf(item);
    if (!(child instanceof Y.XmlText)) out.push({ char: "\n", text: null, item, offset: 0 });
    if (child !== null) placesOf(child, visible, out);
  }
  return out;
}

/** The top-level block `blockId` of a document, or null. */
function blockOf(doc: Y.Doc, blockId: string): Y.XmlElement | null {
  for (const node of doc.getXmlFragment("default").toArray()) {
    if (node instanceof Y.XmlElement && node.getAttribute("blockId") === blockId) return node;
  }
  return null;
}

/**
 * For each text element of `block` (as it was before the transaction), this client's characters from clock `from`
 * on, less what only writes again what the block held in `clean`, the document as it was the last time nothing of
 * this client was unsent. With no such block in `clean` (it was made since), every such character counts.
 *
 * The rule (review round 2 of T084's fourth round, N2): a quote never leaves out anything the person typed; being
 * tidy comes second. So nothing is taken out letter by letter. Earlier forms lined the typed text up with the text
 * that had been removed from the block, character by character, and dropped every typed letter that happened to
 * occur in it in order: " We ship on Friday." typed over a sentence was told as " W ship on Fida.".
 *
 * One thing is taken out, because it is not typing at all: lines the editor wrote again. The first key typed into a
 * paragraph stored as one text with newlines makes the editor write every line after the first as new text with
 * line breaks between; in the shared document those lines are then this client's own, and the fourth round's UAT
 * walk saw them all quoted as text the person had typed. That case is recognised narrowly:
 * - what the person did not write since `from` is lined up with the block as it was, which leaves the old text that
 *   is no longer there (removed, or written again);
 * - that removed text must cross a line break (a rewrite of lines does; a word typed over another does not), and
 *   must stand whole in what this client wrote: its start at the start, its end at the end, nothing of it missing.
 * Then only what lies between that start and that end is told. In every other case all of it is: typed over a
 * selection, typed after a deletion, a word typed over itself, and a rewrite in which the person typed in two
 * places (the lines between are then quoted with the typing, untidy and complete).
 *
 * And one thing is put in: the rest of a word. The shared document does not always hold a typed character as this
 * client's: a first key typed over a selection that begins with the same character keeps the old one ("The review
 * went well." typed over a sentence beginning with "T" is held as "he review went well."), and a character typed
 * next to an equal one is written on its other side. So where the told text begins or ends inside a word, the
 * letters of that word next to it are told with it (up to `WORD_REACH` of them), and so are the spaces standing
 * between two told stretches: the quote may hold a few characters the person did not type, and never lacks one they
 * did for this reason. What can still differ is a space at the very start or end of what they typed.
 */
function addedSince(block: Y.XmlElement, visible: Visibility, mine: number, from: number, clean: Y.Doc | null): Map<Y.XmlText, string> {
  const places = placesOf(block, visible);
  const fresh = (place: Place): boolean => place.item.id.client === mine && place.item.id.clock + place.offset >= from;
  const written = places.filter(fresh);
  const id = blockIdOf(block);
  const before = clean === null || id === null ? null : blockOf(clean, id);
  let start = 0;
  let end = written.length;
  if (before !== null) {
    const was = placesOf(before, visibleNow).map((place) => place.char);
    const kept = new Set(alignment(places.filter((place) => !fresh(place)).map((place) => place.char).join(""), was.join("")).filter((at) => at >= 0));
    const removed = was.filter((_char, at) => !kept.has(at));
    if (removed.includes("\n")) {
      let head = 0;
      while (head < removed.length && head < written.length && written[head]!.char === removed[head]) head += 1;
      let tail = 0;
      while (tail < removed.length - head && tail < written.length - head && written[written.length - 1 - tail]!.char === removed[removed.length - 1 - tail]) tail += 1;
      if (head + tail === removed.length) {
        start = head;
        end = written.length - tail;
      }
    }
  }
  const told = new Set<Place>(written.slice(start, end));
  // The rest of the word at each end of a run of told text.
  const inWord = (place: Place | undefined): place is Place => place !== undefined && place.text !== null && !/\s/.test(place.char);
  for (const step of [-1, 1]) {
    for (let i = 0; i < places.length; i++) {
      const place = places[i]!;
      if (!told.has(place) || !inWord(place)) continue;
      const neighbour = places[i + step];
      if (neighbour === undefined || told.has(neighbour)) continue;
      for (let j = i + step, reach = 0; reach < WORD_REACH && inWord(places[j]) && !told.has(places[j]!) && places[j]!.text === place.text; j += step, reach++) told.add(places[j]!);
    }
  }
  // And the spaces between two told stretches of one text: a space typed next to another is held on its other side,
  // so the one standing between the person's words may be the old one ("We" and "ship on Friday." with an old
  // space between them).
  for (let i = 0; i < places.length; i++) {
    if (!told.has(places[i]!)) continue;
    let j = i + 1;
    while (j < places.length && !told.has(places[j]!) && places[j]!.text === places[i]!.text && /\s/.test(places[j]!.char)) j += 1;
    if (j > i + 1 && j < places.length && told.has(places[j]!) && places[j]!.text === places[i]!.text) for (let k = i + 1; k < j; k++) told.add(places[k]!);
  }
  const added = new Map<Y.XmlText, string>();
  for (const place of places) {
    if (place.text !== null && told.has(place)) added.set(place.text, (added.get(place.text) ?? "") + place.char);
  }
  return added;
}

/** How many letters of a word are told with the told text that begins or ends inside it. */
const WORD_REACH = 48;

/** The visible text of an XmlText, one character per place (an embed is one place). */
function textOf(text: Y.XmlText, visible: Visibility): string {
  return segmentsOf(text, visible, new Set())
    .map((segment) => segment.text)
    .join("");
}

/** Above this many cells the middle of two texts is not lined up: nothing there counts as the same. */
const ALIGN_CELLS = 4_000_000;

/**
 * For each character of `from`, the index of the same character in `to`, or
 * -1: a longest common subsequence of the two, after their common start and
 * end.
 */
function alignment(from: string, to: string): number[] {
  const place = new Array<number>(from.length).fill(-1);
  let start = 0;
  while (start < from.length && start < to.length && from[start] === to[start]) {
    place[start] = start;
    start += 1;
  }
  let end = 0;
  while (end < from.length - start && end < to.length - start && from[from.length - 1 - end] === to[to.length - 1 - end]) {
    place[from.length - 1 - end] = to.length - 1 - end;
    end += 1;
  }
  const n = from.length - start - end;
  const m = to.length - start - end;
  if (n === 0 || m === 0 || (n + 1) * (m + 1) > ALIGN_CELLS) return place;
  // lengths[i][j]: the longest common subsequence of from[start+i..] and to[start+j..].
  const width = m + 1;
  const lengths = new Uint32Array((n + 1) * width);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lengths[i * width + j] =
        from[start + i] === to[start + j]
          ? lengths[(i + 1) * width + j + 1]! + 1
          : Math.max(lengths[(i + 1) * width + j]!, lengths[i * width + j + 1]!);
    }
  }
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (from[start + i] === to[start + j]) {
      place[start + i] = start + j;
      i += 1;
      j += 1;
    } else if (lengths[(i + 1) * width + j]! >= lengths[i * width + j + 1]!) i += 1;
    else j += 1;
  }
  return place;
}

/**
 * Whether `candidate`, inserted in this transaction, is a copy of `gone` as
 * another person had it: the same kinds of element in the same shape, and in
 * each text the same characters, except that some of this client's may be
 * missing.
 */
function copyOf(gone: YNode, candidate: YNode, before: Visibility, own: Set<Y.Item>, seen = 0): boolean {
  if (gone instanceof Y.XmlElement && candidate instanceof Y.XmlElement && gone.nodeName !== candidate.nodeName) return false;
  return contentCopyOf(gone, candidate, before, own, seen);
}

/** `copyOf` without comparing the kinds of the two elements themselves (their children's kinds still count). */
function contentCopyOf(gone: YNode, candidate: YNode, before: Visibility, own: Set<Y.Item>, seen = 0): boolean {
  if (gone instanceof Y.XmlText || candidate instanceof Y.XmlText) {
    if (!(gone instanceof Y.XmlText) || !(candidate instanceof Y.XmlText)) return false;
    const segments = segmentsOf(gone, before, own, seen);
    const target = textOf(candidate, visibleNow);
    const place = alignment(segments.map((segment) => segment.text).join(""), target);
    let matched = 0;
    let offset = 0;
    for (const segment of segments) {
      for (let k = 0; k < segment.text.length; k++) {
        if (place[offset + k]! >= 0) matched += 1;
        else if (!segment.own) return false;
      }
      offset += segment.text.length;
    }
    return matched === target.length;
  }
  if ((gone instanceof Y.XmlElement) !== (candidate instanceof Y.XmlElement)) return false;
  const was = children(gone, before).map(typeOf);
  const now = children(candidate, visibleNow).map(typeOf);
  // A text element that held only this client's characters may be missing from the copy (the block was empty
  // for the other person, N3); an empty one in the copy is no text either.
  const ownOnly = (node: YNode | null | undefined) => node instanceof Y.XmlText && segmentsOf(node, before, own, seen).every((segment) => segment.own);
  const empty = (node: YNode | null | undefined) => node instanceof Y.XmlText && textOf(node, visibleNow) === "";
  let i = 0;
  let j = 0;
  while (i < was.length || j < now.length) {
    const a = was[i];
    const b = now[j];
    if (a !== undefined && b !== undefined && a !== null && b !== null && copyOf(a, b, before, own, seen)) {
      i += 1;
      j += 1;
    } else if (ownOnly(a) && !(b instanceof Y.XmlText)) i += 1;
    else if (empty(b) && !(a instanceof Y.XmlText)) j += 1;
    else return false;
  }
  return true;
}

/** The elements above `item` deleted in this transaction, the outermost first. */
function deletedAncestorsOf(item: Y.Item, tr: Y.Transaction): Y.XmlElement[] {
  const found: Y.XmlElement[] = [];
  let parent = asNode(item.parent);
  while (parent !== null) {
    const holder: Y.Item | null = parent._item;
    if (holder === null) break;
    if (parent instanceof Y.XmlElement && holder.deleted && Y.isDeleted(tr.deleteSet, holder.id) && createdBefore(holder, tr)) found.unshift(parent);
    parent = asNode(holder.parent);
  }
  return found;
}

/** Child indices from the page down to `type`, counting what was there before the transaction. */
function pageOrderOf(type: YNode, visible: Visibility): number[] {
  const path: number[] = [];
  let current: YNode = type;
  for (;;) {
    const holder = current._item;
    const parent = holder === null ? null : asNode(holder.parent);
    if (holder === null || parent === null) return path;
    path.unshift(children(parent, visible).indexOf(holder));
    current = parent;
  }
}

function compareOrder(a: number[], b: number[]): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) if (a[i] !== b[i]) return a[i]! - b[i]!;
  return a.length - b.length;
}

/** Child indices from `top` down to `type`, counting what was there before the transaction. */
function pathFrom(top: Y.XmlElement, type: YNode, visible: Visibility): number[] | null {
  const path: number[] = [];
  let current: YNode = type;
  while (current !== top) {
    const holder = current._item;
    const parent = holder === null ? null : asNode(holder.parent);
    if (holder === null || parent === null) return null;
    const index = children(parent, visible).indexOf(holder);
    if (index < 0) return null;
    path.unshift(index);
    current = parent;
  }
  return path;
}

function follow(top: Y.XmlElement, path: number[]): YNode | null {
  let current: YNode = top;
  for (const index of path) {
    const item: Y.Item | undefined = children(current, visibleNow)[index];
    const child: YNode | null = item === undefined ? null : typeOf(item);
    if (child === null) return null;
    current = child;
  }
  return current;
}

/** The elements inserted in this transaction, in document order. */
function insertedElements(doc: Y.Doc, tr: Y.Transaction): Y.XmlElement[] {
  const out: Y.XmlElement[] = [];
  for (const node of doc.getXmlFragment("default").createTreeWalker((candidate) => candidate instanceof Y.XmlElement)) {
    if (node instanceof Y.XmlElement && insertedNow(node._item, tr)) out.push(node);
  }
  return out;
}

/** The elements deleted in this transaction, in the order the page had them. */
function deletedElements(doc: Y.Doc, tr: Y.Transaction): Y.XmlElement[] {
  const before = visibleBefore(tr);
  const out: Y.XmlElement[] = [];
  const walk = (type: YNode) => {
    for (const item of children(type, before)) {
      const child = typeOf(item);
      if (child === null || child instanceof Y.XmlText) continue;
      if (child instanceof Y.XmlElement && item.deleted && Y.isDeleted(tr.deleteSet, item.id)) out.push(child);
      walk(child);
    }
  };
  walk(doc.getXmlFragment("default"));
  return out;
}

function blockIdOf(element: Y.XmlElement): string | null {
  const id = attributeOf(element, "blockId");
  return typeof id === "string" && id !== "" ? id : null;
}

type Insert = { text: Y.XmlText; at: number; value: string; attrs: Record<string, unknown> };

/**
 * Where this client's text of `from` goes in `to`: each run of this client's
 * characters that has no counterpart in `to` goes after the last character
 * before it that has one. Characters of others with no counterpart were
 * deleted by them and stay deleted.
 */
function insertsFor(from: Y.XmlText, to: Y.XmlText, before: Visibility, own: Set<Y.Item>): Insert[] {
  const segments = segmentsOf(from, before, own);
  if (!segments.some((segment) => segment.own)) return [];
  const place = alignment(segments.map((segment) => segment.text).join(""), textOf(to, visibleNow));
  const inserts: Insert[] = [];
  let added = 0;
  let after = 0;
  let offset = 0;
  for (const segment of segments) {
    let run = "";
    let runAt = 0;
    const flush = () => {
      if (run === "") return;
      inserts.push({ text: to, at: runAt + added, value: run, attrs: segment.attrs });
      added += run.length;
      run = "";
    };
    for (let k = 0; k < segment.text.length; k++) {
      const at = place[offset + k]!;
      if (at >= 0) {
        flush();
        after = at + 1;
      } else if (segment.own) {
        if (run === "") runAt = after;
        run += segment.text[k];
      } else flush();
    }
    flush();
    offset += segment.text.length;
  }
  return inserts;
}

/** This client's text items still in `element`, or null when anything else is left in it. */
function onlyOwnLeft(element: Y.XmlElement, mine: number): Set<Y.Item> | null {
  const found = new Set<Y.Item>();
  const walk = (type: YNode): boolean => {
    for (const item of children(type, visibleNow)) {
      if (item.content instanceof Y.ContentString) {
        if (item.id.client !== mine) return false;
        found.add(item);
        continue;
      }
      const child = typeOf(item);
      if (child === null || !walk(child)) return false;
    }
    return true;
  };
  return walk(element) ? found : null;
}

/**
 * Called after each transaction of the room's updates on this client's
 * document. Returns how many characters were put back. `writeOrigin` marks the
 * change that puts them back (this person's undo takes it); `cleanupOrigin`
 * marks the removal of an emptied element left behind (no undo step).
 *
 * Besides an element deleted with this client's text in it, there is the
 * element an undo leaves behind: y-prosemirror's undo does not delete a
 * paragraph another person typed into (its protected nodes); it deletes only
 * what the undoing person put there, its id included. When such a paragraph
 * holds nothing but this client's text and an element with its former id came
 * back in the same transaction (the other person undid their move), the text
 * goes into that element and the leftover paragraph is removed.
 */
/**
 * How the text went: with an element really deleted (`deleted`), or with one the server replaced by other content
 * under the same id (`replaced`, T084).
 */
export type LostKind = "deleted" | "replaced";

/** Where text of this client that went with a really deleted or replaced element is told (T104, T084). */
export type LostText = {
  /** The first clock of this client's characters that count: those before it were stored, and may have been seen. */
  from: number;
  /**
   * The document as it was the last time nothing of this client was unsent (an update): what a block held then is
   * not told, whoever's characters hold it now. Read only when something is told.
   */
  clean?: Uint8Array;
  /** Called once per kind, with that kind's texts. */
  report: (texts: string[], kind: LostKind) => void;
};

/**
 * What the room says about the transaction (T084, item 2). A server write that replaces a block (an assistant
 * tool's or a REST `replace`, a change of the block's type) deletes its element and inserts a new one with the
 * same `blockId`, exactly as a move does, so the id alone cannot tell them apart.
 * - `replaced`: the ids the server says it replaced in this transaction (`page:update`'s `replaced`). Their
 *   elements never take this client's text back, nor do the elements inside them.
 * - `copiesOnly`: no such list exists (the server's state applied at a join, after any number of writes): an
 *   element that came back with the same id counts only when it is a copy of the one that went (`copyOf`, its
 *   own kind aside, so a type change by a person still counts); otherwise it is taken as replaced.
 * - `seen` (with `copiesOnly`): this client's clock the server's state already covers. Those characters reached the
 *   server before the block came back under its id, so a write that re-created it had them: missing from it, they
 *   were deleted on purpose (a tool's edit that drops them), and the block is no copy, so it is taken as replaced
 *   (review round 2). Only for the id: a block restructured by a person (no id) is matched as before.
 */
export type RescueContext = { replaced?: ReadonlySet<string>; copiesOnly?: boolean; seen?: number };

export function rescueOwnText(doc: Y.Doc, tr: Y.Transaction, writeOrigin: unknown, cleanupOrigin: unknown, lost?: LostText, context: RescueContext = {}): number {
  const mine = doc.clientID;
  const seen = context.copiesOnly === true ? (context.seen ?? 0) : 0;
  const own = new Set<Y.Item>();
  const stripped = new Set<Y.XmlElement>();
  Y.iterateDeletedStructs(tr, tr.deleteSet, (struct) => {
    if (!(struct instanceof Y.Item)) return;
    if (struct.id.client === mine && struct.content instanceof Y.ContentString && createdBefore(struct, tr)) own.add(struct);
    const parent = struct.parent;
    if (struct.parentSub === "blockId" && parent instanceof Y.XmlElement && parent._item !== null && !parent._item.deleted) stripped.add(parent);
  });

  if (own.size === 0 && stripped.size === 0) return 0;
  const before = visibleBefore(tr);
  let inserted: Y.XmlElement[] | null = null;
  let deleted: Y.XmlElement[] | null = null;
  const withId = new Map<string, Y.XmlElement>();
  /** The copy of each deleted element without a reappearance by id, by kind: matched in page order (N3). */
  const copies = new Map<Y.XmlElement, Y.XmlElement | null>();
  const matchedKinds = new Set<string>();
  const copyFor = (gone: Y.XmlElement): Y.XmlElement | null => {
    if (!matchedKinds.has(gone.nodeName)) {
      matchedKinds.add(gone.nodeName);
      deleted ??= deletedElements(doc, tr);
      const peers = deleted.filter((element) => element.nodeName === gone.nodeName && !withId.has(blockIdOf(element) ?? ""));
      const reused = new Set(withId.values());
      const candidates = (inserted ?? []).filter((element) => element.nodeName === gone.nodeName && !reused.has(element));
      let from = 0;
      for (const peer of peers) {
        let match: Y.XmlElement | null = null;
        for (let k = from; k < candidates.length; k++) {
          if (copyOf(peer, candidates[k]!, before, own)) {
            match = candidates[k]!;
            from = k + 1;
            break;
          }
        }
        copies.set(peer, match);
      }
    }
    return copies.get(gone) ?? null;
  };
  const indexInserted = (): void => {
    if (inserted !== null) return;
    inserted = insertedElements(doc, tr);
    const deletedIds = new Set((deleted ??= deletedElements(doc, tr)).map(blockIdOf).filter((id): id is string => id !== null));
    for (const element of inserted) {
      const id = blockIdOf(element);
      if (id !== null && deletedIds.has(id) && !withId.has(id)) withId.set(id, element);
    }
  };
  /**
   * Whether `gone` was replaced, not moved (T084): the room named its id, or, with `copiesOnly`, the element that
   * came back with its id is not a copy of it.
   */
  const replacedNow = (gone: Y.XmlElement): boolean => {
    const id = blockIdOf(gone);
    if (id === null) return false;
    if (context.replaced?.has(id) === true) return true;
    if (context.copiesOnly !== true) return false;
    indexInserted();
    const same = withId.get(id);
    return same !== undefined && !contentCopyOf(gone, same, before, own, seen);
  };
  /**
   * The element that reappeared for `gone` in this transaction, or null: one
   * with its `blockId`, else one of the same kind that is a copy of it, the
   * deleted and the inserted ones of a kind matched in page order.
   */
  const resolve = (gone: Y.XmlElement): Y.XmlElement | null => {
    indexInserted();
    const id = blockIdOf(gone);
    const same = id === null ? undefined : withId.get(id);
    if (same !== undefined) return same;
    return copyFor(gone);
  };

  // Grouped by the element that went, then by the text inside it.
  const byElement = new Map<Y.XmlElement, Set<Y.XmlText>>();
  const add = (gone: Y.XmlElement, text: Y.XmlText) => {
    const texts = byElement.get(gone) ?? new Set<Y.XmlText>();
    texts.add(text);
    byElement.set(gone, texts);
  };
  const placed = new Set<Y.XmlText>();
  /**
   * Text elements whose block went for good, with this client's characters in them, by how the block went; with
   * the outermost element that went and has a block id (the page's block), if any.
   */
  const lostTexts: Record<LostKind, Array<{ text: Y.XmlText; block: Y.XmlElement | null }>> = { deleted: [], replaced: [] };
  for (const item of own) {
    const text = item.parent;
    if (!(text instanceof Y.XmlText) || placed.has(text)) continue;
    placed.add(text);
    const ancestors = deletedAncestorsOf(item, tr);
    let back = false;
    let replaced = false;
    for (const gone of ancestors) {
      // A replaced block takes nothing back, nor does anything inside it (outermost first).
      if (replacedNow(gone)) {
        replaced = true;
        break;
      }
      if (resolve(gone) === null) continue;
      add(gone, text);
      back = true;
      break;
    }
    if (!back && ancestors.length > 0) lostTexts[replaced ? "replaced" : "deleted"].push({ text, block: ancestors.find((gone) => blockIdOf(gone) !== null) ?? null });
  }
  if (lost !== undefined && lostTexts.deleted.length + lostTexts.replaced.length > 0) {
    // The document the blocks are compared with is built once, and only now that something went.
    let clean: Y.Doc | null = null;
    if (lost.clean !== undefined) {
      clean = new Y.Doc();
      Y.applyUpdate(clean, lost.clean);
    }
    const addedByBlock = new Map<Y.XmlElement, Map<Y.XmlText, string>>();
    const addedIn = (text: Y.XmlText, block: Y.XmlElement | null): string => {
      if (block === null) return ownTextSince(text, before, own, lost.from);
      let added = addedByBlock.get(block);
      if (added === undefined) {
        added = addedSince(block, before, mine, lost.from, clean);
        addedByBlock.set(block, added);
      }
      return added.get(text) ?? "";
    };
    for (const kind of ["deleted", "replaced"] as const) {
      const told = lostTexts[kind]
        .map((entry) => ({ ...entry, at: pageOrderOf(entry.text, before) }))
        .sort((x, y) => compareOrder(x.at, y.at))
        .map(({ text, block }) => addedIn(text, block))
        .filter((text) => text !== "");
      if (told.length > 0) lost.report(told, kind);
    }
    clean?.destroy();
  }
  const leftovers = new Set<Y.XmlElement>();
  for (const element of stripped) {
    if (element.getAttribute("blockId") !== undefined) continue;
    const left = onlyOwnLeft(element, mine);
    if (left === null || left.size === 0) continue;
    leftovers.add(element);
    for (const item of left) {
      own.add(item);
      if (item.parent instanceof Y.XmlText) add(element, item.parent);
    }
  }
  if (byElement.size === 0) return 0;

  const inserts: Insert[] = [];
  const emptied: Y.XmlElement[] = [];
  /** Text elements to make: the reappeared element has none where this client's text was (an empty block, N3). */
  const made = new Map<Y.XmlText, { holder: Y.XmlElement; index: number }>();
  const madeIn = new Map<Y.XmlElement, Y.XmlText>();
  for (const [gone, texts] of byElement) {
    const back = resolve(gone);
    if (back === null) continue;
    for (const text of texts) {
      const path = pathFrom(gone, text, before);
      let there = path === null ? null : follow(back, path);
      if (there === null && path !== null && path.length > 0) {
        const holder = follow(back, path.slice(0, -1));
        if (holder instanceof Y.XmlElement && !children(holder, visibleNow).some((item) => typeOf(item) instanceof Y.XmlText)) {
          let fresh = madeIn.get(holder);
          if (fresh === undefined) {
            fresh = new Y.XmlText();
            madeIn.set(holder, fresh);
            made.set(fresh, { holder, index: path[path.length - 1]! });
          }
          there = fresh;
        }
      }
      if (!(there instanceof Y.XmlText)) continue;
      inserts.push(...insertsFor(text, there, before, own));
    }
    if (leftovers.has(gone)) emptied.push(gone);
  }
  let count = 0;
  if (inserts.length > 0) {
    doc.transact(() => {
      const written = new Set(inserts.map((insert) => insert.text));
      for (const [text, { holder, index }] of made) if (written.has(text)) holder.insert(Math.min(index, holder.length), [text]);
      for (const insert of inserts) {
        insert.text.insert(Math.min(insert.at, insert.text.length), insert.value, insert.attrs);
        count += insert.value.length;
      }
    }, writeOrigin);
  }
  if (emptied.length > 0) {
    doc.transact(() => {
      for (const element of emptied) {
        const holder = element._item;
        const parent = holder === null ? null : asNode(holder.parent);
        if (holder === null || parent === null || parent instanceof Y.XmlText) continue;
        const index = children(parent, visibleNow).indexOf(holder);
        if (index >= 0) parent.delete(index, 1);
      }
    }, cleanupOrigin);
  }
  return count;
}
