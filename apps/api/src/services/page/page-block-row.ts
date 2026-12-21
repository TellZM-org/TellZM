/**
 * The one way a `PageBlock` row is built (spec 079, task 7).
 *
 * Every writer of block rows goes through `toBlockRow` so the stored `content`
 * and `props` are the canonical form of `@axon/page-doc`, `plainText` is always
 * filled and `direction` is decided in one place. `bumpContentVersion` is the
 * other half: every write that changes a page's blocks increments
 * `Page.contentVersion` in the same transaction.
 */
import type { Prisma } from "@prisma/client";
import {
  ISLAND_BLOCK_TYPES,
  TEXT_BLOCK_TYPES,
  blockPlainText,
  canonicalBlockType,
  detectBlockDirection,
  inspectBlock,
  inspectInput,
  nodeNameFor,
  type BlockSource,
} from "@axon/page-doc";

export type BlockRowData = {
  type: string;
  content: Prisma.InputJsonValue;
  props: Prisma.InputJsonValue;
  direction: string;
  plainText: string;
};

/**
 * What to do when the package reports that the content matched no known shape
 * (it would be stored as literal JSON text):
 *  - `reject`: throw `BlockContentError`. For everything a caller sends.
 *  - `keep`: store the source `type`/`content`/`props` exactly as given. For
 *    copies of rows that already exist, where failing or altering content is
 *    not acceptable.
 */
export type UnrecognisedPolicy = "reject" | "keep";

/**
 * The most content, in characters of its JSON text, a caller may send in an interpreted form (spec 079, T076 C1):
 * `{rows}`, `{text}` Markdown, a plain string or any other shape that is not document nodes. Reading those forms is
 * synchronous and costs about 2 s per MB, during which the API process answers nobody. The editor sends document
 * nodes, which are read at about a tenth of that cost and are bounded by the request body limit instead.
 */
export const MAX_INTERPRETED_CONTENT = 256 * 1024;

export class BlockContentError extends Error {
  readonly code = "INVALID_BLOCK_CONTENT";

  /**
   * `index` is the position in the list of blocks of one call, when the call wrote several. `tooLarge`, when set, is
   * the size of interpreted content that was refused unread for its size (T076 C1).
   */
  constructor(readonly blockType: string, readonly index?: number, readonly tooLarge?: number) {
    super(
      tooLarge === undefined
        ? `Invalid block content${index === undefined ? "" : ` at index ${index}`} for type "${blockType}": ` +
            "the content has no shape that block type can hold"
        : `Invalid block content${index === undefined ? "" : ` at index ${index}`} for type "${blockType}": too large to read, ` +
            `about ${Math.ceil(tooLarge / 1024)} KB as text, rows or another short form, where at most ${MAX_INTERPRETED_CONTENT / 1024} KB is read. ` +
            "Send it in the document form (nodes) or as several blocks.",
    );
    this.name = "BlockContentError";
  }

  /** The same refusal, naming the block's position in the call. */
  atIndex(index: number): BlockContentError {
    return new BlockContentError(this.blockType, index, this.tooLarge);
  }
}

const TEXT_NODE_KEYS: ReadonlySet<string> = new Set(["type", "text", "marks"]);
const NODE_KEYS: ReadonlySet<string> = new Set(["type", "content", "attrs", "marks"]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Whether `value` is a tree of document nodes only (what the editor and every projection store): each node an object
 * with a string `type`; a text node holds only `text` and `marks`, any other node only `content` (an array of nodes),
 * `attrs` (an object) and `marks` (objects with a string `type`). Nothing in such a tree is read as Markdown or rows.
 * One pass over the tree, no allocation.
 */
function isNodeTree(value: unknown): boolean {
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const node = stack.pop();
    if (!isPlainObject(node) || typeof node["type"] !== "string") return false;
    const isText = node["type"] === "text";
    for (const key in node) {
      if (!(isText ? TEXT_NODE_KEYS : NODE_KEYS).has(key)) return false;
    }
    if (isText && typeof node["text"] !== "string") return false;
    const attrs = node["attrs"];
    if (attrs !== undefined && attrs !== null && !isPlainObject(attrs)) return false;
    const marks = node["marks"];
    if (marks !== undefined) {
      if (!Array.isArray(marks)) return false;
      for (const mark of marks) if (!isPlainObject(mark) || typeof mark["type"] !== "string") return false;
    }
    const content = node["content"];
    if (content !== undefined) {
      if (!Array.isArray(content)) return false;
      for (const child of content) stack.push(child);
    }
  }
  return true;
}

