/**
 * StageFlow — textual DAG with edge-kind glyphs. B&W-safe (research D2).
 *
 *   →  forward
 *   ⤳  skip (conditional bypass)
 *   ↩  back (rejection)
 *   ‖  parallel branch indicator
 *
 * In instance mode, each stage row shows its current state (active/submitted/skipped/...).
 */
import type { SnapshotEdge, SnapshotNode, StageCurrentState, StageState } from "@axon/shared-types";

type Props = {
  nodes: SnapshotNode[];
  edges: SnapshotEdge[];
  stageStates: Map<string, StageCurrentState>; // empty Map in blueprint mode
};

const STATE_GLYPHS: Record<StageState, string> = {
  pending: "○",
  active: "●",
  submitted: "✓",
  skipped: "⤳",
  rejected: "✗",
  invalidated: "↻",
};

function plainConditionDescription(edge: SnapshotEdge): string | null {
  if (!edge.condition || !Array.isArray(edge.condition.conditions) || edge.condition.conditions.length === 0) {
    return null;
  }
  const parts = edge.condition.conditions
    .map((c: unknown) => {
      const obj = c as { field?: string; operator?: string; value?: unknown };
      if (!obj.field || !obj.operator) return null;
      const op =
        obj.operator === "equals" ? "is"
        : obj.operator === "not_equals" ? "is not"
        : obj.operator;
      return `${obj.field} ${op} ${JSON.stringify(obj.value ?? null)}`;
    })
    .filter((s): s is string => !!s);
  if (parts.length === 0) return null;
  const joiner = edge.condition.logic === "OR" ? " OR " : " AND ";
  return `if ${parts.join(joiner)}`;
}

export function StageFlow({ nodes, edges, stageStates }: Props) {
  const isInstance = stageStates.size > 0;

  // Outgoing-edges map for inline display per node.
  const outByRef = new Map<string, SnapshotEdge[]>();
  for (const e of edges) {
    const arr = outByRef.get(e.fromRef) ?? [];
    arr.push(e);
    outByRef.set(e.fromRef, arr);
  }

  return (
    <section>
      <h2>Stage flow</h2>
      <ol style={{ listStyle: "decimal inside", margin: 0, padding: 0 }}>
        {nodes.map((n) => {
          const state = stageStates.get(n.ref);
          const stateGlyph = state ? STATE_GLYPHS[state.state] : "○";
          const stateName = state?.state ?? "pending";
          const outs = outByRef.get(n.ref) ?? [];

          return (
            <li key={n.ref} style={{ marginBottom: "1.5mm" }}>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "2mm", alignItems: "baseline" }}>
                <span className="glyph" title={stateName}>
                  {stateGlyph}
                </span>
                <span className="bilingual">
                  <strong>{n.label}</strong>
                  {n.labelAr && (
                    <span className="bilingual-ar" dir="rtl" lang="ar">
                      {n.labelAr}
                    </span>
                  )}
                </span>
                {n.ownerResolver && n.ownerResolver.type === "role" && (
                  <span style={{ fontSize: "8.5pt", color: "#555" }}>
                    owner: <code>{n.ownerResolver.roleKey}</code>
                  </span>
                )}
                {n.isTerminal && <span className="badge">terminal</span>}
                {n.joinBehaviour && <span style={{ fontSize: "8.5pt", color: "#555" }}>{n.joinBehaviour}</span>}
                {isInstance && state && state.state === "active" && state.ownerName && (
                  <span style={{ fontSize: "8.5pt", color: "#555" }}>→ {state.ownerName}</span>
                )}
              </div>
              {/* Outgoing edges */}
              {outs.length > 0 && (
                <div style={{ paddingLeft: "8mm", fontSize: "8.5pt", color: "#444" }}>
                  {outs.map((e, i) => {
                    const glyph = e.kind === "forward" ? "→" : e.kind === "skip" ? "⤳" : "↩";
                    const cond = plainConditionDescription(e);
                    const inv = e.invalidatesDownstream && e.invalidatesDownstream.length > 0
                      ? ` (invalidates ${e.invalidatesDownstream.join(", ")})`
                      : "";
                    return (
                      <div key={i}>
                        <span className="glyph">{glyph}</span> {e.toRef}
                        {e.trigger !== "on_submit" && <span> [{e.trigger}]</span>}
                        {cond && <span> {cond}</span>}
                        {inv && <span>{inv}</span>}
                      </div>
                    );
                  })}
                </div>
              )}
              {/* Skip reason (instance mode) */}
              {isInstance && state?.state === "skipped" && state.skipReason && (
                <div style={{ paddingLeft: "8mm", fontSize: "8.5pt", color: "#555", fontStyle: "italic" }}>
                  skipped: {state.skipReason}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
