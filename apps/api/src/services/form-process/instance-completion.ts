import type { FormProcessEdgeDef, FormProcessNodeDef, NodeState } from "@axon/shared-types";

type Node = Pick<FormProcessNodeDef, "ref" | "isTerminal">;
type Edge = Pick<FormProcessEdgeDef, "fromRef" | "toRef" | "kind">;

const nextRefs = (edges: Edge[], ref: string): string[] =>
  edges.filter((e) => e.fromRef === ref && (e.kind === "forward" || e.kind === "skip")).map((e) => e.toRef);

/** The last stages a stage can still lead to, itself when nothing follows it. */
function endsFrom(edges: Edge[], ref: string, seen = new Set<string>()): string[] {
  if (seen.has(ref)) return [];
  seen.add(ref);
  const next = nextRefs(edges, ref);
  return next.length === 0 ? [ref] : next.flatMap((to) => endsFrom(edges, to, seen));
}

/**
 * Is the process finished after a step? Yes when an end is reached and no open stage can still
 * lead to an end that is not.
 *
 * - The stages after a stage decide whether it is an end. The `isTerminal` mark counts for a stage
 *   with stages after it only when none of them opened: older templates carry it on their first stage.
 * - A branch that was not taken stays `pending` and does not keep the process open.
 * - A second way to an end that is already reached (`wait_any`) does not keep it open either.
 */
export function isProcessFinished(nodes: Node[], edges: Edge[], nodeStates: Pick<NodeState, "ref" | "status">[]): boolean {
  const statusOf = new Map(nodeStates.map((s) => [s.ref, s.status]));
  const reached = (ref: string): boolean => statusOf.get(ref) === "completed" || statusOf.get(ref) === "skipped";
  const open = nodeStates.filter((s) => s.status === "active" || s.status === "blocked");
  if (open.some((s) => !endsFrom(edges, s.ref).every(reached))) return false;

  const ends = nodes.filter((n) => nextRefs(edges, n.ref).length === 0);
  return (
    [...ends, ...nodes.filter((n) => n.isTerminal)].some((n) => statusOf.get(n.ref) === "completed") ||
    (ends.length > 0 && ends.every((n) => reached(n.ref)))
  );
}
