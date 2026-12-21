import { describe, it, expect } from "vitest";
import { applyDeltaToScene } from "../scene-delta-apply";
import type { Scene, Shape, Connection, Group } from "@axon/shared-types";

const shape = (id: string, x = 0): Shape =>
  ({
    id,
    type: "rectangle",
    x,
    y: 0,
    width: 10,
    height: 10,
    rotation: 0,
    zIndex: 0,
    locked: false,
    groupIds: [],
    content: "",
    style: { fill: "#fff", stroke: "#000", strokeWidth: 2, strokeStyle: "solid", opacity: 1 },
  }) as Shape;

const connection = (id: string, from = "a", to = "b"): Connection => ({
  id: id as never,
  fromShapeId: from as never,
  toShapeId: to as never,
  arrowType: "simple",
  style: { stroke: "#000", strokeWidth: 2, strokeStyle: "solid" },
});

const group = (id: string, shapeIds: string[] = ["a"]): Group => ({
  id: id as never,
  shapeIds: shapeIds as never,
  parentGroupId: null,
});

const base = (shapes: Shape[] = [], connections: Connection[] = [], groups: Group[] = []): Scene =>
  ({ shapes, connections, groups, viewport: { x: 0, y: 0, zoom: 1 }, schemaVersion: 1 });

