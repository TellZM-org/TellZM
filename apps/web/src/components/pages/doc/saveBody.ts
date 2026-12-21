/**
 * The body of a page save, and its key (spec 079, REST mode).
 *
 * The key is the body as JSON text with object keys sorted (`canonicalJson`). The saver compares keys to know whether a
 * document is what the server holds: the document as loaded, the last save
 * that answered, a save whose answer was lost (read back from the page's rows)
 * and the rows around a whiteboard the server created. A document read back
 * from stored rows builds the same key as the document that was saved
 * (`__tests__/saveBody.test.ts` proves it with the package's fixtures run
 * through the server's row builder).
 */
import { blocksToDoc, nodeToBlock, oneFillerBudget, OPAQUE_BLOCK_TYPE, opaqueBlockNode, pageDocSchema, rowToNode } from "@axon/page-doc";
import type { DocNode, PageDocJSON } from "@axon/page-doc";
import type { PageBlockDTO, SaveDocumentInput } from "@axon/shared-types";

export type SaveBlock = SaveDocumentInput["blocks"][number];

export type SaveBody = { blocks: SaveBlock[]; key: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPlaceholderOnly(nodes: DocNode[]): boolean {
  if (nodes.length !== 1) return false;
  const only = nodes[0];
  if (only === undefined || only.type !== "paragraph") return false;
  if (Array.isArray(only.content) && only.content.length > 0) return false;
  const attrs = isRecord(only.attrs) ? only.attrs : {};
  const id = attrs.blockId;
  const props = attrs.props;
  const dir = attrs.dir;
  return (id === null || id === undefined || id === "") &&
    (props === null || props === undefined || (isRecord(props) && Object.keys(props).length === 0)) &&
    (dir === undefined || dir === "auto");
}

/** The page's rows as one document, with the shared row rule; a row the document cannot hold stays opaque. */
export function documentFromRows(rows: PageBlockDTO[]): PageDocJSON {
  if (rows.length === 0) return blocksToDoc([]);
  return {
    type: "doc",
    // One read of one page: one budget of filler cells, as the server builds the same document (`FILLER_BUDGET`).
    content: oneFillerBudget(() =>
      rows.map((row) => rowToNode({ id: row.id, type: row.type, content: row.content, props: row.props, direction: row.direction }) ?? opaqueBlockNode(row.id, row.direction)),
    ),
  };
}

/**
 * The save body for a document: every top-level node as its stored block, in
 * order; an opaque island as `{ id, opaque: true }`; the empty-page placeholder
 * as no blocks. Throws when the document cannot be stored (a node without an
 * id, a node the schema refuses): nothing is sent then.
 */
export function docToSaveBlocks(doc: PageDocJSON): SaveBlock[] {
  pageDocSchema.nodeFromJSON(doc).check();
  const nodes = doc.content ?? [];
  if (isPlaceholderOnly(nodes)) return [];
  return nodes.map((node): SaveBlock => {
    const attrs = isRecord(node.attrs) ? node.attrs : {};
    if (node.type === "island" && attrs.blockType === OPAQUE_BLOCK_TYPE) {
      const id = attrs.blockId;
      if (typeof id !== "string" || id === "") throw new Error("opaque block without an id");
      return { id, opaque: true };
    }
    const block = nodeToBlock(node);
    return { id: block.id, type: block.type, content: block.content, props: block.props, direction: block.direction };
  });
}

/**
 * A value as JSON text with every object's keys sorted, at every level; arrays
 * keep their order. Two values with the same key are the same JSON whatever
 * order their keys came in: Postgres `jsonb` hands keys back in its own order
 * (shorter first, then bytewise), so a key built from the text as it arrived
 * would call a stored body "different" (fix round 2, R1).
 */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(sortKeys(value));
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (!isRecord(value)) return value;
  // As JSON.stringify does, a property whose value is undefined is not written; fromEntries also keeps a "__proto__" key a plain key.
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .filter((key) => value[key] !== undefined)
      .map((key) => [key, sortKeys(value[key])]),
  );
}

/** The body of a document as the editor holds it; null when it cannot be stored. The blocks are sent as they are; only the key is canonical. */
export function saveBodyOf(doc: PageDocJSON): SaveBody | null {
  try {
    const blocks = docToSaveBlocks(doc);
    return { blocks, key: canonicalJson(blocks) };
  } catch {
    return null;
  }
}

/**
 * The body the editor would send for a document built from these rows: the
 * rows read as the editor reads them (through the schema, so every attribute
 * has the value the editor's own document would give it). Null when it cannot
 * be built.
 */
export function saveBodyOfRows(rows: PageBlockDTO[]): SaveBody | null {
  try {
    const doc: PageDocJSON = pageDocSchema.nodeFromJSON(documentFromRows(rows)).toJSON();
    return saveBodyOf(doc);
  } catch {
    return null;
  }
}
