import { Fragment } from "@tiptap/pm/model";
import type { ContentMatch, Mark as PmMark, MarkType, NodeType } from "@tiptap/pm/model";
import { isIslandBlockType } from "./block-kinds.js";
import { isLinkHref } from "./href.js";
import { pageDocSchema } from "./schema.js";
import type { DocNode } from "./types.js";

/**
 * Makes a document node something `pageDocSchema` accepts (Task 10 fix round 1).
 *
 * What the schema has is left exactly as it is. What it does not have:
 * - a mark type it does not know is dropped, its text kept; an attribute a mark
 *   does not define is dropped; marks that cannot stand together or that the
 *   parent does not allow are reduced to the set the schema keeps;
 * - an inline node it does not know is replaced by its text (dropped when it has
 *   none); a block node in inline content is replaced by its text too;
 * - a block node it does not know becomes a paragraph of its text; inline
 *   content found among blocks becomes a paragraph;
 * - a node (or paragraph) where the parent does not allow it is wrapped in what
 *   the parent needs (a list item, a table cell) when the siblings after it still
 *   fit, and otherwise its text joins the nearest text block beside it;
 * - an attribute a node does not define is dropped;
 * - a link mark whose href the conversion refuses (`isLinkHref`) is dropped, its
 *   text kept; the href is never rewritten;
 * - a nested island the conversion refuses (its `blockType` is not an island
 *   type, `isIslandBlockType`) is dropped like a node the schema does not know;
 * - a container left without what it needs gets the schema's filler.
 * Every such change calls `onChange`. Text is never lost: it moves, it is not dropped.
 *
 * Marks on an inline atom (a hard break, a mention) are removed without calling
 * `onChange`: the schema lets the node carry them but the live document does
 * not keep them, and they mean nothing on an atom (Task 10 fix round 3).
 *
 * **This file decides what is kept and what is reported. It does not decide how
 * anything is spelled** (Task 10 fix round 4): known attributes are copied as
 * they are, defaults are neither added nor removed, runs are not joined, marks
 * are not ordered. The normaliser passes the fitted node through the
 * conversion's own write form (`storedForm` in `stored-form.ts`) as its last
 * step, and that alone decides the stored spelling.
 */

type Rec = Record<string, unknown>;
type Mark = NonNullable<DocNode["marks"]>[number];

function isRec(value: unknown): value is Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDocNode(value: unknown): value is DocNode {
  return isRec(value) && typeof value.type === "string";
}

function nodeType(name: string): NodeType | undefined {
  return Object.hasOwn(pageDocSchema.nodes, name) ? pageDocSchema.nodes[name] : undefined;
}

function markType(name: string): MarkType | undefined {
  return Object.hasOwn(pageDocSchema.marks, name) ? pageDocSchema.marks[name] : undefined;
}

function specAttrs(spec: { attrs?: Record<string, unknown> | null }): readonly string[] {
  return spec.attrs ? Object.keys(spec.attrs) : [];
}

/** Every text character below a value, in order. */
export function textBelow(value: unknown): string {
  if (Array.isArray(value)) return value.map(textBelow).join("");
  if (!isRec(value)) return "";
  if (value.type === "text") return typeof value.text === "string" ? value.text : "";
  return textBelow(value.content);
}

/** `attrs` without the keys the type does not define; `undefined` stays `undefined`. */
function fitAttrs(attrs: unknown, known: readonly string[], onChange: () => void): Rec | undefined {
  if (attrs === undefined) return undefined;
  if (!isRec(attrs)) {
    if (attrs !== null) onChange();
    return undefined;
  }
  const out: Rec = {};
  for (const key of Object.keys(attrs)) {
    if (known.includes(key)) out[key] = attrs[key];
    else onChange();
  }
  return out;
}

