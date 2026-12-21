/**
 * Feature 057 — auto-layout helper (dagre + d3-force; grid is local).
 */
import dagre from "@dagrejs/dagre";
import {
  forceCenter,
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
} from "d3-force";
import type { Shape, Connection, AutoLayoutInput, ShapeId } from "@axon/shared-types";

type Position = { id: ShapeId; x: number; y: number };

const DIRECTION_TO_RANKDIR: Record<string, string> = {
  TOP_DOWN: "TB",
  LEFT_RIGHT: "LR",
  RIGHT_LEFT: "RL",
  BOTTOM_UP: "BT",
};

const FORCE_TICKS = 120;
/** Upper limit of the pass that only pushes shapes apart; it stops as soon as nothing overlaps. */
const SEPARATION_TICKS = 300;
const FORCE_SEED = 0x081_057;

export async function runAutoLayout(
  shapes: Shape[],
  connections: Connection[],
  input: AutoLayoutInput,
): Promise<{ positions: Position[]; warnings: string[] }> {
  if (shapes.length === 0) return { positions: [], warnings: [] };
  if (input.algorithm === "grid") {
    return { positions: gridLayout(shapes, input.options?.spacing ?? 80), warnings: [] };
  }
  if (input.algorithm === "force") {
    return forceLayout(shapes, connections, input);
  }
  return dagreLayout(shapes, connections, input, input.algorithm === "tree" ? "tight-tree" : "network-simplex");
}

async function dagreLayout(
  shapes: Shape[],
  connections: Connection[],
  input: AutoLayoutInput,
  ranker: "network-simplex" | "tight-tree",
): Promise<{ positions: Position[]; warnings: string[] }> {
  const spacing = input.options?.spacing ?? 80;
  const rankdir = DIRECTION_TO_RANKDIR[input.options?.direction ?? "TOP_DOWN"] ?? "TB";
  const shapeIds = new Set(shapes.map((s) => s.id));
  const shapeById = new Map(shapes.map((s) => [s.id, s]));

  const g = new dagre.graphlib.Graph({ multigraph: true });
  g.setGraph({
    rankdir,
    nodesep: spacing,
    ranksep: spacing,
    ranker,
    marginx: spacing / 2,
    marginy: spacing / 2,
  });
  g.setDefaultEdgeLabel(() => ({}));

  for (const s of shapes) {
    g.setNode(s.id, { width: s.width, height: s.height });
  }

  let edgeKey = 0;
  for (const c of connections) {
    if (c.fromShapeId === c.toShapeId) continue;
    if (!shapeIds.has(c.fromShapeId) || !shapeIds.has(c.toShapeId)) continue;
    g.setEdge(c.fromShapeId, c.toShapeId, {}, `${c.id}:${edgeKey++}`);
  }

  try {
    dagre.layout(g);
  } catch (err) {
    return {
      positions: shapes.map((s) => ({ id: s.id, x: s.x, y: s.y })),
      warnings: [`auto-layout failed: ${(err as Error).message}; positions unchanged`],
    };
  }

  const warnings: string[] = [];
  const positions: Position[] = [];
  for (const s of shapes) {
    const node = g.node(s.id) as { x?: number; y?: number } | undefined;
    if (node?.x == null || node?.y == null) {
      warnings.push("Some shapes could not be laid out hierarchically and were left in place.");
      positions.push({ id: s.id, x: s.x, y: s.y });
      continue;
    }
    positions.push({
      id: s.id,
      x: node.x - s.width / 2,
      y: node.y - s.height / 2,
    });
  }

  return { positions: shiftToOrigin(positions, shapeById), warnings };
}

