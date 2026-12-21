/**
 * ReviewDocumentHeader — process metadata block. Same component renders
 * both modes; instance mode passes additional fields (masterRecordName,
 * triggeredBy*, documentStatus, frozenAt).
 *
 * Spec: 052-process-review-page (FR-003 first row, FR-007 bilingual).
 */

type Props = {
  mode: "blueprint" | "instance";
  templateName: string;
  templateNameAr: string | null;
  status: string;                    // template status (blueprint) OR instance status
  slaHours: number;
  nameTemplate: string | null;
  masterRecordName: string | null;
  triggeredByName: string | null;
  triggeredAt: string | null;
  lastUpdatedAt: string;
  documentStatus: "active" | "frozen" | null;
  frozenAt: string | null;
};

function fmtDate(iso: string | null): string {
  if (!iso) return "—";
  return new Date(iso).toISOString().slice(0, 10);
}

export function ReviewDocumentHeader(p: Props) {
  return (
    <header>
      <h1>
        <span className="bilingual">
          <span>{p.templateName}</span>
          {p.templateNameAr && (
            <span className="bilingual-ar" dir="rtl" lang="ar">
              {p.templateNameAr}
            </span>
          )}
        </span>
      </h1>

      <div style={{ display: "flex", flexWrap: "wrap", gap: "4mm", fontSize: "9.5pt", marginBottom: "2mm" }}>
        <span>
          <strong>Mode:</strong> {p.mode === "blueprint" ? "Blueprint (template review)" : "Instance (live tracking)"}
        </span>
        <span>
          <strong>Status:</strong> {p.status}
        </span>
        <span>
          <strong>SLA:</strong> {p.slaHours}h
        </span>
        <span>
          <strong>Updated:</strong> {fmtDate(p.lastUpdatedAt)}
        </span>
      </div>

      {p.mode === "instance" && (
        <div style={{ display: "flex", flexWrap: "wrap", gap: "4mm", fontSize: "9.5pt", marginBottom: "2mm" }}>
          {p.masterRecordName && (
            <span>
              <strong>Record:</strong> {p.masterRecordName}
            </span>
          )}
          {p.triggeredByName && (
            <span>
              <strong>Launched by:</strong> {p.triggeredByName}
            </span>
          )}
          {p.triggeredAt && (
            <span>
              <strong>Launched at:</strong> {fmtDate(p.triggeredAt)}
            </span>
          )}
          {p.documentStatus === "frozen" && (
            <span className="badge badge-frozen">Frozen on {fmtDate(p.frozenAt)}</span>
          )}
        </div>
      )}

      {p.nameTemplate && (
        <div style={{ fontSize: "8.5pt", color: "#555", marginBottom: "2mm" }}>
          Master-record name pattern:{" "}
          <code style={{ background: "#f1f1f1", padding: "0 0.5mm" }}>{p.nameTemplate}</code>
        </div>
      )}
    </header>
  );
}