/** The marks of a text (or inline node) as the schema keeps them under `parent`. */
function fitMarks(marks: unknown, parent: NodeType, onChange: () => void): Mark[] | undefined {
  if (marks === undefined) return undefined;
  if (!Array.isArray(marks)) {
    onChange();
    return undefined;
  }
  const known: Mark[] = [];
  for (const mark of marks) {
    const type = isRec(mark) && typeof mark.type === "string" ? markType(mark.type) : undefined;
    if (!type || !isRec(mark) || !parent.allowsMarkType(type)) {
      onChange();
      continue;
    }
    const out: Mark = { type: mark.type as string };
    if (mark.attrs !== undefined) {
      const attrs = fitAttrs(mark.attrs, specAttrs(type.spec), onChange);
      if (attrs && Object.keys(attrs).length > 0) out.attrs = attrs;
    }
    if (out.type === "link" && !isLinkHref(out.attrs?.href)) {
      // The conversion drops this link; dropping it here keeps the fitted row a fixed point.
      onChange();
      continue;
    }
    known.push(out);
  }
  // Marks that exclude each other, or repeat: the set the schema would keep.
  let set: readonly PmMark[] = [];
  for (const mark of known) set = pageDocSchema.markFromJSON(mark).addToSet(set);
  if (set.length !== known.length) {
    onChange();
    return set.length > 0 ? set.map((m) => m.toJSON() as Mark) : undefined;
  }
  return known.length > 0 ? known : undefined;
}

/** A known node with its attributes, marks and children fitted. */
function fitNode(node: DocNode, type: NodeType, parent: NodeType | null, onChange: () => void): DocNode {
  const out: DocNode = { ...node };
  const attrs = fitAttrs(node.attrs, specAttrs(type.spec), onChange);
  if (attrs === undefined || (Object.keys(attrs).length === 0 && isRec(node.attrs) && Object.keys(node.attrs).length > 0)) delete out.attrs;
  else out.attrs = attrs;
  if (node.marks !== undefined && type.isInline && !type.isText) {
    // An inline atom: marks the schema knows go without a report, anything else is reported.
    const marks: unknown[] = Array.isArray(node.marks) ? node.marks : [node.marks];
    if (marks.some((mark) => !(isRec(mark) && typeof mark.type === "string" && markType(mark.type)))) onChange();
    delete out.marks;
  } else if (node.marks !== undefined) {
    const marks = parent ? fitMarks(node.marks, parent, onChange) : undefined;
    if (!parent && node.marks !== undefined) onChange();
    if (marks) out.marks = marks;
    else delete out.marks;
  }
  if (node.content !== undefined) {
    if (type.isLeaf || type.isText) {
      if (!type.isText) {
        onChange();
        delete out.content;
      }
    } else {
      const children = fitChildren(Array.isArray(node.content) ? node.content : [node.content], type, onChange);
      if (children.length > 0) out.content = children;
      else delete out.content;
    }
  }
  return out;
}

/** A text node fitted under an inline-content parent, or null when it holds no text. */
function fitText(node: DocNode, parent: NodeType, onChange: () => void): DocNode | null {
  if (typeof node.text !== "string" || node.text === "") {
    onChange();
    return null;
  }
  const out: DocNode = { type: "text", text: node.text };
  const marks = fitMarks(node.marks, parent, onChange);
  if (marks) out.marks = marks;
  return out;
}

function fitInlineChildren(children: unknown[], parent: NodeType, onChange: () => void): DocNode[] {
  const out: DocNode[] = [];
  for (const child of children) {
    if (!isDocNode(child)) {
      if (child !== null && child !== undefined) onChange();
      continue;
    }
    if (child.type === "text") {
      const text = fitText(child, parent, onChange);
      if (text) out.push(text);
      continue;
    }
    const legacy = legacyMention(child);
    if (legacy) {
      // An older writer's mention: the same mention in the schema's shape (reported: the stored node changes).
      onChange();
      out.push(legacy);
      continue;
    }
    const type = nodeType(child.type);
    if (type && type.isInline && parent.contentMatch.matchType(type) !== null) {
      out.push(fitNode(child, type, parent, onChange));
      continue;
    }
    // Not an inline node this parent takes: its text stays, nothing else does.
    onChange();
    const text = textBelow(child);
    if (text !== "") out.push({ type: "text", text });
  }
  return out;
}

const MENTION_KINDS: ReadonlySet<string> = new Set(["page", "task", "user"]);

/**
 * A mention as older writers stored it: a `pageMention` node (`pageId` or `id`),
 * or a `mention` with `entityType`/`entityId` or `pageId`. The schema's
 * `mention {kind, id, label}` for it, or null when it is not one of those or
 * names no kind and id.
 */
