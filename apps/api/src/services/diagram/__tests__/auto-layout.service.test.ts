import { describe, it, expect } from "vitest";
import type { AutoLayoutAlgorithm, AutoLayoutDirection, Connection, Shape, ShapeId } from "@axon/shared-types";
import { runAutoLayout } from "../auto-layout.service.js";

const DEFAULT_STYLE = {
  fill: "#dbeafe",
  stroke: "#1e1e1e",
  strokeWidth: 2,
  strokeStyle: "solid" as const,
  opacity: 1,
};

function mkShape(id: string, x: number, y: number, width = 120, height = 60): Shape {
  return {
    id: id as ShapeId,
    groupIds: [],
    x,
    y,
    width,
    height,
    rotation: 0,
    zIndex: 0,
    locked: false,
    type: "rectangle",
    content: id,
    style: DEFAULT_STYLE,
  };
}

function mkConn(from: string, to: string, suffix = ""): Connection {
  return {
    id: `con_${from}_${to}${suffix}` as Connection["id"],
    fromShapeId: from as ShapeId,
    toShapeId: to as ShapeId,
    arrowType: "simple",
    style: { stroke: "#888884", strokeWidth: 2, strokeStyle: "solid" },
  };
}

function chainGraph(n: number): { shapes: Shape[]; connections: Connection[] } {
  const shapes = Array.from({ length: n }, (_, i) => mkShape(`shp_${i}`, i * 10, i * 5));
  const connections = Array.from({ length: Math.max(0, n - 1) }, (_, i) => mkConn(`shp_${i}`, `shp_${i + 1}`));
  return { shapes, connections };
}

function binaryTreeGraph(levels: number): { shapes: Shape[]; connections: Connection[] } {
  const shapes: Shape[] = [];
  const connections: Connection[] = [];
  const total = 2 ** levels - 1;
  for (let i = 0; i < total; i++) {
    shapes.push(mkShape(`shp_${i}`, 0, 0));
    const left = 2 * i + 1;
    const right = 2 * i + 2;
    if (left < total) connections.push(mkConn(`shp_${i}`, `shp_${left}`));
    if (right < total) connections.push(mkConn(`shp_${i}`, `shp_${right}`));
  }
  return { shapes, connections };
}

function wideTreeGraph(fanout: number, depth: number): { shapes: Shape[]; connections: Connection[] } {
  const shapes: Shape[] = [mkShape("shp_root", 0, 0)];
  const connections: Connection[] = [];
  let next = 1;
  const frontier = ["shp_root"];
  for (let d = 0; d < depth; d++) {
    const nextFrontier: string[] = [];
    for (const parent of frontier) {
      for (let f = 0; f < fanout; f++) {
        const id = `shp_${next++}`;
        shapes.push(mkShape(id, 0, 0));
        connections.push(mkConn(parent, id));
        nextFrontier.push(id);
      }
    }
    frontier.splice(0, frontier.length, ...nextFrontier);
  }
  return { shapes, connections };
}

/** Mixed shape sizes, edges only from a lower to a higher index, so the graph has no cycle. */
function randomGraph(n: number, edges: number, seed: number): { shapes: Shape[]; connections: Connection[] } {
  let state = seed >>> 0;
  const next = (max: number) => {
    state = (Math.imul(1103515245, state) + 12345) >>> 0;
    return Math.floor((state / 0x1_0000_0000) * max);
  };
  const shapes = Array.from({ length: n }, (_, i) => mkShape(`shp_${i}`, 0, 0, 40 + next(260), 30 + next(170)));
  const connections = Array.from({ length: edges }, (_, i) => {
    const from = next(n - 1);
    return mkConn(`shp_${from}`, `shp_${from + 1 + next(n - 1 - from)}`, `_${i}`);
  });
  return { shapes, connections };
}

function starGraph(n: number): { shapes: Shape[]; connections: Connection[] } {
  const shapes = Array.from({ length: n }, (_, i) => mkShape(`shp_${i}`, 0, 0));
  return { shapes, connections: shapes.slice(1).map((s) => mkConn("shp_0", s.id)) };
}

const harderGraphs = {
  "wide tree of 85": () => wideTreeGraph(4, 3),
  "star of 60": () => starGraph(60),
  "star of 300": () => starGraph(300),
  "random 30 with 90 edges": () => randomGraph(30, 90, 7),
  "random 150 with 170 edges": () => randomGraph(150, 170, 11),
  "random 300 with 330 edges": () => randomGraph(300, 330, 13),
};

