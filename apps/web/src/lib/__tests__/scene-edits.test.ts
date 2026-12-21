import { describe, expect, it } from "vitest";
import type { Connection, Scene, Shape } from "@axon/shared-types";
import { applyEdits, contentOfScene, editsBetween, hasEdits, joinEdits, noEdits } from "../scene-edits";

const shape = (id: string, more: Partial<Shape> = {}) =>
  ({ id, type: "rectangle", x: 0, y: 0, width: 10, height: 10, rotation: 0, zIndex: 0, locked: false, groupIds: [], content: "", style: {}, ...more }) as Shape;
const arrow = (id: string, from: string, to: string) => ({ id, fromShapeId: from, toShapeId: to, style: {} }) as Connection;
const scene = (shapes: Shape[], connections: Connection[] = [], groups: Scene["groups"] = []): Scene => ({
  shapes, connections, groups, viewport: { x: 0, y: 0, zoom: 1 }, schemaVersion: 1,
});
const content = (s: Scene) => contentOfScene(s, (e) => JSON.stringify(e));
const edits = (before: Scene, after: Scene) => editsBetween(content(before), content(after), after);
const ids = (list: { id: string }[]) => list.map((item) => item.id);

describe("one person's changes on a board", () => {
  it("are only the elements that person touched", () => {
    const mine = edits(scene([shape("a"), shape("b"), shape("c")]), scene([shape("a"), shape("b", { x: 5 }), shape("d")]));
    const server = scene([shape("a", { x: 99 }), shape("b", { x: 1 }), shape("c"), shape("peer")]);
    expect(applyEdits(server, mine).shapes).toMatchObject([{ id: "a", x: 99 }, { id: "b", x: 5 }, { id: "peer" }, { id: "d" }]);
  });

  it("are none for the same board", () => {
    expect(hasEdits(edits(scene([shape("a")]), scene([shape("a")])))).toBe(false);
    const server = scene([shape("a")]);
    expect(applyEdits(server, noEdits())).toBe(server);
  });

  it("later ones win over earlier ones, a deletion too", () => {
    const first = edits(scene([shape("a")]), scene([shape("a", { x: 1 }), shape("b")]));
    const second = edits(scene([shape("a", { x: 1 }), shape("b")]), scene([shape("b", { x: 2 })]));
    expect(applyEdits(scene([shape("a")]), joinEdits(first, second)).shapes).toMatchObject([{ id: "b", x: 2 }]);
  });

  it("keep an order from back to front; what others added lies on top", () => {
    const mine = edits(scene([shape("a"), shape("b")]), scene([shape("b"), shape("a")]));
    expect(ids(applyEdits(scene([shape("a"), shape("b"), shape("peer")]), mine).shapes)).toEqual(["b", "a", "peer"]);
  });

  it("leave no arrow to a shape that someone else has deleted: the server would refuse the board", () => {
    const mine = edits(scene([shape("a"), shape("b")]), scene([shape("a"), shape("b")], [arrow("x", "a", "b")]));
    expect(applyEdits(scene([shape("a")]), mine).connections).toEqual([]);
    expect(ids(applyEdits(scene([shape("a"), shape("b")]), mine).connections)).toEqual(["x"]);
  });

  it("an arrow that lost an end is not deleted but a shape", () => {
    const before = scene([shape("a"), shape("b")], [arrow("x", "a", "b")]);
    const result = applyEdits(before, edits(before, scene([shape("a"), shape("x", { type: "line" } as Partial<Shape>)])));
    expect(ids(result.shapes)).toEqual(["a", "x"]);
    expect(result.connections).toEqual([]);
  });

  it("groups follow their members: none empty, none with a missing one", () => {
    const g = (id: string, shapeIds: string[], parentGroupId: string | null = null) => ({ id, shapeIds, parentGroupId });
    const server = scene([shape("a", { groupIds: ["g"] }), shape("b", { groupIds: ["g"] }), shape("c", { groupIds: ["h"] })], [], [g("g", ["a", "b"], "h"), g("h", ["c"])]);
    const before = server;
    const mine = edits(before, scene([shape("a", { groupIds: ["g"] }), shape("b", { groupIds: ["new"] })]));
    expect(applyEdits(server, mine).groups).toEqual([g("g", ["a"]), g("new", ["b"])]);
  });
});
