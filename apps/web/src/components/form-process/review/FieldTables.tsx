/**
 * FieldTables — per-stage form field listing. In instance mode, shows submitted
 * values inline (truncated to single line per spec edge case).
 */
import type { SnapshotForm, SnapshotNode, SnapshotOptionSource } from "@axon/shared-types";

type FieldDef = {
  key: string;
  label?: string;
  labelAr?: string | null;
  type?: string;
  required?: boolean;
  optionSourceId?: string;
  options?: unknown[];
  cascadeRules?: Array<{ filterColumn?: string; parentFieldKey?: string; operator?: string }>;
};

type Props = {
  nodes: SnapshotNode[];
  forms: SnapshotForm[];
  optionSources: SnapshotOptionSource[];
  submittedValuesByStage: Map<string, Record<string, unknown>>; // empty in blueprint mode
};

const MAX_VALUE_PREVIEW = 60;

function truncate(s: string, max: number = MAX_VALUE_PREVIEW): string {
  if (s.length <= max) return s;
  return s.slice(0, max - 1) + "…";
}

function previewValue(v: unknown): string {
  if (v == null) return "—";
  if (Array.isArray(v)) return truncate(v.map((x) => String(x)).join(", "));
  if (typeof v === "object") return truncate(JSON.stringify(v));
  return truncate(String(v));
}

export function FieldTables({ nodes, forms, optionSources, submittedValuesByStage }: Props) {
  const formById = new Map(forms.map((f) => [f.id, f]));
  const osById = new Map(optionSources.map((o) => [o.id, o]));
  const isInstance = submittedValuesByStage.size > 0;

  return (
    <section>
      <h2>Stage forms — fields</h2>
      {nodes.map((n) => {
        const form = formById.get(n.formId);
        if (!form) {
          return (
            <div key={n.ref} style={{ marginBottom: "2mm" }}>
              <h3>{n.label}</h3>
              <div className="warning">Form for stage "{n.ref}" not found in snapshot.</div>
            </div>
          );
        }
        const fields = (Array.isArray(form.fields) ? form.fields : []) as FieldDef[];
        const submittedValues = submittedValuesByStage.get(n.ref);

        return (
          <div key={n.ref} style={{ marginBottom: "2.5mm" }}>
            <h3>
              <span className="bilingual">
                <span>{n.label}</span>
                {n.labelAr && (
                  <span className="bilingual-ar" dir="rtl" lang="ar">
                    {n.labelAr}
                  </span>
                )}
              </span>
              <span style={{ fontSize: "8.5pt", color: "#666", fontWeight: 400, marginLeft: "2mm" }}>
                ({fields.length} field{fields.length === 1 ? "" : "s"} • form: {form.slug})
              </span>
            </h3>
            <table>
              <thead>
                <tr>
                  <th style={{ width: "22%" }}>Key</th>
                  <th>Label</th>
                  <th style={{ width: "12%" }}>Type</th>
                  <th style={{ width: "8%" }}>Required</th>
                  <th>Source / cascade{isInstance ? " / submitted" : ""}</th>
                </tr>
              </thead>
              <tbody>
                {fields.map((f) => {
                  const os = f.optionSourceId ? osById.get(f.optionSourceId) : null;
                  const cascade = f.cascadeRules?.[0];
                  const cascadeStr = cascade
                    ? `cascaded by ${cascade.parentFieldKey} ${cascade.operator ?? "equals"} ${cascade.filterColumn ?? "?"}`
                    : null;
                  const submittedV = submittedValues?.[f.key];
                  return (
                    <tr key={f.key}>
                      <td>
                        <code>{f.key}</code>
                      </td>
                      <td>
                        <span className="bilingual">
                          <span>{f.label ?? f.key}</span>
                          {f.labelAr && (
                            <span className="bilingual-ar" dir="rtl" lang="ar">
                              {f.labelAr}
                            </span>
                          )}
                        </span>
                      </td>
                      <td>{f.type ?? "—"}</td>
                      <td style={{ textAlign: "center" }}>{f.required ? "●" : "○"}</td>
                      <td>
                        {os && <div>source: {os.name}</div>}
                        {f.options && Array.isArray(f.options) && (
                          <div style={{ fontSize: "8.5pt", color: "#555" }}>
                            inline: {truncate(f.options.join(", "), 50)}
                          </div>
                        )}
                        {cascadeStr && (
                          <div style={{ fontSize: "8.5pt", color: "#555" }}>{cascadeStr}</div>
                        )}
                        {isInstance && submittedV !== undefined && (
                          <div style={{ fontSize: "8.5pt", marginTop: "0.5mm" }}>
                            <strong>submitted:</strong> {previewValue(submittedV)}
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        );
      })}
    </section>
  );
}
