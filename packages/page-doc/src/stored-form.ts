import { isIslandBlockType } from "./block-kinds.js";
import { deepEqual } from "./equal.js";
import { isLinkHref } from "./href.js";
import { pageDocSchema } from "./schema.js";
import { isSchemaDefault } from "./schema-defaults.js";
import type { DocNode } from "./types.js";

/**
 * How a document node is written into stored content. This file is the one
 * place that decides it (Task 10 fix round 4).
 *
 * Two callers, one code path:
 * - the projection of the live document into rows: `nodeToBlock` (`convert.ts`)
 *   is `storedForm` plus the row's id and direction;
 * - the normaliser: the last step of `normalizeBlock` for a text block is
 *   `storedForm(rowNode(...))`, applied once (`normalize.ts`). What it returns
 *   for a stored row is therefore what a projection of that row writes, by
 *   construction: the schema fitter (`fit-schema.ts`) decides what is kept and
 *   what is reported, and spells nothing.
 *
 * `storedForm` writes a node in three steps:
 * 1. as the live (Yjs) document keeps it (`asLiveKeeps`), so a node that came
 *    as ProseMirror JSON and the same node read back from the live document
 *    are written alike;
 * 2. through the schema: every attribute present, a text's marks in the
 *    schema's order;
 * 3. in the stored spelling (`rebuild`): the top node's editor attributes and
 *    lifted props taken out, and below it no editor-only attributes, no
 *    attribute that is only a default Task 2 never wrote, no link the page
 *    refuses, adjacent text runs with the same marks as one run.
 */

type Rec = Record<string, unknown>;
type Mark = NonNullable<DocNode["marks"]>[number];

function isRec(value: unknown): value is Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A deep copy of a JSON value; `undefined` stays `undefined`. */
export function cloneJson<T>(value: T): T {
  return value === undefined ? value : (JSON.parse(JSON.stringify(value)) as T);
}

/**
 * Own properties of `obj` except `keys`. Built with `Object.fromEntries`, which defines properties
 * instead of assigning them, so a stored key named `__proto__` is kept as an ordinary key.
 */
export function omit(obj: Rec, keys: readonly string[]): Rec {
  return Object.fromEntries(Object.entries(obj).filter(([key]) => !keys.includes(key)));
}

/** Node attributes lifted into `props` at the top level, per block type. */
export const PROP_ATTRS: Readonly<Record<string, readonly string[]>> = {
  heading: ["level"],
  codeBlock: ["language"],
  callout: ["icon", "color"],
  image: ["url", "alt", "width"],
};

/**
 * The language of a code block that names none. The editor's ``` shortcut makes
 * a code block whose language is `null`; the normaliser reads a missing or null
 * language as this one. Both write it through `storedForm`, so a projection of
 * such a block and the normaliser of its row agree (T093): the row is written
 * once, not again by every later pass.
 */
export const DEFAULT_CODE_LANGUAGE = "plaintext";

/** The node attributes lifted into `props` for a block type (heading level, code language, ...). */
function liftedAttrs(type: string): readonly string[] {
  return Object.hasOwn(PROP_ATTRS, type) ? (PROP_ATTRS[type] as readonly string[]) : [];
}

// ─── Marks ───────────────────────────────────────────────────────────────────

/** Mark names in the order the schema keeps them on a text (`schema.marks` is in that order). */
const MARK_ORDER: ReadonlyMap<string, number> = new Map(Object.keys(pageDocSchema.marks).map((name, index) => [name, index]));

function isSafeMark(mark: Mark): boolean {
  if (mark.type !== "link") return true;
  return isLinkHref(mark.attrs?.href);
}

/**
 * A mark with an empty `attrs` object (what the Yjs binding writes for `bold`) is the mark without it.
 * Attributes are copied into a plain object: ProseMirror hands out objects without a prototype.
 */
function plainMark(mark: Mark): Mark {
  const { attrs, ...rest } = mark;
  return attrs !== undefined && Object.keys(attrs).length > 0 ? { ...rest, attrs: { ...attrs } } : rest;
}

/** Adjacent text runs with the same marks as one run, as the live document keeps them. */
function joinRuns(nodes: DocNode[]): DocNode[] {
  const out: DocNode[] = [];
  for (const node of nodes) {
    const previous = out[out.length - 1];
    if (previous?.type === "text" && node.type === "text" && deepEqual(previous.marks ?? [], node.marks ?? [])) {
      out[out.length - 1] = { ...previous, text: `${previous.text ?? ""}${node.text ?? ""}` };
      continue;
    }
    out.push(node);
  }
  return out;
}

// ─── The stored spelling ─────────────────────────────────────────────────────

/** What only the editor puts on a node. Stored content has none of it below the top level. */
const EDITOR_ONLY_ATTRS: readonly string[] = ["blockId", "dir", "props"];

/** An island's `blockType` must be a real island type: a text type would make the row unbuildable. */
export function assertIslandType(blockType: unknown, where: string): asserts blockType is string {
  if (!isIslandBlockType(blockType)) {
    throw new Error(`${where}: blockType ${JSON.stringify(blockType) ?? "missing"} is not an island type`);
  }
}