/**
 * Whether the root of `content` is the node its block type stores (`table` for a table, `bulletList` for a bullet
 * item, ...), or a `doc` for a paragraph (the previous web's form, read node by node). Any other root is read as text
 * by some block types (a table's or a toggle's content goes through the Markdown reader whole; T076 re-review R1),
 * so it is not counted as document nodes.
 */
function rootIsStoredNode(canonicalType: string, content: unknown): boolean {
  if (!isPlainObject(content)) return false;
  return content["type"] === nodeNameFor(canonicalType) || (canonicalType === "paragraph" && content["type"] === "doc");
}

/**
 * The size of a JSON value in characters of its text, counted until it passes `limit` (then a value above it): one
 * walk, nothing built. Strings, keys and numbers count their characters, everything else a few.
 */
function jsonSizeOver(value: unknown, limit: number): number {
  let size = 0;
  const stack: unknown[] = [value];
  while (stack.length > 0 && size <= limit) {
    const item = stack.pop();
    if (typeof item === "string") size += item.length + 2;
    else if (typeof item === "number") size += String(item).length;
    else if (Array.isArray(item)) {
      size += 2 + item.length;
      for (const child of item) stack.push(child);
    } else if (isPlainObject(item)) {
      size += 2;
      for (const key in item) {
        size += key.length + 4;
        stack.push(item[key]);
      }
    } else size += 4;
  }
  return size;
}

/**
 * Refuses, unread, a caller's text block whose content is not document nodes rooted in the node its type stores, and
 * is larger than
 * `MAX_INTERPRETED_CONTENT` (T076 C1). Islands and unknown types are kept as given and never read, so they are not
 * limited here. `toBlockRow` applies it to everything a caller sends (`reject`); a writer that stores a caller's
 * blocks to be read later (a template version) applies it itself.
 */
export function refuseLargeInterpretedContent(type: string, content: unknown): void {
  const canonicalType = canonicalBlockType(type);
  if (!TEXT_BLOCK_TYPES.has(canonicalType) || ISLAND_BLOCK_TYPES.has(canonicalType)) return;
  const size = jsonSizeOver(content, MAX_INTERPRETED_CONTENT);
  if (size <= MAX_INTERPRETED_CONTENT || (rootIsStoredNode(canonicalType, content) && isNodeTree(content))) return;
  throw new BlockContentError(type, undefined, jsonSizeOver(content, Number.POSITIVE_INFINITY));
}

/** A JSON value for a Json column; a missing or null value becomes an empty object, as the writers always did. */
function jsonOrEmpty(value: unknown): Prisma.InputJsonValue {
  return (value ?? {}) as Prisma.InputJsonValue;
}

/**
 * `source` (phase 9 fix round 1): how Markdown strings in `content` are read —
 * "input" for what a caller sends now (escapes kept, a list `{text}` one item),
 * "stored" for a copy of a row as an older writer stored it (what `main`
 * shows: backslashes literal, a list string one item per line). Default: from
 * the policy — `reject` is a caller's content, `keep` a copy.
 */
/**
 * Text PostgreSQL cannot store, made storable (spec 079, fix round 3 of phases 10-11, R3): U+0000 is removed and a
 * lone surrogate becomes U+FFFD, in every string of a JSON value (keys included). `jsonb` refuses both, and so does
 * a `text` column (U+0000); a live document holding either would otherwise never be stored.
 *
 * Before that, a surrogate pair split across two text nodes is put back together (fix round 4, item 3): a mark edge
 * inside an emoji leaves its high half at the end of one text node and its low half at the start of the next, which
 * is one character to a reader and would be two U+FFFD in the row. Only a surrogate with no partner is replaced.
 */
export function storableJson<T>(value: T): T {
  return clean(value) as T;
}

const NUL = /\u0000/g;
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const HAS_LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;

export function storableText(text: string): string {
  return text.includes("\u0000") || HAS_LONE_SURROGATE.test(text) ? text.replace(NUL, "").replace(LONE_SURROGATE, "\uFFFD") : text;
}

type TextNode = { type: "text"; text: string };

function isTextNode(value: unknown): value is TextNode {
  return typeof value === "object" && value !== null && "type" in value && value.type === "text" && "text" in value && typeof value.text === "string";
}

const endsWithHighHalf = (text: string): boolean => /[\uD800-\uDBFF]$/.test(text);
const startsWithLowHalf = (text: string): boolean => /^[\uDC00-\uDFFF]/.test(text);

