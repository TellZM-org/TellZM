/**
 * A paragraph row that holds a whole document (spec 079 T053, fix round 1 of
 * phase 9 C3; T107).
 *
 * Today's paragraph editor stored a StarterKit document in one row. The one
 * block format reads such a row as one paragraph, so its lists, headings,
 * code, quotes and rules would become lines. Such a row is split into typed
 * rows, one per top-level block of its document:
 *
 * - a list becomes one row per item (`bulletListItem`, `numberedListItem`,
 *   `checkListItem`); a numbered item keeps its number through `start`;
 * - an upload (at any depth) becomes an image row, or a paragraph linking to
 *   the file, and the block around it is cut into the pieces before and after;
 * - a document of paragraphs only is not split (`documentChildren` is null).
 *
 * Used by the conversion (`scripts/convert-page-blocks.ts`, which checks every
 * part independently) and by the writers that copy stored rows: a page copy,
 * a version restore, a page made from a template version (T107).
 */
import type { Prisma } from "@prisma/client";
import { mediaIsImage, mediaName, storedTypeName } from "../../scripts/page-conversion-checks.js";

type Rec = Record<string, unknown>;

function isRec(value: unknown): value is Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The row type a top-level block of today's paragraph editor (StarterKit) becomes. */
export const DOCUMENT_ROW_TYPE: Readonly<Record<string, string>> = {
  paragraph: "paragraph",
  heading: "heading",
  bulletList: "bulletListItem",
  orderedList: "numberedListItem",
  taskList: "checkListItem",
  blockquote: "quote",
  codeBlock: "codeBlock",
  horizontalRule: "divider",
};

const LIST_TYPES: ReadonlySet<string> = new Set(["bulletList", "orderedList", "taskList"]);

function isUpload(node: unknown): boolean {
  return isRec(node) && node["type"] === "media";
}

function holdsUpload(node: unknown): boolean {
  return isUpload(node) || (isRec(node) && Array.isArray(node["content"]) && node["content"].some(holdsUpload));
}

/**
 * The children of a paragraph row's stored document when it must be split: it
 * holds an upload (at any depth), or a block other than a paragraph (a list, a
 * heading, code, a quote, a rule). Null otherwise: a document of paragraphs
 * only stays one paragraph row.
 */
export function documentChildren(raw: { type: string; content?: unknown }): Rec[] | null {
  if (storedTypeName(raw.type) !== "paragraph" || !isRec(raw.content) || raw.content["type"] !== "doc") return null;
  const children = raw.content["content"];
  if (!Array.isArray(children) || children.length === 0) return null;
  const splits = children.some((c) => holdsUpload(c) || (isRec(c) && typeof c["type"] === "string" && c["type"] !== "paragraph" && Object.hasOwn(DOCUMENT_ROW_TYPE, c["type"])));
  if (!splits) return null;
  return children.map((c) => (isRec(c) ? c : { type: "text", text: JSON.stringify(c) ?? "" }));
}

type Piece = { node: Rec } | { upload: Rec };

/** A block cut around the uploads inside it: copies of the block holding the pieces between them, and the uploads. */
function cutAroundUploads(node: Rec): Piece[] {
  if (isUpload(node)) return [{ upload: isRec(node["attrs"]) ? node["attrs"] : {} }];
  if (!holdsUpload(node)) return [{ node }];
  const pieces: Piece[] = [];
  let held: unknown[] = [];
  const flush = () => {
    if (held.length > 0) pieces.push({ node: { ...node, content: held } });
    held = [];
  };
  for (const child of Array.isArray(node["content"]) ? node["content"] : []) {
    if (!isRec(child) || !holdsUpload(child)) {
      held.push(child);
      continue;
    }
    for (const piece of cutAroundUploads(child)) {
      if ("upload" in piece) {
        flush();
        pieces.push(piece);
      } else {
        held.push(piece.node);
      }
    }
  }
  flush();
  return pieces;
}

/**
 * A list as one list per item (T107): each item its own row. A numbered list's
 * items keep their numbers: the item `k` places after the first starts at the
 * list's start plus `k`.
 */
function listItems(list: Rec): Rec[] {
  const items = Array.isArray(list["content"]) ? list["content"] : [];
  if (items.length <= 1) return [list];
  const attrs = isRec(list["attrs"]) ? list["attrs"] : undefined;
  const start = list["type"] === "orderedList" && typeof attrs?.["start"] === "number" && Number.isInteger(attrs["start"]) ? attrs["start"] : 1;
  return items.map((item, k) => {
    if (k === 0 || list["type"] !== "orderedList") return { ...list, content: [item] };
    return { ...list, attrs: { ...(attrs ?? {}), start: start + k }, content: [item] };
  });
}

export type SplitPart<R> = { raw: R; kind: "text" | "image" | "file"; attrs?: Rec };