/**
 * A copy of a node with unsafe links removed and, below the top level, the
 * editor-only attributes (`blockId`, `dir`, `props`) removed from every node
 * except an island (whose attributes are its data). With `dropDefaults` (the
 * way into storage) the attributes that are only schema defaults are dropped as
 * well, marks are put in schema order, text runs left with the same marks are
 * joined, and a nested island must have an island `blockType`. Attributes of
 * islands (`content`, `props`) are never looked into.
 */
function rebuild(node: DocNode, dropDefaults: boolean, nested = false): DocNode {
  const out: DocNode = { ...node };
  const island = node.type === "island";
  if (island && nested && dropDefaults) assertIslandType(node.attrs?.blockType, "nested island");
  if (node.attrs !== undefined) {
    const kept = Object.fromEntries(
      Object.entries(node.attrs).filter(([key, value]) => {
        if (nested && !island && EDITOR_ONLY_ATTRS.includes(key)) return false;
        return !(dropDefaults && isSchemaDefault(node.type, key, value));
      }),
    );
    if (Object.keys(kept).length > 0) out.attrs = kept;
    else delete out.attrs;
  }
  if (Array.isArray(node.content)) {
    const children = node.content.map((child) => rebuild(child, dropDefaults, true));
    out.content = dropDefaults ? joinRuns(children) : children;
  }
  if (Array.isArray(node.marks)) {
    const marks = node.marks.filter(isSafeMark).map(plainMark);
    // The schema keeps a text's marks in the order of its mark types; the stored form is that order.
    if (dropDefaults) marks.sort((a, b) => (MARK_ORDER.get(a.type) ?? 0) - (MARK_ORDER.get(b.type) ?? 0));
    if (marks.length > 0) out.marks = marks;
    else delete out.marks;
  }
  return out;
}

/**
 * A node as the live (Yjs) document keeps it. The editor binding (y-prosemirror)
 * stores no attribute whose value is `null`: read back, the schema's default
 * stands for it (which is `null` again for most, and `"user"` for a mention's
 * kind, `false` for a task item's `checked`, ...). It stores marks on text
 * only. Doing the same here is what makes a node written from ProseMirror JSON
 * and from the live document the same stored content.
 * The values of an island's `content` and `props` are never looked into.
 */
function asLiveKeeps(node: DocNode): DocNode {
  const out: DocNode = { ...node };
  if (isRec(node.attrs)) out.attrs = Object.fromEntries(Object.entries(node.attrs).filter(([, value]) => value !== null));
  if (node.type !== "text") delete out.marks;
  if (Array.isArray(node.content)) out.content = node.content.map(asLiveKeeps);
  return out;
}

// ─── Row → node, node → row ──────────────────────────────────────────────────

/**
 * The document node of a text block's stored `content` and `props`, without
 * the row's id and direction: the lifted props (heading level, code language,
 * ...) become node attributes again and every other prop goes into the node's
 * `props` attribute. Unsafe links and, below the top level, editor-only
 * attributes are removed.
 */
export function rowNode(type: string, content: DocNode, props: Rec): DocNode & { attrs: Rec } {
  const lifted = liftedAttrs(type);
  const attrs: Rec = isRec(content.attrs) ? cloneJson(content.attrs) : {};
  for (const key of lifted) {
    if (Object.hasOwn(props, key)) attrs[key] = cloneJson(props[key]);
  }
  const extras = omit(props, lifted);
  if (Object.keys(extras).length > 0) attrs.props = cloneJson(extras);

  // The links of the whole subtree; the top node's own attributes are already final.
  const node = rebuild(cloneJson(content), false);
  return { ...node, attrs };
}

/**
 * The stored `content` and `props` of one top-level document node of block
 * type `type`. Throws when the schema does not know something in the node, or
 * a nested island has no island type: nothing is guessed.
 */
export function storedForm(type: string, node: DocNode): { content: DocNode; props: Rec } {
  // Through the schema: attributes the Yjs binding leaves out (a `null` is not stored there) come back
  // as the schema's defaults, and anything the schema does not know is refused rather than stored.
  const full = pageDocSchema.nodeFromJSON(asLiveKeeps(cloneJson(node))).toJSON() as DocNode;
  const fullAttrs: Rec = isRec(full.attrs) ? full.attrs : {};

  const lifted = liftedAttrs(type);
  const props: Rec = isRec(fullAttrs.props) ? fullAttrs.props : {};
  for (const key of lifted) {
    if (Object.hasOwn(fullAttrs, key)) props[key] = fullAttrs[key];
  }
  // A code block that names no language is stored with the default one, as the normaliser reads it.
  if (type === "codeBlock" && (props["language"] === null || props["language"] === undefined)) props["language"] = DEFAULT_CODE_LANGUAGE;

  const content = rebuild({ ...full, attrs: omit(fullAttrs, ["blockId", "dir", "props", ...lifted]) }, true);
  return { content, props };
}