/**
 * The items of an array, with every surrogate pair that is split across two directly adjacent text nodes rejoined:
 * the low half moves to the node that ends with the high half (which keeps its marks), and a text node left empty
 * is dropped. The same array when there is nothing to rejoin; the array given is never changed.
 */
function rejoinSplitPairs(items: unknown[]): unknown[] {
  let out: unknown[] | null = null;
  for (let i = 0; i + 1 < (out ?? items).length; i += 1) {
    const before: unknown = (out ?? items)[i];
    const after: unknown = (out ?? items)[i + 1];
    if (!isTextNode(before) || !isTextNode(after) || !endsWithHighHalf(before.text) || !startsWithLowHalf(after.text)) continue;
    out ??= [...items];
    out[i] = { ...before, text: before.text + after.text.slice(0, 1) };
    const rest = after.text.slice(1);
    // `before` now ends with a whole pair, so whatever follows it next cannot join it: the loop goes on from there.
    if (rest === "") out.splice(i + 1, 1);
    else out[i + 1] = { ...after, text: rest };
  }
  return out ?? items;
}

function clean(value: unknown): unknown {
  if (typeof value === "string") return storableText(value);
  if (Array.isArray(value)) {
    const items = rejoinSplitPairs(value);
    let changed = items !== value;
    const out = items.map((item) => {
      const c = clean(item);
      if (c !== item) changed = true;
      return c;
    });
    return changed ? out : value;
  }
  if (typeof value === "object" && value !== null) {
    let changed = false;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const key = storableText(k);
      const c = clean(v);
      if (key !== k || c !== v) changed = true;
      out[key] = c;
    }
    return changed ? out : value;
  }
  return value;
}

export function toBlockRow(
  rawInput: { id?: string; type: string; content?: unknown; props?: unknown; direction?: string },
  opts?: { onUnrecognised?: UnrecognisedPolicy; source?: BlockSource },
): BlockRowData {
  return buildBlockRow(rawInput, opts).row;
}

/**
 * `toBlockRow`, also saying whether the package recognised the content (`unrecognised` is only ever true with
 * `keep`: `reject` throws). For a writer that needs both, so the content is read once.
 */
export function buildBlockRow(
  rawInput: { id?: string; type: string; content?: unknown; props?: unknown; direction?: string },
  opts?: { onUnrecognised?: UnrecognisedPolicy; source?: BlockSource },
): { row: BlockRowData; unrecognised: boolean } {
  const policy = opts?.onUnrecognised ?? "reject";
  // A caller's content too large to read in the form it came in is refused before it is read (T076 C1).
  if (policy === "reject") refuseLargeInterpretedContent(rawInput.type, rawInput.content);
  // Only what can be stored is stored (R3): unchanged (the same objects) when nothing needs cleaning.
  const input = { ...rawInput, type: storableText(rawInput.type), content: storableJson(rawInput.content), props: storableJson(rawInput.props) };
  const source = opts?.source ?? (policy === "keep" ? "stored" : "input");
  const inspect = source === "input" ? inspectInput : inspectBlock;
  const { block, unrecognised } = inspect({
    id: input.id ?? "",
    type: input.type,
    content: input.content,
    props: input.props,
    direction: input.direction,
  });

  // An empty type names no block: no projection could store it (T093). Only a copy of an existing row keeps one.
  if ((unrecognised || input.type === "") && policy === "reject") throw new BlockContentError(input.type);

  const plainText = blockPlainText(block);
  // An explicit direction (including "auto") is stored as given; only an absent
  // one is read from the text.
  const explicit =
    input.direction === "ltr" || input.direction === "rtl" || input.direction === "auto" ? input.direction : undefined;
  const direction = explicit ?? detectBlockDirection(block);

  if (unrecognised) {
    // policy === "keep": the source as given, only the derived columns are new.
    return {
      row: { type: input.type, content: jsonOrEmpty(input.content), props: jsonOrEmpty(input.props), direction, plainText },
      unrecognised: true,
    };
  }

  return {
    row: { type: block.type, content: jsonOrEmpty(block.content), props: jsonOrEmpty(block.props), direction, plainText },
    unrecognised: false,
  };
}

/**
 * Increment `Page.contentVersion` by one, atomically, and return the new value.
 * Call it in the SAME transaction as the block write it accounts for.
 */
export async function bumpContentVersion(tx: Prisma.TransactionClient, pageId: string): Promise<number> {
  const page = await tx.page.update({
    where: { id: pageId },
    data: { contentVersion: { increment: 1 } },
    select: { contentVersion: true },
  });
  return page.contentVersion;
}
