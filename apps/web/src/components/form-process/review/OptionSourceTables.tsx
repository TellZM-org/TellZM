/**
 * OptionSourceTables — per-source listing with bilingual name, row count,
 * first N entries, and truncation indicator. Renders empty-source warning
 * when rowCount is 0.
 */
import type { SnapshotOptionSource } from "@axon/shared-types";

type Props = { optionSources: SnapshotOptionSource[] };

const SHOW_ROWS = 10; // truncate beyond this — research D2 / spec FR-007

type OptionItem = {
  value?: string;
  label?: string;
  labelAr?: string;
  active?: boolean;
  extra?: Record<string, unknown>;
};

export function OptionSourceTables({ optionSources }: Props) {
  if (optionSources.length === 0) return null;

  return (
    <section>
      <h2>Option sources</h2>
      {optionSources.map((os) => {
        const opts = (Array.isArray(os.options) ? os.options : []) as OptionItem[];
        const visible = opts.slice(0, SHOW_ROWS);
        const remaining = opts.length - visible.length;
        const isEmpty = os.rowCount === 0;

        return (
          <div key={os.id} style={{ marginBottom: "2mm" }}>
            <h3>
              <span className="bilingual">
                <span>{os.name}</span>
                {os.nameAr && (
                  <span className="bilingual-ar" dir="rtl" lang="ar">
                    {os.nameAr}
                  </span>
                )}
              </span>
              <span style={{ fontSize: "8.5pt", color: "#666", fontWeight: 400, marginLeft: "2mm" }}>
                ({os.type} • {os.rowCount} option{os.rowCount === 1 ? "" : "s"})
              </span>
            </h3>

            {isEmpty ? (
              <div className="warning">No options yet — populate before publishing.</div>
            ) : (
              <>
                <table>
                  <thead>
                    <tr>
                      <th style={{ width: "30%" }}>Value</th>
                      <th>Label</th>
                      <th>Extras</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map((opt, i) => (
                      <tr key={i}>
                        <td>
                          <code>{String(opt.value ?? "")}</code>
                        </td>
                        <td>
                          <span className="bilingual">
                            <span>{opt.label ?? "—"}</span>
                            {opt.labelAr && (
                              <span className="bilingual-ar" dir="rtl" lang="ar">
                                {opt.labelAr}
                              </span>
                            )}
                          </span>
                        </td>
                        <td style={{ fontSize: "8.5pt" }}>
                          {opt.extra
                            ? Object.entries(opt.extra)
                                .map(([k, v]) => `${k}=${String(v)}`)
                                .join(", ")
                            : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {remaining > 0 && (
                  <p className="truncation-indicator">
                    showing {visible.length} of {os.rowCount} — see option sources UI for full list
                  </p>
                )}
              </>
            )}
          </div>
        );
      })}
    </section>
  );
}
