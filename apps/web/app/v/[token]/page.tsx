"use client";

// 058 US 13 — public read-only view route. Outside (app)/ so no Clerk + no sidebar.
import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import { dateText, formatFieldDisplayText, type BaseField } from "@axon/shared-types";
import { Loader2, Share2 } from "lucide-react";
import { API_URL } from "../../../src/lib/api-url";

type Payload = {
  view: { id: string; name: string };
  fields: BaseField[];
  /** Names instead of ids: the server fills them in. */
  records: { id: string; values: Record<string, unknown> }[];
};

export default function PublicSharePage() {
  const params = useParams<{ token: string }>();
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!params?.token) return;
    void (async () => {
      try {
        const r = await fetch(`${API_URL}/v/${params.token}`);
        if (r.status === 404) {
          setError("This share link is no longer available.");
          setLoading(false);
          return;
        }
        if (!r.ok) {
          setError("Failed to load shared view.");
          setLoading(false);
          return;
        }
        const body = (await r.json()) as { data: Payload };
        setData(body.data);
      } catch {
        setError("Failed to load shared view.");
      } finally {
        setLoading(false);
      }
    })();
  }, [params?.token]);

  if (loading) {
    return (
      <div className="min-h-screen bg-bg flex items-center justify-center">
        <Loader2 className="animate-spin text-text-muted" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="min-h-screen bg-bg text-text flex flex-col items-center justify-center gap-3 p-6">
        <Share2 size={28} className="text-text-muted/50" />
        <p className="text-sm text-text-muted text-center max-w-sm">{error ?? "Not found"}</p>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-bg text-text">
      <header className="px-6 py-4 border-b border-border flex items-center justify-between">
        <div>
          <p className="text-[10px] uppercase tracking-wider text-text-muted">Shared view</p>
          <h1 className="text-lg font-semibold text-text">{data.view.name}</h1>
        </div>
        <span className="text-[10px] text-text-muted">read-only</span>
      </header>
      <main className="p-6">
        <div className="border border-border rounded-xl overflow-auto bg-surface">
          <table className="min-w-max text-sm">
            <thead className="bg-surface-2">
              <tr>
                {data.fields.map((f) => (
                  <th key={f.id} className="text-left px-3 py-2 font-medium text-text-muted whitespace-nowrap">
                    {f.name}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.records.length === 0 ? (
                <tr>
                  <td colSpan={data.fields.length} className="px-3 py-8 text-center text-text-muted">
                    No records.
                  </td>
                </tr>
              ) : (
                data.records.map((r) => (
                  <tr key={r.id} className="border-t border-border hover:bg-surface-2/40">
                    {data.fields.map((f) => (
                      <td key={f.id} className="px-3 py-1.5 text-text whitespace-nowrap">
                        {renderValue(r.values[f.id], f)}
                      </td>
                    ))}
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </main>
    </div>
  );
}

function renderValue(v: unknown, field: BaseField): string {
  if (v === null || v === undefined || v === "") return "—";
  if (field.type === "checkbox") return v ? "Yes" : "No";
  if (field.type === "date" || field.type === "datetime") return dateText(field.type, v);
  if (field.type === "attachment") return formatFieldDisplayText(v, field) || "—";
  if (Array.isArray(v)) return v.map((x) => renderValue(x, field)).join(", ") || "—";
  if (typeof v === "object") return formatFieldDisplayText(v, field) || "—";
  return String(v);
}
