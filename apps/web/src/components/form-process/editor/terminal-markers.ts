import type { SpecEdge, SpecNode } from "./FormProcessEditor";

/**
 * Terminal markers follow topology: a stage with a forward/skip edge out is not
 * an end; leaf stages (no such outgoing edge) are ends.
 */
export function reconcileTerminalMarkers(nodes: SpecNode[], edges: SpecEdge[]): SpecNode[] {
  const outgoing = new Set(
    edges.filter((e) => e.kind === "forward" || e.kind === "skip").map((e) => e.fromRef),
  );
  return nodes.map((n) => ({
    ...n,
    isTerminal: !outgoing.has(n.ref),
  }));
}
