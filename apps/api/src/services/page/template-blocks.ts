/**
 * A page template's stored blocks, read in the one block format (spec 079,
 * T047).
 *
 * A template version keeps the blocks it was published with, in whatever shape
 * they were stored then (a string, `{text}`, `{rows}`, a document node ...).
 * They are normalised when read and never rewritten in storage: the version
 * row stays byte-identical. A block the package does not recognise is copied
 * as stored (R-B4, `keep`): never emptied, never turned into literal JSON text.
 *
 * Every key of a stored block other than `type`, `content` and `props`
 * (`position`, `direction`, `parentBlockId` of a template made from a page) is
 * kept as it was. An entry that is not a block is kept as is, so every block
 * keeps its index (conditions address blocks by index); a value that is not an
 * array reads as no blocks.
 */
import { inspectBlock, oneFillerBudget } from "@axon/page-doc";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** One stored template block in the one block format, or as stored when the package does not recognise it. */
function readTemplateBlock(raw: unknown): unknown {
  if (!isRecord(raw) || typeof raw.type !== "string" || raw.type === "") return raw;
  const { block, unrecognised } = inspectBlock({
    id: "",
    type: raw.type,
    content: raw.content,
    props: raw.props ?? {},
    direction: typeof raw.direction === "string" ? raw.direction : undefined,
  });
  if (unrecognised) return raw;
  return { ...raw, type: block.type, content: block.content, props: block.props };
}

/**
 * A template version's `blocks`, each in the one block format (see the file
 * comment), on one filler budget. Also used again after `{{token}}`
 * replacement, which runs over every string of the normalised JSON: a token
 * that filled a text with nothing, a number or a boolean is fitted back into
 * a valid node.
 */
export function readTemplateBlocks(stored: unknown): unknown[] {
  if (!Array.isArray(stored)) return [];
  return oneFillerBudget(() => stored.map(readTemplateBlock));
}
