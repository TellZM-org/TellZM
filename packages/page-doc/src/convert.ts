import { NODE_NAME, nodeNameFor } from "./block-kinds.js";
import { normalizeBlock } from "./normalize.js";
import { pageDocSchema } from "./schema.js";
import { assertIslandType, cloneJson, rowNode, storedForm } from "./stored-form.js";
import { oneFillerBudget } from "./table-repair.js";
import type { CanonicalBlock, DocNode, PageDocJSON, StoredBlock } from "./types.js";

/**
 * Block rows ⇄ document nodes.
 *
 * A canonical text block is `content` = its one top-level node and `props` =
 * the attributes that are not part of the node's own shape. In the document the
 * node carries both: the lifted props (heading level, code language, callout
 * icon and colour, image url/alt/width) are node attributes, and every other
 * stored prop sits in the node's `props` attribute. Going back, the lifted
 * attributes become props again and everything that is only a default of the
 * schema (a missing block id, `dir: "auto"`, an ordered list's `start: 1`, a
 * cell's `colspan: 1`) is dropped, so the stored form is exactly Task 2's.
 *
 * How a node is written into stored content is decided in one place,
 * `stored-form.ts`: `nodeToBlock` here and the last step of `normalizeBlock`
 * both go through its `storedForm`.
 *
 * An island is one `island` node whose attributes are the row's `type`,
 * `content` and `props`; they pass through untouched.
 *
 * Link marks whose target Task 2's parser would not accept as a link
 * (`javascript:`, `data:`, ...) are removed in both directions, text kept. A
 * hostile client can put anything into the live document, and the projection
 * back to rows runs `nodeToBlock`.
 */

type Rec = Record<string, unknown>;

function isRec(value: unknown): value is Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isDocNode(value: unknown): value is DocNode {
  return isRec(value) && typeof value.type === "string";
}

function direction(raw: unknown): CanonicalBlock["direction"] {
  return raw === "ltr" || raw === "rtl" ? raw : "auto";
}

/** Document node name → block type, for every node that is not an island. */
const TYPE_OF_NODE: ReadonlyMap<string, string> = new Map(Object.entries(NODE_NAME).filter(([, node]) => node !== "island").map(([type, node]) => [node, type]));

// ─── Block → node ────────────────────────────────────────────────────────────

/** The document node of a canonical block. Sets `attrs.blockId` and `attrs.dir`. */
export function blockToNode(block: CanonicalBlock): DocNode {
  const name = nodeNameFor(block.type);
  const props = isRec(block.props) ? block.props : {};

  if (name === "island") {
    return {
      type: "island",
      attrs: { blockId: block.id, dir: block.direction, blockType: block.type, content: cloneJson(block.content), props: cloneJson(props) },
    };
  }

  const content = block.content;
  if (!isDocNode(content) || content.type !== name) {
    throw new Error(`block ${block.id}: a ${block.type} block must hold a ${name} node`);
  }

  const node = rowNode(block.type, content, props);
  node.attrs.blockId = block.id;
  node.attrs.dir = block.direction;
  return node;
}

// ─── Node → block ────────────────────────────────────────────────────────────

/** The stored block of one top-level node. Throws `"blockId missing"` when the node has no id. */
export function nodeToBlock(node: DocNode): CanonicalBlock {
  const attrs: Rec = isRec(node.attrs) ? node.attrs : {};
  const id = attrs.blockId;
  if (typeof id !== "string" || id === "") throw new Error("blockId missing");
  const dir = direction(attrs.dir);

  if (node.type === "island") {
    const blockType = attrs.blockType;
    assertIslandType(blockType, `island ${id}`);
    return {
      id,
      type: blockType,
      content: Object.hasOwn(attrs, "content") ? cloneJson(attrs.content) : null,
      props: isRec(attrs.props) ? cloneJson(attrs.props) : {},
      direction: dir,
    };
  }

  const type = TYPE_OF_NODE.get(node.type);
  if (type === undefined) throw new Error(`block ${id}: a "${node.type}" node cannot be a top-level block`);

  const { content, props } = storedForm(type, node);
  return { id, type, content, props, direction: dir };
}

// ─── Page ⇄ document ─────────────────────────────────────────────────────────

/** The paragraph an empty page is shown as. It has no row until it gets a `blockId`. */
function emptyPagePlaceholder(): DocNode {
  return { type: "paragraph", attrs: { blockId: null, dir: "auto" } };
}

export function isEmptyPagePlaceholder(node: DocNode): boolean {
  if (node.type !== "paragraph") return false;
  if (Array.isArray(node.content) && node.content.length > 0) return false;
  const attrs: Rec = isRec(node.attrs) ? node.attrs : {};
  const noId = attrs.blockId === null || attrs.blockId === undefined || attrs.blockId === "";
  const noProps = attrs.props === null || attrs.props === undefined || (isRec(attrs.props) && Object.keys(attrs.props).length === 0);
  return noId && noProps && direction(attrs.dir) === "auto";
}

/** A page's stored rows as one document: normalised together, in order. No rows is one empty paragraph. */
export function blocksToDoc(blocks: StoredBlock[]): PageDocJSON {
  if (blocks.length === 0) return { type: "doc", content: [emptyPagePlaceholder()] };
  // One read of one page: one budget of filler cells.
  return { type: "doc", content: oneFillerBudget(() => blocks.map((block) => blockToNode(normalizeBlock(block)))) };
}

/**
 * A document as the page's rows, in order. The empty-page placeholder is no rows.
 *
 * The document is checked against `pageDocSchema` first (content expressions as
 * well as node and mark names), then every node is converted. **Any throw means:
 * write nothing for this page.** The document may come from a client, and a
 * partial or invalid one must never reach the rows.
 */
export function docToBlocks(doc: PageDocJSON): CanonicalBlock[] {
  pageDocSchema.nodeFromJSON(doc).check();
  const nodes = doc.content ?? [];
  if (nodes.length === 1 && isEmptyPagePlaceholder(nodes[0] as DocNode)) return [];
  return nodes.map(nodeToBlock);
}