function legacyMention(node: DocNode): DocNode | null {
  const attrs = isRec(node.attrs) ? node.attrs : {};
  const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : undefined);
  let kind: string | undefined;
  let id: string | undefined;
  if (node.type === "pageMention") {
    kind = "page";
    id = text(attrs.pageId) ?? text(attrs.id);
  } else if (node.type === "mention" && (attrs.entityType !== undefined || attrs.entityId !== undefined || attrs.pageId !== undefined)) {
    const entityType = text(attrs.entityType);
    kind = entityType !== undefined ? entityType : attrs.pageId !== undefined ? "page" : undefined;
    id = text(attrs.entityId) ?? text(attrs.pageId);
  } else {
    return null;
  }
  if (kind === undefined || !MENTION_KINDS.has(kind) || id === undefined) return null;
  return { type: "mention", attrs: { kind, id, label: typeof attrs.label === "string" ? attrs.label : null } };
}

/** The deepest last (or first) inline-content node below `node`, by reference. */
function textHolder(node: DocNode, last: boolean): DocNode | null {
  const type = nodeType(node.type);
  if (type?.inlineContent) return node;
  if (!Array.isArray(node.content)) return null;
  const children = last ? node.content.slice().reverse() : node.content;
  for (const child of children) {
    if (!isDocNode(child)) continue;
    const found = textHolder(child, last);
    if (found) return found;
  }
  return null;
}

/**
 * Appends `text` at the very end of `node`, in document order: into its last
 * text block, or as a paragraph at the end of the deepest last container that
 * takes one there. False when there is no such place.
 */
function appendText(node: DocNode, text: string): boolean {
  const type = nodeType(node.type);
  if (!type) return false;
  if (type.inlineContent) {
    addText(node, text, true);
    return true;
  }
  if (type.isLeaf) return false;
  const children = Array.isArray(node.content) ? (node.content as DocNode[]) : [];
  const last = children[children.length - 1];
  if (last && isDocNode(last) && appendText(last, text)) return true;
  let match: ContentMatch | null;
  try {
    match = type.contentMatch.matchFragment(Fragment.fromJSON(pageDocSchema, children));
  } catch {
    return false;
  }
  const paragraph = nodeType("paragraph") as NodeType;
  if (!match?.matchType(paragraph)) return false;
  // The fitter's own node: its children array is changed in place, not copied (N4).
  const added: DocNode = { type: "paragraph", content: [{ type: "text", text }] };
  if (Array.isArray(node.content)) node.content.push(added);
  else node.content = [added];
  return true;
}

/** Adds a text run at the start or the end of `holder`, a node of the fitter's own, in place (N4: no copy for each run). */
function addText(holder: DocNode, text: string, atEnd: boolean): void {
  const run: DocNode = { type: "text", text };
  if (!Array.isArray(holder.content)) holder.content = [run];
  else if (atEnd) holder.content.push(run);
  else holder.content.unshift(run);
}

/** How many of the known blocks in `rest` fit, in order, from `match` (those that do not are skipped). */
function fitCount(match: ContentMatch, rest: unknown[]): number {
  let m = match;
  let count = 0;
  for (const child of rest) {
    if (!isDocNode(child)) continue;
    const type = nodeType(child.type);
    if (!type || type.isInline) continue;
    const next = m.matchType(type);
    if (next) {
      m = next;
      count++;
    }
  }
  return count;
}

/**
 * `fitCount(match, children.slice(from))` for every match state of `parent`'s
 * content and every position, read in one backward pass the first time it is
 * asked for (N4): the fitter asks it for most children, and reading the rest
 * of the list each time made its time grow with the square of the children.
 * A state the pass does not know (none is expected) is counted directly.
 */
