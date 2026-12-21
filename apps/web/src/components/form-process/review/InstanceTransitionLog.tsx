/**
 * InstanceTransitionLog — read-only table of currentState.transitionLog[].
 * Single column, compact. Instance mode only.
 */
import type { ReviewTransitionLogEntry } from "@axon/shared-types";

type Props = { log: ReviewTransitionLogEntry[] };

const KIND_GLYPH: Record<ReviewTransitionLogEntry["kind"], string> = {
  forward: "→",
  skip: "⤳",
  back: "↩",
};

export function InstanceTransitionLog({ log }: Props) {
  if (log.length === 0) {
    return (
      <section>
        <h2>Transition log</h2>
        <p style={{ fontSize: "9pt", color: "#555", fontStyle: "italic" }}>
          No transitions yet — instance just launched.
        </p>
      </section>
    );
  }

  return (
    <section>
      <h2>Transition log</h2>
      <table>
        <thead>
          <tr>
            <th style={{ width: "20%" }}>At</th>
            <th style={{ width: "8%" }}>Kind</th>
            <th>From → to</th>
            <th style={{ width: "20%" }}>Actor</th>
            <th>Note</th>
          </tr>
        </thead>
        <tbody>
          {log.map((entry, i) => (
            <tr key={i}>
              <td>{new Date(entry.at).toISOString().replace("T", " ").slice(0, 16)}</td>
              <td>
                <span className="glyph">{KIND_GLYPH[entry.kind]}</span> {entry.kind}
              </td>
              <td>
                {entry.fromRef ? (
                  <>
                    {entry.fromRef} <span className="glyph">→</span> {entry.toRef}
                  </>
                ) : (
                  <em>(launch)</em>
                )}
              </td>
              <td>{entry.actorName ?? "—"}</td>
              <td style={{ fontSize: "8.5pt" }}>{entry.note ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