function forceLayout(
  shapes: Shape[],
  connections: Connection[],
  input: AutoLayoutInput,
): Promise<{ positions: Position[]; warnings: string[] }> {
  const spacing = input.options?.spacing ?? 80;
  const shapeIds = new Set(shapes.map((s) => s.id));
  const shapeById = new Map(shapes.map((s) => [s.id, s]));

  type SimNode = {
    id: ShapeId;
    width: number;
    height: number;
    x: number;
    y: number;
  };

  const random = seededRandom(FORCE_SEED);
  const nodes: SimNode[] = shapes.map((s, i) => {
    const cols = Math.ceil(Math.sqrt(shapes.length));
    const cell = spacing + Math.max(s.width, s.height);
    const gx = (i % cols) * cell;
    const gy = Math.floor(i / cols) * cell;
    return {
      id: s.id,
      width: s.width,
      height: s.height,
      x: gx + random() * spacing,
      y: gy + random() * spacing,
    };
  });

  const nodeById = new Map(nodes.map((n) => [n.id, n]));
  const links: Array<{ source: SimNode; target: SimNode }> = [];

  for (const c of connections) {
    if (c.fromShapeId === c.toShapeId) continue;
    if (!shapeIds.has(c.fromShapeId) || !shapeIds.has(c.toShapeId)) continue;
    const source = nodeById.get(c.fromShapeId);
    const target = nodeById.get(c.toShapeId);
    if (source && target) links.push({ source, target });
  }

  const linkDistance =
    spacing + (shapes.reduce((sum, s) => sum + Math.max(s.width, s.height), 0) / Math.max(shapes.length, 1)) * 0.5;

  const collide = () =>
    forceCollide<SimNode>()
      .radius((d) => Math.hypot(d.width, d.height) / 2 + spacing / 2)
      .iterations(2);

  const simulation = forceSimulation(nodes)
    .force(
      "link",
      forceLink<SimNode, { source: SimNode; target: SimNode }>(links)
        .id((d) => d.id)
        .distance(linkDistance),
    )
    .force("charge", forceManyBody<SimNode>().strength(-Math.max(200, spacing * 4)))
    .force("collide", collide())
    .force("center", forceCenter(0, 0))
    .stop();

  for (let i = 0; i < FORCE_TICKS; i++) simulation.tick();

  // Connections can still pull shapes over each other (many shapes around one centre):
  // separate them without that pull.
  const separation = forceSimulation(nodes).alphaDecay(0).force("collide", collide()).stop();
  for (let i = 0; i < SEPARATION_TICKS && hasOverlap(nodes); i++) separation.tick();

  const positions = nodes.map((n) => ({
    id: n.id,
    x: n.x - n.width / 2,
    y: n.y - n.height / 2,
  }));

  return Promise.resolve({ positions: shiftToOrigin(positions, shapeById), warnings: [] });
}

/** Boxes are given by their centre. */
function hasOverlap(nodes: Array<{ x: number; y: number; width: number; height: number }>): boolean {
  return nodes.some((a, i) =>
    nodes
      .slice(i + 1)
      .some(
        (b) => Math.abs(a.x - b.x) < (a.width + b.width) / 2 && Math.abs(a.y - b.y) < (a.height + b.height) / 2,
      ),
  );
}

function shiftToOrigin(positions: Position[], shapeById: Map<ShapeId, Shape>): Position[] {
  if (positions.length === 0) return positions;
  let minX = Infinity;
  let minY = Infinity;
  for (const p of positions) {
    const s = shapeById.get(p.id);
    if (!s) continue;
    minX = Math.min(minX, p.x);
    minY = Math.min(minY, p.y);
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return positions;
  const dx = minX < 0 ? -minX : 0;
  const dy = minY < 0 ? -minY : 0;
  if (dx === 0 && dy === 0) return positions;
  return positions.map((p) => ({ ...p, x: p.x + dx, y: p.y + dy }));
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(1664525, state) + 1013904223) >>> 0;
    return state / 0x1_0000_0000;
  };
}

function gridLayout(shapes: Shape[], spacing: number): Position[] {
  const cols = Math.ceil(Math.sqrt(shapes.length));
  const cellW = Math.max(...shapes.map((s) => s.width)) + spacing;
  const cellH = Math.max(...shapes.map((s) => s.height)) + spacing;
  return shapes.map((s, i) => ({
    id: s.id,
    x: (i % cols) * cellW,
    y: Math.floor(i / cols) * cellH,
  }));
}