function restCounter(children: readonly unknown[], parent: NodeType): (match: ContentMatch, from: number) => number {
  let table: Int32Array | null = null;
  const ids = new Map<ContentMatch, number>();
  const length = children.length;

  const build = (): Int32Array => {
    const states: ContentMatch[] = [parent.contentMatch];
    ids.set(parent.contentMatch, 0);
    for (let i = 0; i < states.length; i++) {
      const state = states[i] as ContentMatch;
      for (let e = 0; e < state.edgeCount; e++) {
        const next = state.edge(e).next;
        if (!ids.has(next)) {
          ids.set(next, states.length);
          states.push(next);
        }
      }
    }
    const steps = states.map(() => new Map<NodeType, number>());
    const step = (s: number, type: NodeType): number => {
      const known = steps[s]?.get(type);
      if (known !== undefined) return known;
      const next = (states[s] as ContentMatch).matchType(type);
      const id = next ? (ids.get(next) ?? -2) : -1;
      steps[s]?.set(type, id);
      return id;
    };
    const width = length + 1;
    const counts = new Int32Array(states.length * width);
    for (let p = length - 1; p >= 0; p--) {
      const child = children[p];
      const type = isDocNode(child) ? nodeType(child.type) : undefined;
      for (let s = 0; s < states.length; s++) {
        const after = counts[s * width + p + 1] as number;
        if (type === undefined || type.isInline) {
          counts[s * width + p] = after;
          continue;
        }
        const next = step(s, type);
        if (next === -2) throw new Error("restCounter: a state outside the content expression");
        counts[s * width + p] = next === -1 ? after : 1 + (counts[next * width + p + 1] as number);
      }
    }
    return counts;
  };

  return (match, from) => {
    if (table === null) table = build();
    const id = ids.get(match);
    if (id === undefined) return fitCount(match, children.slice(from));
    return table[id * (length + 1) + from] as number;
  };
}

function wrapIn(node: DocNode, wrappers: readonly NodeType[]): DocNode {
  let out = node;
  for (let i = wrappers.length - 1; i >= 0; i--) out = { type: (wrappers[i] as NodeType).name, content: [out] };
  return out;
}

function fitBlockChildren(children: unknown[], parent: NodeType, onChange: () => void): DocNode[] {
  const out: DocNode[] = [];
  let match: ContentMatch = parent.contentMatch;
  let carried = ""; // text waiting for the next block that can hold it
  let inlineRun: unknown[] = [];
  const paragraphType = nodeType("paragraph") as NodeType;
  // How many of the known blocks from a position on fit from a state: `fitCount(state, children.slice(from))`, without reading them again (N4).
  const fitsFrom = restCounter(children, parent);
  // The last node `appendText` refused: unchanged since (it changes a node only when it takes the text), so it refuses again.
  let refused: DocNode | null = null;

  const placeText = (text: string, from: number) => {
    if (text === "") return;
    place({ type: "paragraph", content: [{ type: "text", text }] }, from, true);
  };

  /** Puts a fitted block at the end of `out`, wrapping or moving its text when the parent does not take it there. `from`: where the siblings after it start. */
  const place = (node: DocNode, from: number, isReplacement: boolean) => {
    const type = nodeType(node.type) as NodeType;
    // A node from the stored content that fits stays where it is; something put in its place must not
    // take the place of a sibling that comes after it (a second toggle body before the real one).
    const direct = match.matchType(type);
    if (direct && (!isReplacement || fitsFrom(direct, from) >= fitsFrom(match, from))) {
      if (carried !== "") {
        const holder = textHolder(node, false);
        if (holder) {
          addText(holder, carried, false);
          carried = "";
        }
      }
      out.push(node);
      match = direct;
      return;
    }
    const wrappers = match.findWrapping(type);
    if (wrappers && wrappers.length > 0) {
      const outer = match.matchType(wrappers[0] as NodeType);
      if (outer && fitsFrom(outer, from) >= fitsFrom(match, from)) {
        if (!isReplacement) onChange();
        out.push(wrapIn(node, wrappers));
        match = outer;
        return;
      }
    }
    // No place for it: its text joins the text block before it, or the one after it.
    if (!isReplacement) onChange();
    const text = textBelow(node);
    if (text === "") return;
    const previous = out[out.length - 1];
    if (!previous || previous === refused || !appendText(previous, text)) {
      if (previous) refused = previous;
      carried += text;
    }
  };

  const closeInlineRun = (from: number) => {
    if (inlineRun.length === 0) return;
    onChange();
    const inline = fitInlineChildren(inlineRun, paragraphType, onChange);
    inlineRun = [];
    if (inline.length === 0) return;
    place({ type: "paragraph", content: inline }, from, true);
  };

  children.forEach((child, index) => {
    if (!isDocNode(child)) {
      if (child !== null && child !== undefined) onChange();
      return;
    }
    const type = child.type === "text" ? undefined : nodeType(child.type);
    if (child.type === "text" || (type && type.isInline)) {
      inlineRun.push(child);
      return;
    }
    closeInlineRun(index);
    if (!type || (type.name === "island" && !isIslandBlockType(child.attrs?.blockType))) {
      // A node the schema does not have, or an island the conversion refuses: its text stays, nothing else does.
      onChange();
      placeText(textBelow(child), index + 1);
      return;
    }
    place(fitNode(child, type, parent, onChange), index + 1, false);
  });
  closeInlineRun(children.length);

  if (carried !== "") {
    // Nothing after it could hold the text: a paragraph at the end if the parent takes one.
    const end = match.matchType(paragraphType);
    if (end) {
      out.push({ type: "paragraph", content: [{ type: "text", text: carried }] });
      match = end;
    } else {
      const last = out[out.length - 1];
      if (last) appendText(last, carried);
    }
    carried = "";
  }

  if (!match.validEnd) {
    // Something the parent needs is missing (all of it was unknown): the schema's own filler.
    const fill = match.fillBefore(Fragment.empty, true);
    if (fill) {
      onChange();
      fill.forEach((node) => out.push(node.toJSON() as DocNode));
    }
  }
  return out;
}

