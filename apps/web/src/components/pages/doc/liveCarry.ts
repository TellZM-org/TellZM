/**
 * What a live page hands to REST when its socket is gone for good (spec 079,
 * Phase 7 fix round 1, C3).
 *
 * Only the top-level blocks this tab changed since the last state in which
 * nothing was unacknowledged (`base`) are carried: a block changed, added,
 * deleted or moved here. They are put onto the page as the server holds it
 * now (a read made at the hand-over). A changed block the server holds as it
 * was in `base` takes this tab's version; one the server already holds as it is
 * here needs nothing. A changed, deleted or moved block that also changed on
 * the server, or is gone from it, is a conflict: nothing is sent, and the
 * person keeps their text on the screen with the conflict message.
 */
import { nodeToBlock, pageDocSchema } from "@axon/page-doc";
import type { DocNode, PageDocJSON } from "@axon/page-doc";
import { canonicalJson } from "./saveBody";

/** The document at the last state in which nothing was unacknowledged, and the document now. */
export type LiveCarry = { base: PageDocJSON; mine: PageDocJSON };

export type CarryResult =
  /** Nothing was changed here. */
  | { kind: "same" }
  | { kind: "merged"; doc: PageDocJSON }
  | { kind: "conflict" };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function idOf(node: DocNode): string | null {
  const id = isRecord(node.attrs) ? node.attrs.blockId : undefined;
  return typeof id === "string" && id !== "" ? id : null;
}

/** Each node read through the schema, as the editor would hold it. */
function normalized(doc: PageDocJSON): DocNode[] {
  try {
    const json: unknown = pageDocSchema.nodeFromJSON(doc).toJSON();
    if (isRecord(json) && Array.isArray(json.content)) return json.content as DocNode[];
  } catch {
    // Compared as given.
  }
  return doc.content ?? [];
}

/** The stored form of one block, as a key: two nodes with the same key store the same row. */
function keyOf(node: DocNode): string {
  try {
    const block = nodeToBlock(node);
    return canonicalJson({ type: block.type, content: block.content, props: block.props, direction: block.direction });
  } catch {
    return canonicalJson(node);
  }
}

type Indexed = { order: string[]; nodes: Map<string, DocNode>; keys: Map<string, string> };

function indexed(nodes: DocNode[]): Indexed {
  const order: string[] = [];
  const map = new Map<string, DocNode>();
  const keys = new Map<string, string>();
  for (const node of nodes) {
    const id = idOf(node);
    if (id === null || map.has(id)) continue;
    order.push(id);
    map.set(id, node);
    keys.set(id, keyOf(node));
  }
  return { order, nodes: map, keys };
}

/** For each id in both lists, the id before it among the ids of both lists. */
function predecessors(order: string[], shared: Set<string>): Map<string, string | null> {
  const result = new Map<string, string | null>();
  let previous: string | null = null;
  for (const id of order) {
    if (!shared.has(id)) continue;
    result.set(id, previous);
    previous = id;
  }
  return result;
}

export function carryOnto(server: PageDocJSON, carry: LiveCarry): CarryResult {
  const base = indexed(normalized(carry.base));
  const mineNodes = normalized(carry.mine);
  const mine = indexed(mineNodes);
  const serverNodes = normalized(server);
  const held = indexed(serverNodes);

  const added = new Set<string>();
  const modified = new Set<string>();
  const deleted = new Set<string>();
  const moved = new Set<string>();
  for (const id of mine.order) {
    if (!base.nodes.has(id)) added.add(id);
    else if (mine.keys.get(id) !== base.keys.get(id)) modified.add(id);
  }
  for (const id of base.order) if (!mine.nodes.has(id)) deleted.add(id);
  const shared = new Set(mine.order.filter((id) => base.nodes.has(id)));
  const before = predecessors(base.order, shared);
  const now = predecessors(mine.order, shared);
  for (const id of shared) if (before.get(id) !== now.get(id)) moved.add(id);
  if (added.size === 0 && modified.size === 0 && deleted.size === 0 && moved.size === 0) return { kind: "same" };

  // Changed here and on the server, or gone from it: nothing is sent.
  for (const id of modified) {
    const there = held.keys.get(id);
    if (there === undefined) return { kind: "conflict" };
    if (there !== base.keys.get(id) && there !== mine.keys.get(id)) return { kind: "conflict" };
  }
  for (const id of deleted) {
    const there = held.keys.get(id);
    if (there !== undefined && there !== base.keys.get(id)) return { kind: "conflict" };
  }
  for (const id of moved) if (!held.nodes.has(id)) return { kind: "conflict" };

  // The server's page, with this tab's changes; added and moved blocks are placed below.
  const placed = new Set<string>([...added, ...moved]);
  const result: DocNode[] = [];
  for (const node of serverNodes) {
    const id = idOf(node);
    if (id === null) {
      // The empty page's placeholder is not kept next to blocks of this tab.
      if (placed.size > 0 || modified.size > 0) continue;
      result.push(node);
      continue;
    }
    if (deleted.has(id) || placed.has(id)) continue;
    result.push(modified.has(id) ? (mine.nodes.get(id) ?? node) : node);
  }
  for (let index = 0; index < mine.order.length; index++) {
    const id = mine.order[index]!;
    if (!placed.has(id)) continue;
    const node = added.has(id) ? mine.nodes.get(id)! : modified.has(id) ? mine.nodes.get(id)! : held.nodes.get(id)!;
    // After the nearest block before it here that the result holds; first when there is none.
    let at = 0;
    for (let back = index - 1; back >= 0; back--) {
      const previous = mine.order[back]!;
      const found = result.findIndex((candidate) => idOf(candidate) === previous);
      if (found >= 0) {
        at = found + 1;
        break;
      }
    }
    result.splice(at, 0, node);
  }
  return { kind: "merged", doc: { type: "doc", content: result } };
}
