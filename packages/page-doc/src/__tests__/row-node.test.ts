import { describe, expect, it } from "vitest";
import { normalizeBlock } from "../normalize.js";
import { pageDocSchema } from "../schema.js";
import { blockToNode } from "../convert.js";
import { isIslandBlockType } from "../block-kinds.js";
import { OPAQUE_BLOCK_TYPE, opaqueBlockNode, rowToNode } from "../row-node.js";
import type { DocNode, StoredBlock } from "../types.js";
import { allFixtures } from "./fixtures.js";

/**
 * The decision as `rowsToDocument` in apps/api/src/services/page/live/projection.ts
 * made it before it moved into the package (spec 079 phase 4, fix round 1, I4):
 * null where that function carried the row opaque.
 */
function decisionBefore(row: StoredBlock): DocNode | null {
  try {
    const node = blockToNode(normalizeBlock(row));
    if (node.type === "island" && !isIslandBlockType(node.attrs?.["blockType"])) throw new Error("not an island type");
    pageDocSchema.nodeFromJSON(node).check();
    return node;
  } catch {
    return null;
  }
}

const rows: StoredBlock[] = [
  ...allFixtures.map((fixture) => fixture.raw),
  // the cases of projection.test.ts
  { id: "p1", type: "paragraph", content: { text: "one" }, props: {}, direction: "auto" },
  { id: "e1", type: "", content: { text: "odd" }, props: {}, direction: "auto" },
  { id: "c1", type: "codeBlock", content: { text: "x = 1" }, props: { language: null }, direction: "auto" },
  { id: "w1", type: "whiteboard", content: {}, props: { whiteboardId: "wb_1" }, direction: "auto" },
  { id: "o1", type: OPAQUE_BLOCK_TYPE, content: null, props: null, direction: "auto" },
  { id: "u1", type: "no_such_type", content: { text: "?" }, props: {}, direction: "rtl" },
  { id: "n1", type: "paragraph", content: null, props: null },
  { id: "h1", type: "heading", content: { text: "Title" }, props: { level: 9 }, direction: "ltr" },
  { id: "x1", type: "embed", content: "not an object", props: [], direction: "sideways" },
];

describe("rowToNode (moved from the API's rowsToDocument)", () => {
  it("gives the same answer as before for every fixture and every case of the projection tests", () => {
    for (const row of rows) expect(rowToNode(row), row.id).toEqual(decisionBefore(row));
  });

  it("a row whose type is empty cannot be a node; an ordinary paragraph can", () => {
    expect(rowToNode({ id: "e", type: "", content: { text: "odd" }, props: {} })).toBeNull();
    expect(rowToNode({ id: "p", type: "paragraph", content: { text: "one" }, props: {} })?.type).toBe("paragraph");
  });

  it("the opaque island names the row and holds nothing of it", () => {
    expect(OPAQUE_BLOCK_TYPE).toBe("page-live:opaque");
    expect(opaqueBlockNode("r1", "rtl")).toEqual({
      type: "island",
      attrs: { blockId: "r1", dir: "rtl", blockType: OPAQUE_BLOCK_TYPE, content: null, props: null },
    });
    expect(opaqueBlockNode("r2", "sideways").attrs?.["dir"]).toBe("auto");
    pageDocSchema.nodeFromJSON(opaqueBlockNode("r3", "ltr")).check();
  });
});