function fitChildren(children: unknown[], parent: NodeType, onChange: () => void): DocNode[] {
  return parent.inlineContent ? fitInlineChildren(children, parent, onChange) : fitBlockChildren(children, parent, onChange);
}

/**
 * `node` as the schema accepts it. Its own type must be a node the schema has
 * (the builders only make those); everything below it is fitted. The result is
 * not yet in the stored spelling: the caller writes it with `storedForm`.
 */
export function fitToSchema(node: DocNode, onChange: () => void): DocNode {
  const type = nodeType(node.type);
  if (!type) throw new Error(`fitToSchema: "${node.type}" is not a node of the page schema`);
  return fitNode(node, type, null, onChange);
}

/** Whether the schema accepts `node` as it is (content, marks and attributes). */
export function schemaAccepts(node: DocNode): boolean {
  try {
    pageDocSchema.nodeFromJSON(node).check();
    return true;
  } catch {
    return false;
  }
}

/** Reports anything below `node` that the schema does not have, without changing it. */
export function reportUnknown(node: unknown, onChange: () => void): void {
  if (Array.isArray(node)) {
    for (const child of node) reportUnknown(child, onChange);
    return;
  }
  if (!isDocNode(node)) return;
  const type = node.type === "text" ? nodeType("text") : nodeType(node.type);
  if (!type) {
    onChange();
    return;
  }
  if (isRec(node.attrs) && Object.keys(node.attrs).some((key) => !specAttrs(type.spec).includes(key))) onChange();
  if (Array.isArray(node.marks)) {
    for (const mark of node.marks) {
      const markT = isRec(mark) && typeof mark.type === "string" ? markType(mark.type) : undefined;
      if (!markT) onChange();
      else if (isRec(mark.attrs) && Object.keys(mark.attrs).some((key) => !specAttrs(markT.spec).includes(key))) onChange();
    }
  }
  reportUnknown(node.content, onChange);
}

/** Reports attributes of `node` itself that its type does not define (some builders do not carry them over). */
export function reportUnknownAttrs(node: unknown, onChange: () => void): void {
  if (!isDocNode(node) || !isRec(node.attrs)) return;
  const type = nodeType(node.type);
  if (type && Object.keys(node.attrs).some((key) => !specAttrs(type.spec).includes(key))) onChange();
}

/** The children of an inline-content node of type `parentName`, fitted (see `fitToSchema`). */
export function fitInline(children: unknown, parentName: string, onChange: () => void): DocNode[] {
  const parent = nodeType(parentName);
  if (!parent || !parent.inlineContent) throw new Error(`fitInline: "${parentName}" does not hold inline content`);
  return fitInlineChildren(Array.isArray(children) ? children : [children], parent, onChange);
}