function uploadPart<R extends { type: string }>(raw: R, attrs: Rec): SplitPart<R> {
  const src = typeof attrs["src"] === "string" ? attrs["src"] : "";
  if (mediaIsImage(attrs)) {
    const props: Rec = { url: src, alt: typeof attrs["alt"] === "string" ? attrs["alt"] : "" };
    if (typeof attrs["filename"] === "string" && attrs["filename"] !== "") props["filename"] = attrs["filename"];
    if (typeof attrs["mimeType"] === "string" && attrs["mimeType"] !== "") props["mimeType"] = attrs["mimeType"];
    return { kind: "image", attrs, raw: { ...raw, type: "image", content: null, props } };
  }
  const run = { type: "text", text: mediaName(attrs), marks: [{ type: "link", attrs: { href: src } }] };
  return { kind: "file", attrs, raw: { ...raw, type: "paragraph", content: { type: "doc", content: [{ type: "paragraph", content: [run] }] }, props: {} } };
}

/** A paragraph document as typed rows, one per block (a list: one per item), uploads as image rows and link paragraphs, in order. */
export function splitParts<R extends { type: string; content?: unknown; props?: unknown }>(raw: R, children: Rec[]): Array<SplitPart<R>> {
  const parts: Array<SplitPart<R>> = [];
  for (const child of children) {
    const type = typeof child["type"] === "string" && Object.hasOwn(DOCUMENT_ROW_TYPE, child["type"]) ? (DOCUMENT_ROW_TYPE[child["type"]] as string) : "paragraph";
    const blocks = typeof child["type"] === "string" && LIST_TYPES.has(child["type"]) ? listItems(child) : [child];
    for (const block of blocks) {
      for (const piece of cutAroundUploads(block)) {
        if ("upload" in piece) {
          parts.push(uploadPart(raw, piece.upload));
        } else if (type === "paragraph") {
          parts.push({ kind: "text", raw: { ...raw, type: "paragraph", content: { type: "doc", content: [piece.node] } } });
        } else {
          parts.push({ kind: "text", raw: { ...raw, type, content: piece.node, props: {} } });
        }
      }
    }
  }
  return parts;
}

/**
 * A stored row as the rows it becomes (T107): the parts of a paragraph row
 * holding a whole document, else the row itself. Every key of the row other
 * than `type`, `content` and `props` is kept on every part. A row the
 * conversion would not split either is kept whole: one that carries props, or
 * one named in `keepWhole` (the source of a synced block, whose copies would
 * keep only its first part).
 */
export function rowsOfDocument<R extends { type: string; content?: unknown; props?: unknown; id?: string }>(raw: R, keepWhole?: ReadonlySet<string>): R[] {
  const children = documentChildren(raw);
  if (children === null) return [raw];
  if (isRec(raw.props) && Object.keys(raw.props).length > 0) return [raw];
  if (raw.id !== undefined && keepWhole?.has(raw.id)) return [raw];
  return splitParts(raw, children).map((part) => part.raw);
}

/**
 * The rows a copy of `blocks` (in load order) is made of: each row as stored,
 * a paragraph row holding a whole document as its typed rows (T107). `firstOf`:
 * for each block, the index of its first row; `split`: whether any row split.
 */
export function copiedRows<B extends { type: string; content: unknown; props: unknown; position: number; direction: string }>(
  blocks: B[],
): { rows: B[]; firstOf: number[]; split: boolean } {
  const rows: B[] = [];
  const firstOf: number[] = [];
  for (const block of blocks) {
    firstOf.push(rows.length);
    rows.push(...rowsOfDocument(block));
  }
  return { rows, firstOf, split: rows.length !== blocks.length };
}

/**
 * Restored rows (a version restore) as they are written (T107): a paragraph row
 * holding a whole document becomes its typed rows; the first keeps the row's
 * id (backlinks and child rows still name it), the others get new ids. A row
 * that is the source of a synced block is restored whole: its copies mirror
 * one row.
 */
export async function restoredRows<R extends { id?: string; type: string; content?: unknown; props?: unknown }>(
  db: Pick<Prisma.TransactionClient, "syncedBlockRef">,
  rows: R[],
  newId: () => string,
): Promise<R[]> {
  if (!rows.some((row) => documentChildren(row) !== null)) return rows;
  const ids = rows.flatMap((row) => (row.id === undefined ? [] : [row.id]));
  const sources = await db.syncedBlockRef.findMany({ where: { canonicalBlockId: { in: ids } }, select: { canonicalBlockId: true } });
  const keepWhole = new Set(sources.map((ref) => ref.canonicalBlockId));
  return rows.flatMap((row) => rowsOfDocument(row, keepWhole).map((part, k) => (k === 0 ? part : { ...part, id: newId() })));
}