function overlaps(
  positions: Array<{ id: ShapeId; x: number; y: number }>,
  shapes: Shape[],
  spacing: number,
): Array<[ShapeId, ShapeId]> {
  const byId = new Map(shapes.map((s) => [s.id, s]));
  const pairs: Array<[ShapeId, ShapeId]> = [];
  const pad = spacing / 4;
  for (let i = 0; i < positions.length; i++) {
    for (let j = i + 1; j < positions.length; j++) {
      const a = positions[i]!;
      const b = positions[j]!;
      const sa = byId.get(a.id);
      const sb = byId.get(b.id);
      if (!sa || !sb) continue;
      const overlap =
        a.x < b.x + sb.width + pad &&
        b.x < a.x + sa.width + pad &&
        a.y < b.y + sb.height + pad &&
        b.y < a.y + sa.height + pad;
      if (overlap) pairs.push([a.id, b.id]);
    }
  }
  return pairs;
}

function posMap(
  positions: Array<{ id: ShapeId; x: number; y: number }>,
): Map<ShapeId, { x: number; y: number }> {
  return new Map(positions.map((p) => [p.id, { x: p.x, y: p.y }]));
}

function edgeAligned(
  from: { x: number; y: number; w: number; h: number },
  to: { x: number; y: number; w: number; h: number },
  direction: AutoLayoutDirection,
): boolean {
  const fromCx = from.x + from.w / 2;
  const fromCy = from.y + from.h / 2;
  const toCx = to.x + to.w / 2;
  const toCy = to.y + to.h / 2;
  switch (direction) {
    case "TOP_DOWN":
      return toCy > fromCy;
    case "BOTTOM_UP":
      return toCy < fromCy;
    case "LEFT_RIGHT":
      return toCx > fromCx;
    case "RIGHT_LEFT":
      return toCx < fromCx;
    default:
      return false;
  }
}

const graphSizes = [5, 30, 100, 300] as const;
const layoutAlgorithms: AutoLayoutAlgorithm[] = ["hierarchical", "tree", "force"];

describe("runAutoLayout overlaps", () => {
  for (const algorithm of layoutAlgorithms) {
    for (const n of graphSizes) {
      it(`has no overlapping boxes for ${algorithm} on ${n} nodes`, async () => {
        const { shapes, connections } = chainGraph(n);
        const { positions } = await runAutoLayout(shapes, connections, {
          algorithm,
          options: { spacing: 80 },
        });
        expect(positions).toHaveLength(n);
        const o = overlaps(positions, shapes, 80);
        expect(o, `overlaps: ${o.map(([a, b]) => `${a}-${b}`).join(", ")}`).toEqual([]);
      });
    }
  }
});

describe("runAutoLayout on harder graphs with mixed sizes", () => {
  for (const [name, build] of Object.entries(harderGraphs)) {
    for (const algorithm of layoutAlgorithms) {
      it(`${algorithm}: no shape covers another, none is missing or negative (${name})`, async () => {
        const { shapes, connections } = build();
        const { positions, warnings } = await runAutoLayout(shapes, connections, { algorithm, options: { spacing: 40 } });
        expect(warnings).toEqual([]);
        expect(positions.map((p) => p.id).sort()).toEqual(shapes.map((x) => x.id).sort());
        expect(positions.filter((p) => !(p.x >= 0 && p.y >= 0))).toEqual([]);
        expect(overlaps(positions, shapes, 0)).toEqual([]);
      });
    }

    it(`hierarchical: every edge points down (${name})`, async () => {
      const { shapes, connections } = build();
      const { positions } = await runAutoLayout(shapes, connections, { algorithm: "hierarchical" });
      const pmap = posMap(positions);
      const size = new Map(shapes.map((x) => [x.id, x]));
      const box = (id: ShapeId) => ({ ...pmap.get(id)!, w: size.get(id)!.width, h: size.get(id)!.height });
      const wrong = connections.filter((c) => !edgeAligned(box(c.fromShapeId), box(c.toShapeId), "TOP_DOWN"));
      expect(wrong.map((c) => c.id)).toEqual([]);
    });
  }
});

describe("runAutoLayout hierarchical direction", () => {
  const directions: AutoLayoutDirection[] = ["TOP_DOWN", "LEFT_RIGHT", "RIGHT_LEFT", "BOTTOM_UP"];

  for (const direction of directions) {
    it(`acyclic chain edges point ${direction}`, async () => {
      const { shapes, connections } = chainGraph(12);
      const { positions } = await runAutoLayout(shapes, connections, {
        algorithm: "hierarchical",
        options: { direction, spacing: 80 },
      });
      const pmap = posMap(positions);
      const byId = new Map(shapes.map((s) => [s.id, s]));
      for (const c of connections) {
        const from = pmap.get(c.fromShapeId);
        const to = pmap.get(c.toShapeId);
        const fs = byId.get(c.fromShapeId)!;
        const ts = byId.get(c.toShapeId)!;
        expect(from).toBeDefined();
        expect(to).toBeDefined();
        expect(
          edgeAligned(
            { x: from!.x, y: from!.y, w: fs.width, h: fs.height },
            { x: to!.x, y: to!.y, w: ts.width, h: ts.height },
            direction,
          ),
        ).toBe(true);
      }
    });
  }
});

