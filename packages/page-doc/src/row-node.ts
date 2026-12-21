/**
 * A stored row as a node of the page document, or the decision that it cannot
 * be one (spec 079, R-D17). The live document (apps/api, `rowsToDocument`) and
 * the browser's editor build the document with this one rule, so both carry
 * the same rows opaque.
 */
import { isIslandBlockType } from "./block-kinds.js";
import { blockToNode } from "./convert.js";
import { normalizeBlock } from "./normalize.js";
import { pageDocSchema } from "./schema.js";
import type { DocNode, StoredBlock } from "./types.js";

/** The island type of a row the document carries without its content: the row stays as it is stored. */
export const OPAQUE_BLOCK_TYPE = "page-live:opaque";

/**
 * The node a stored row becomes, or null when it cannot become a node the
 * schema accepts (the package fits every row it knows, so this is a last line
 * of defence): a row whose type is empty or not an island type that reads as
 * an island, or a node the schema refuses. Such a row is carried opaque
 * (`opaqueBlockNode`) and never rewritten.
 */
export function rowToNode(row: StoredBlock): DocNode | null {
  try {
    const node = blockToNode(normalizeBlock(row));
    // A row whose type is empty (or not a type at all) would be an island nothing can store.
    if (node.type === "island" && !isIslandBlockType(node.attrs?.["blockType"])) return null;
    pageDocSchema.nodeFromJSON(node).check();
    return node;
  } catch {
    return null;
  }
}

/** The node of a row kept opaque: an island that names the row and holds nothing of it. */
export function opaqueBlockNode(blockId: string, direction: unknown): DocNode {
  return {
    type: "island",
    attrs: {
      blockId,
      dir: direction === "ltr" || direction === "rtl" ? direction : "auto",
      blockType: OPAQUE_BLOCK_TYPE,
      content: null,
      props: null,
    },
  };
}
