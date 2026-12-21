/**
 * Phase 7 fix round 1, C3: what a live page hands to REST is only the blocks
 * this tab changed since nothing was unacknowledged, put onto a read made now.
 */
import { describe, expect, it } from "vitest";
import type { DocNode, PageDocJSON } from "@axon/page-doc";
import { carryOnto } from "../liveCarry";

const p = (id: string, text: string): DocNode => ({ type: "paragraph", attrs: { blockId: id }, content: text === "" ? [] : [{ type: "text", text }] });
const doc = (...content: DocNode[]): PageDocJSON => ({ type: "doc", content });

function texts(result: ReturnType<typeof carryOnto>): string[] {
  if (result.kind !== "merged") throw new Error(`expected merged, got ${result.kind}`);
  return result.doc.content.map((node) => `${String(node.attrs?.blockId)}:${(node.content ?? []).map((t) => t.text ?? "").join("")}`);
}

describe("carryOnto (C3)", () => {
  const base = doc(p("b1", "one"), p("b2", "two"), p("b3", "three"));

  it("a block changed here goes onto the server's page; a block another person changed keeps their text", () => {
    const mine = doc(p("b1", "one"), p("b2", "two TYPED"), p("b3", "three"));
    const server = doc(p("b1", "one FIXED by owner"), p("b2", "two"), p("b3", "three"));
    expect(texts(carryOnto(server, { base, mine }))).toEqual(["b1:one FIXED by owner", "b2:two TYPED", "b3:three"]);
  });

  it("nothing changed here: nothing to carry", () => {
    expect(carryOnto(doc(p("b1", "x")), { base, mine: base }).kind).toBe("same");
  });

  it("a block changed here and on the server is a conflict", () => {
    const mine = doc(p("b1", "one"), p("b2", "two TYPED"), p("b3", "three"));
    const server = doc(p("b1", "one"), p("b2", "two edited by owner"), p("b3", "three"));
    expect(carryOnto(server, { base, mine }).kind).toBe("conflict");
  });

  it("a block changed here that is gone from the server is a conflict", () => {
    const mine = doc(p("b1", "one"), p("b2", "two TYPED"), p("b3", "three"));
    const server = doc(p("b1", "one"), p("b3", "three"));
    expect(carryOnto(server, { base, mine }).kind).toBe("conflict");
  });

  it("a block the server already holds as it is here is not a conflict", () => {
    const mine = doc(p("b1", "one"), p("b2", "two TYPED"), p("b3", "three"));
    const server = doc(p("b1", "one"), p("b2", "two TYPED"), p("b3", "three"));
    expect(texts(carryOnto(server, { base, mine }))).toEqual(["b1:one", "b2:two TYPED", "b3:three"]);
  });

  it("a block added here is placed after the block before it here; one deleted here is deleted", () => {
    const mine = doc(p("b1", "one"), p("n1", "new"), p("b3", "three"));
    const server = doc(p("b0", "zero by owner"), p("b1", "one"), p("b2", "two"), p("b3", "three"));
    expect(texts(carryOnto(server, { base, mine }))).toEqual(["b0:zero by owner", "b1:one", "n1:new", "b3:three"]);
  });

  it("a block deleted here that another person changed is a conflict", () => {
    const mine = doc(p("b1", "one"), p("b3", "three"));
    const server = doc(p("b1", "one"), p("b2", "two edited"), p("b3", "three"));
    expect(carryOnto(server, { base, mine }).kind).toBe("conflict");
  });

  it("a block moved here goes to its place here, with the server's text", () => {
    const mine = doc(p("b3", "three"), p("b1", "one"), p("b2", "two"));
    const server = doc(p("b1", "one"), p("b2", "two"), p("b3", "three edited"));
    expect(texts(carryOnto(server, { base, mine }))).toEqual(["b3:three edited", "b1:one", "b2:two"]);
  });

  it("a block moved here that is gone from the server is a conflict", () => {
    const mine = doc(p("b3", "three"), p("b1", "one"), p("b2", "two"));
    const server = doc(p("b1", "one"), p("b2", "two"));
    expect(carryOnto(server, { base, mine }).kind).toBe("conflict");
  });

  it("the empty page's placeholder of the server is replaced by what was added here", () => {
    const empty = doc({ type: "paragraph", attrs: { blockId: null }, content: [] });
    const mine = doc(p("n1", "first words"));
    expect(texts(carryOnto(empty, { base: doc(), mine }))).toEqual(["n1:first words"]);
  });
});