describe("runAutoLayout edge cases", () => {
  it("returns all shapes when connections reference unknown ids", async () => {
    const shapes = [mkShape("shp_a", 5, 5), mkShape("shp_b", 50, 50)];
    const connections = [mkConn("shp_a", "shp_missing"), mkConn("shp_missing", "shp_b")];
    const { positions, warnings } = await runAutoLayout(shapes, connections, {
      algorithm: "hierarchical",
    });
    expect(positions).toHaveLength(2);
    expect(warnings).toEqual([]);
  });

  it("ignores self-connections without failing", async () => {
    const shapes = [mkShape("shp_a", 0, 0), mkShape("shp_b", 100, 100)];
    const connections = [mkConn("shp_a", "shp_a"), mkConn("shp_a", "shp_b")];
    const { positions } = await runAutoLayout(shapes, connections, { algorithm: "tree" });
    expect(positions).toHaveLength(2);
  });

  it("handles duplicate parallel connections", async () => {
    const shapes = [mkShape("shp_a", 0, 0), mkShape("shp_b", 0, 0), mkShape("shp_c", 0, 0)];
    const connections = [
      mkConn("shp_a", "shp_b", "_1"),
      mkConn("shp_a", "shp_b", "_2"),
      mkConn("shp_b", "shp_c"),
    ];
    const { positions } = await runAutoLayout(shapes, connections, { algorithm: "hierarchical" });
    expect(positions).toHaveLength(3);
  });

  it("handles a cycle in hierarchical layout", async () => {
    const shapes = [mkShape("shp_a", 0, 0), mkShape("shp_b", 0, 0), mkShape("shp_c", 0, 0)];
    const connections = [mkConn("shp_a", "shp_b"), mkConn("shp_b", "shp_c"), mkConn("shp_c", "shp_a")];
    const { positions } = await runAutoLayout(shapes, connections, { algorithm: "hierarchical" });
    expect(positions).toHaveLength(3);
  });

  it("lays out disconnected components together", async () => {
    const shapes = [
      mkShape("shp_g1a", 0, 0),
      mkShape("shp_g1b", 0, 0),
      mkShape("shp_g2a", 0, 0),
      mkShape("shp_g2b", 0, 0),
    ];
    const connections = [mkConn("shp_g1a", "shp_g1b"), mkConn("shp_g2a", "shp_g2b")];
    const { positions } = await runAutoLayout(shapes, connections, { algorithm: "force" });
    expect(positions).toHaveLength(4);
    const o = overlaps(positions, shapes, 80);
    expect(o).toEqual([]);
  });

  it("lays out shapes with no connections", async () => {
    const shapes = [mkShape("shp_a", 0, 0), mkShape("shp_b", 0, 0), mkShape("shp_c", 0, 0)];
    const { positions } = await runAutoLayout(shapes, [], { algorithm: "hierarchical" });
    expect(positions).toHaveLength(3);
    const o = overlaps(positions, shapes, 80);
    expect(o).toEqual([]);
  });

  it("lays out a single shape near the origin", async () => {
    const shapes = [mkShape("shp_only", 500, 500)];
    const { positions } = await runAutoLayout(shapes, [], { algorithm: "hierarchical" });
    expect(positions).toHaveLength(1);
    expect(positions[0]!.x).toBeGreaterThanOrEqual(0);
    expect(positions[0]!.y).toBeGreaterThanOrEqual(0);
  });
});

describe("runAutoLayout determinism", () => {
  for (const algorithm of layoutAlgorithms) {
    it(`is deterministic for ${algorithm}`, async () => {
      const { shapes, connections } = binaryTreeGraph(5);
      const input = { algorithm, options: { spacing: 80, direction: "TOP_DOWN" as const } };
      const a = await runAutoLayout(shapes, connections, input);
      const b = await runAutoLayout(shapes, connections, input);
      expect(a.positions).toEqual(b.positions);
    });
  }
});

describe("runAutoLayout force performance", () => {
  it("lays out 300 shapes in under 2 seconds", async () => {
    const { shapes, connections } = chainGraph(300);
    const start = performance.now();
    const { positions } = await runAutoLayout(shapes, connections, {
      algorithm: "force",
      options: { spacing: 80 },
    });
    const elapsed = performance.now() - start;
    expect(positions).toHaveLength(shapes.length);
    expect(elapsed).toBeLessThan(2000);
  });
});
