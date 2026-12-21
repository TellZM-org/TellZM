/**
 * The block types of a page and the document node each one becomes.
 *
 * A block row keeps today's `type` names (so index- and type-based callers are
 * unaffected); the document node name is what Tiptap 2.27.2 calls the same
 * thing. Lookups go through the helpers at the bottom, never through `[type]`
 * on the records: a stored type such as "constructor" must not find a property
 * inherited from `Object.prototype`.
 */

/** Block type → document node name. Every island type maps to `island`. */
export const NODE_NAME: Record<string, string> = {
  paragraph: "paragraph",
  heading: "heading",
  bulletListItem: "bulletList",
  numberedListItem: "orderedList",
  checkListItem: "taskList",
  quote: "blockquote",
  callout: "callout",
  codeBlock: "codeBlock",
  divider: "horizontalRule",
  toggle: "toggle",
  columnList: "columnList",
  table: "table",
  image: "image",
  equation: "equation",
  embed: "island",
  button: "island",
  form: "island",
  progress: "island",
  guidance: "island",
  scorecard: "island",
  gate: "island",
  whiteboard: "island",
  whiteboard_embed: "island",
  diagram: "island",
  diagram_embed: "island",
  formula: "island",
  tableOfContents: "island",
  video: "island",
  file: "island",
  bookmark: "island",
  pageMention: "island",
  taskMention: "island",
  synced_ref: "island",
  column: "island",
};

/** Blocks whose content is typed in the editor and stored as a document node. */
export const TEXT_BLOCK_TYPES: ReadonlySet<string> = new Set([
  "paragraph",
  "heading",
  "bulletListItem",
  "numberedListItem",
  "checkListItem",
  "quote",
  "callout",
  "codeBlock",
  "divider",
  "toggle",
  "columnList",
  "table",
  "image",
  "equation",
]);

/** Blocks that are one indivisible unit; their `content` and `props` are never rewritten. */
export const ISLAND_BLOCK_TYPES: ReadonlySet<string> = new Set([
  "embed",
  "button",
  "form",
  "progress",
  "guidance",
  "scorecard",
  "gate",
  "whiteboard",
  "whiteboard_embed",
  "diagram",
  "diagram_embed",
  "formula",
  "tableOfContents",
  "video",
  "file",
  "bookmark",
  "pageMention",
  "taskMention",
  "synced_ref",
  "column",
]);

/** Types the demo seed wrote that the editor does not know, with their allow-listed equivalents. */
export const LEGACY_TYPE_RENAMES: Record<string, string> = {
  bulletList: "bulletListItem",
  orderedList: "numberedListItem",
  numberedList: "numberedListItem",
  taskList: "checkListItem",
  blockquote: "quote",
  horizontalRule: "divider",
};

/** The block type after the fixed renames; any other type is returned unchanged. */
export function canonicalBlockType(type: string): string {
  return Object.hasOwn(LEGACY_TYPE_RENAMES, type) ? (LEGACY_TYPE_RENAMES[type] as string) : type;
}

/** The document node a block type becomes; unknown types become islands. */
export function nodeNameFor(type: string): string {
  return Object.hasOwn(NODE_NAME, type) ? (NODE_NAME[type] as string) : "island";
}

/**
 * Whether `blockType` can be the type of an island: a non-empty string that is
 * not a text block type. The one rule for the conversion into storage (which
 * refuses any other island) and the schema fitter (which drops a nested island
 * the conversion would refuse).
 */
export function isIslandBlockType(blockType: unknown): blockType is string {
  return typeof blockType === "string" && blockType !== "" && nodeNameFor(blockType) === "island";
}
