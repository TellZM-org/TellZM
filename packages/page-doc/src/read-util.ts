import type { DocNode } from "./types.js";

/** Small helpers over JSON-shaped document nodes, shared by the readers (`read.ts`) and the Markdown writer (`markdown-write.ts`). */

export type Rec = Record<string, unknown>;
export type Mark = NonNullable<DocNode["marks"]>[number];

export const MAX_DEPTH = 64;

export function isRec(value: unknown): value is Rec {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function str(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

export function isNode(value: unknown): value is DocNode {
  return isRec(value) && typeof value.type === "string";
}

export function attrsOf(node: DocNode): Rec {
  return isRec(node.attrs) ? node.attrs : {};
}

/** The text a mention shows, without the leading "@" ("" when the node has no label). */
export function mentionText(node: DocNode): string {
  const attrs = attrsOf(node);
  return str(attrs.label) ?? str(attrs.name) ?? "";
}

/** Adds every item of `items` to `into`. (`into.push(...items)` takes one argument for each item, and throws at about 120,000.) */
export function pushAll<T>(into: T[], items: readonly T[]): void {
  for (const item of items) into.push(item);
}