describe("applyDeltaToScene", () => {
  // ─── shape_added ───────────────────────────────────────────────
  it("shape_added appends a new shape", () => {
    const r = applyDeltaToScene(base(), { kind: "shape_added", shape: shape("a") });
    expect(r.shapes.map((s) => s.id)).toEqual(["a"]);
  });
  it("shape_added is idempotent — upserts an existing id, not duplicate", () => {
    const r = applyDeltaToScene(base([shape("a", 0)]), { kind: "shape_added", shape: shape("a", 99) });
    expect(r.shapes).toHaveLength(1);
    expect(r.shapes[0]?.x).toBe(99);
  });
  it("shape_added on a skipped id is a no-op", () => {
    const r = applyDeltaToScene(base([shape("a", 0)]), { kind: "shape_added", shape: shape("a", 99) }, { skipShapeIds: new Set(["a"]) });
    expect(r.shapes[0]?.x).toBe(0);
  });

  // ─── shapes_added ──────────────────────────────────────────────
  it("shapes_added appends multiple new shapes", () => {
    const r = applyDeltaToScene(base(), { kind: "shapes_added", shapes: [shape("a"), shape("b")] });
    expect(r.shapes.map((s) => s.id)).toEqual(["a", "b"]);
  });
  it("shapes_added is idempotent — upserts existing ids, not duplicates", () => {
    const r = applyDeltaToScene(base([shape("a", 0)]), { kind: "shapes_added", shapes: [shape("a", 99), shape("b")] });
    expect(r.shapes.map((s) => s.id)).toEqual(["a", "b"]);
    expect(r.shapes.find((s) => s.id === "a")?.x).toBe(99);
  });
  it("shapes_added respects skipShapeIds — a skipped id in the batch is not upserted", () => {
    const r = applyDeltaToScene(
      base([shape("a", 0)]),
      { kind: "shapes_added", shapes: [shape("a", 99), shape("b")] },
      { skipShapeIds: new Set(["a"]) },
    );
    expect(r.shapes.find((s) => s.id === "a")?.x).toBe(0);
    expect(r.shapes.find((s) => s.id === "b")).toBeTruthy();
  });

  // ─── shape_updated ─────────────────────────────────────────────
  it("shape_updated merges the patch by id", () => {
    const r = applyDeltaToScene(base([shape("a", 0)]), { kind: "shape_updated", shapeId: "a" as never, patch: { x: 5 } as never });
    expect(r.shapes[0]?.x).toBe(5);
  });
  it("shape_updated on a skipped id is a no-op", () => {
    const r = applyDeltaToScene(
      base([shape("a", 0)]),
      { kind: "shape_updated", shapeId: "a" as never, patch: { x: 5 } as never },
      { skipShapeIds: new Set(["a"]) },
    );
    expect(r.shapes[0]?.x).toBe(0);
  });
  it("shape_updated on a missing id is a no-op", () => {
    const r = applyDeltaToScene(base([shape("a", 0)]), { kind: "shape_updated", shapeId: "zzz" as never, patch: { x: 5 } as never });
    expect(r.shapes[0]?.x).toBe(0);
  });

  // ─── shape_deleted ─────────────────────────────────────────────
  it("shape_deleted removes the shape and its dropped connections", () => {
    const r = applyDeltaToScene(base([shape("a"), shape("b")], [connection("c1", "a", "b")]), {
      kind: "shape_deleted",
      shapeId: "a" as never,
      droppedConnections: ["c1" as never],
    });
    expect(r.shapes.map((s) => s.id)).toEqual(["b"]);
    expect(r.connections).toHaveLength(0);
  });
  it("shape_deleted on a missing id is a no-op", () => {
    const r = applyDeltaToScene(base([shape("a")]), { kind: "shape_deleted", shapeId: "zzz" as never, droppedConnections: [] });
    expect(r.shapes.map((s) => s.id)).toEqual(["a"]);
  });
  it("shape_deleted on a skipped id is a no-op", () => {
    const r = applyDeltaToScene(base([shape("a")]), { kind: "shape_deleted", shapeId: "a" as never, droppedConnections: [] }, { skipShapeIds: new Set(["a"]) });
    expect(r.shapes.map((s) => s.id)).toEqual(["a"]);
  });

  // ─── shapes_deleted ────────────────────────────────────────────
  it("shapes_deleted removes ids and dropped connections; missing id is a no-op", () => {
    const r = applyDeltaToScene(base([shape("a"), shape("b")]), { kind: "shapes_deleted", shapeIds: ["a", "zzz"] as never, droppedConnections: [] });
    expect(r.shapes.map((s) => s.id)).toEqual(["b"]);
  });
  it("shapes_deleted skips ids present in skipShapeIds", () => {
    const r = applyDeltaToScene(base([shape("a"), shape("b")]), { kind: "shapes_deleted", shapeIds: ["a", "b"] as never, droppedConnections: [] }, { skipShapeIds: new Set(["a"]) });
    expect(r.shapes.map((s) => s.id)).toEqual(["a"]);
  });
  it("shapes_deleted removes the droppedConnections it names", () => {
    const r = applyDeltaToScene(base([shape("a"), shape("b")], [connection("c1", "a", "b"), connection("c2", "a", "b")]), {
      kind: "shapes_deleted",
      shapeIds: ["a"] as never,
      droppedConnections: ["c1" as never],
    });
    expect(r.connections.map((c) => c.id)).toEqual(["c2"]);
  });

  // ─── shapes_repositioned ───────────────────────────────────────
  it("shapes_repositioned updates x/y by id, skipping selected", () => {
    const r = applyDeltaToScene(
      base([shape("a", 0), shape("b", 0)]),
      {
        kind: "shapes_repositioned",
        positions: [
          { id: "a" as never, x: 7, y: 0 },
          { id: "b" as never, x: 9, y: 0 },
        ],
      },
      { skipShapeIds: new Set(["b"]) },
    );
    expect(r.shapes.find((s) => s.id === "a")?.x).toBe(7);
    expect(r.shapes.find((s) => s.id === "b")?.x).toBe(0);
  });
  it("shapes_repositioned is a no-op for ids not present", () => {
    const r = applyDeltaToScene(base([shape("a", 0)]), { kind: "shapes_repositioned", positions: [{ id: "zzz" as never, x: 7, y: 0 }] });
    expect(r.shapes[0]?.x).toBe(0);
  });

  // ─── connection_added ──────────────────────────────────────────
  it("connection_added appends a new connection", () => {
    const r = applyDeltaToScene(base(), { kind: "connection_added", connection: connection("c1") });
    expect(r.connections.map((c) => c.id)).toEqual(["c1"]);
  });
  it("connection_added is idempotent — upserts an existing id, not duplicate", () => {
    const r = applyDeltaToScene(base([], [connection("c1", "a", "b")]), { kind: "connection_added", connection: connection("c1", "a", "c") });
    expect(r.connections).toHaveLength(1);
    expect(r.connections[0]?.toShapeId).toBe("c");
  });

  // ─── connection_updated ────────────────────────────────────────
  it("connection_updated merges the patch by id", () => {
    const r = applyDeltaToScene(base([], [connection("c1")]), { kind: "connection_updated", connectionId: "c1" as never, patch: { label: "hi" } });
    expect(r.connections[0]?.label).toBe("hi");
  });
  it("connection_updated on a missing id is a no-op", () => {
    const r = applyDeltaToScene(base([], [connection("c1")]), { kind: "connection_updated", connectionId: "zzz" as never, patch: { label: "hi" } });
    expect(r.connections[0]?.label).toBeUndefined();
  });

  // ─── connection_deleted ────────────────────────────────────────
  it("connection_deleted removes the connection; missing id is a no-op", () => {
    const r = applyDeltaToScene(base([], [connection("c1")]), { kind: "connection_deleted", connectionId: "c1" as never });
    expect(r.connections).toHaveLength(0);
    const r2 = applyDeltaToScene(base([], [connection("c1")]), { kind: "connection_deleted", connectionId: "zzz" as never });
    expect(r2.connections).toHaveLength(1);
  });

  // ─── group_added ───────────────────────────────────────────────
  it("group_added appends a new group", () => {
    const r = applyDeltaToScene(base(), { kind: "group_added", group: group("g1"), affectedShapeIds: ["a"] as never });
    expect(r.groups.map((g) => g.id)).toEqual(["g1"]);
  });
  it("group_added is idempotent — upserts an existing id, not duplicate", () => {
    const r = applyDeltaToScene(base([], [], [group("g1", ["a"])]), {
      kind: "group_added",
      group: group("g1", ["a", "b"]),
      affectedShapeIds: ["a", "b"] as never,
    });
    expect(r.groups).toHaveLength(1);
    expect(r.groups[0]?.shapeIds).toEqual(["a", "b"]);
  });
  it("group_added sets the group id on each affectedShapeIds shape's groupIds", () => {
    const r = applyDeltaToScene(base([shape("a"), shape("b"), shape("c")]), {
      kind: "group_added",
      group: group("g1", ["a", "b"]),
      affectedShapeIds: ["a", "b"] as never,
    });
    expect(r.shapes.find((s) => s.id === "a")?.groupIds).toEqual(["g1"]);
    expect(r.shapes.find((s) => s.id === "b")?.groupIds).toEqual(["g1"]);
    expect(r.shapes.find((s) => s.id === "c")?.groupIds).toEqual([]);
  });
  it("group_added is idempotent for shape groupIds — applying twice doesn't duplicate", () => {
    const delta = { kind: "group_added" as const, group: group("g1", ["a"]), affectedShapeIds: ["a"] as never };
    const once = applyDeltaToScene(base([shape("a")]), delta);
    const twice = applyDeltaToScene(once, delta);
    expect(twice.shapes.find((s) => s.id === "a")?.groupIds).toEqual(["g1"]);
  });

  // ─── group_deleted ─────────────────────────────────────────────
  it("group_deleted removes the group; missing id is a no-op", () => {
    const r = applyDeltaToScene(base([], [], [group("g1")]), { kind: "group_deleted", groupId: "g1" as never, affectedShapeIds: ["a"] as never });
    expect(r.groups).toHaveLength(0);
    const r2 = applyDeltaToScene(base([], [], [group("g1")]), { kind: "group_deleted", groupId: "zzz" as never, affectedShapeIds: [] as never });
    expect(r2.groups).toHaveLength(1);
  });
  it("group_deleted removes the group id from each affected shape's groupIds, leaving other group ids intact", () => {
    const withGroups: Shape = { ...shape("a"), groupIds: ["g1", "g2"] as never };
    const r = applyDeltaToScene(base([withGroups, shape("b")], [], [group("g1", ["a"])]), {
      kind: "group_deleted",
      groupId: "g1" as never,
      affectedShapeIds: ["a"] as never,
    });
    expect(r.shapes.find((s) => s.id === "a")?.groupIds).toEqual(["g2"]);
    expect(r.shapes.find((s) => s.id === "b")?.groupIds).toEqual([]);
  });

  // ─── scene_replaced ────────────────────────────────────────────
  it("scene_replaced replaces the whole scene when nothing is skipped", () => {
    const remote = base([shape("b")]);
    const r = applyDeltaToScene(base([shape("a")]), { kind: "scene_replaced", scene: remote });
    expect(r.shapes.map((s) => s.id)).toEqual(["b"]);
  });
  it("scene_replaced replaces the whole scene but keeps skipped shapes' local state", () => {
    const local = base([shape("a", 42)]);
    const remote = base([shape("a", 0), shape("b", 0)]);
    const r = applyDeltaToScene(local, { kind: "scene_replaced", scene: remote }, { skipShapeIds: new Set(["a"]) });
    expect(r.shapes.find((s) => s.id === "a")?.x).toBe(42); // local edit preserved
    expect(r.shapes.find((s) => s.id === "b")).toBeTruthy(); // remote addition applied
  });
  it("scene_replaced re-adds a skipped shape the remote scene dropped", () => {
    const local = base([shape("a", 42)]);
    const remote = base([]);
    const r = applyDeltaToScene(local, { kind: "scene_replaced", scene: remote }, { skipShapeIds: new Set(["a"]) });
    expect(r.shapes.find((s) => s.id === "a")?.x).toBe(42);
  });

  // ─── does not mutate ───────────────────────────────────────────
  it("does not mutate the input scene", () => {
    const input = base([shape("a")]);
    applyDeltaToScene(input, { kind: "shape_added", shape: shape("b") });
    expect(input.shapes).toHaveLength(1);
  });
  it("does not mutate the input scene's connections or groups arrays", () => {
    const input = base([], [connection("c1")], [group("g1")]);
    applyDeltaToScene(input, { kind: "connection_added", connection: connection("c2") });
    applyDeltaToScene(input, { kind: "group_added", group: group("g2"), affectedShapeIds: [] as never });
    expect(input.connections).toHaveLength(1);
    expect(input.groups).toHaveLength(1);
  });
});
