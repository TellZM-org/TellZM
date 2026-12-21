"use client";

// 058 US 9 — paste / upload / map / dry-run / commit dialog.
import { useEffect, useMemo, useState } from "react";
import { X, Upload, AlertTriangle, Loader2, ArrowRight, CheckCircle2, Info } from "lucide-react";
import type { BaseField, FieldValue, FieldType } from "@axon/shared-types";
import {
  parseCsv,
  guessFieldType,
  coerceRow,
  MAX_IMPORT_ROWS,
  type RelationMatchSetting,
} from "./helpers/csvImport";
import { api } from "../../lib/api-client";

/** Field types the user can create through this dialog for an unmatched
 *  header. Relation / attachment / checklist / formula etc. are intentionally
 *  excluded — they need richer config that doesn't belong inline. */
type CreatableFieldType = "text" | "long_text" | "number" | "date" | "datetime" | "checkbox" | "url" | "email";

const CREATABLE_FIELD_TYPES: CreatableFieldType[] = [
  "text", "long_text", "number", "date", "datetime", "checkbox", "url", "email",
];

type Props = {
  fields: BaseField[];
  /** Used to fetch linked-record indices for relation match-by mode. */
  availableTargetTables?: Array<{ id: string; name: string }>;
  onClose: () => void;
  onCreateField: (data: { name: string; type: CreatableFieldType }) => Promise<BaseField>;
  onCommit: (
    rows: Array<Record<string, FieldValue>>,
    options: { autoCreateSelectOptions: boolean },
  ) => Promise<{ created: number; failed: number }>;
};

type Step = "source" | "map" | "review" | "commit";

export function ImportCsvDialog({ fields, onClose, onCreateField, onCommit }: Props) {
  const [step, setStep] = useState<Step>("source");
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [headers, setHeaders] = useState<string[]>([]);
  const [rows, setRows] = useState<Record<string, string>[]>([]);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [createNew, setCreateNew] = useState<Record<string, CreatableFieldType | "">>({});
  const [autoCreateSelect, setAutoCreateSelect] = useState(false);
  /** Per-relation-field-id: which target field to match by ("id" or a fieldId
   *  on the target table). Lookup index is fetched lazily on first use. */
  const [relationMatchBy, setRelationMatchBy] = useState<Record<string, string>>({});
  const [relationIndexes, setRelationIndexes] = useState<Record<string, Map<string, string>>>({});
  /** Lazy-loaded target-table schemas keyed by targetTableId. Used to populate
   *  the "match by" dropdown with the linked table's field choices. */
  const [targetSchemas, setTargetSchemas] = useState<
    Record<string, Array<{ id: string; name: string; type: string }>>
  >({});
  const [dryRun, setDryRun] = useState<ReturnType<typeof coerceRow>[]>([]);
  const [progress, setProgress] = useState<{ created: number; failed: number } | null>(null);
  const [working, setWorking] = useState(false);

  const fieldByName = useMemo(() => {
    const m = new Map<string, BaseField>();
    for (const f of fields) m.set(f.name.toLowerCase(), f);
    return m;
  }, [fields]);

  const fieldById = useMemo(() => new Map(fields.map((f) => [f.id, f])), [fields]);

  // True when the user has mapped at least one CSV column. Used to surface the
  // "walk-through" banner when auto-mapping found nothing (e.g. CSV has no
  // header row or names diverged from the field schema).
  const mappedCount = Object.values(mapping).filter(Boolean).length;
  const allUnmapped = headers.length > 0 && mappedCount === 0;

  /** Lazy-load the target table's schema (only when the user first picks a
   *  relation column in the mapping screen). Cached by targetTableId. */
  const ensureTargetSchema = async (targetTableId: string): Promise<void> => {
    if (targetSchemas[targetTableId]) return;
    try {
      const t = await api.get<{ fields: Array<{ id: string; name: string; type: string }> }>(
        `/base-tables/${targetTableId}`,
      );
      setTargetSchemas((prev) => ({ ...prev, [targetTableId]: t.fields }));
    } catch {
      // Failure here just leaves the dropdown empty — the user can still match by id.
    }
  };

  // Fetch schemas for every mapped relation field on entering the mapping screen.
  useEffect(() => {
    for (const fieldId of Object.values(mapping)) {
      const f = fieldById.get(fieldId);
      if (f && f.type === "relation") {
        const cfg = f.config as { type: "relation"; targetTableId: string };
        if (cfg.targetTableId) void ensureTargetSchema(cfg.targetTableId);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mapping]);

  /**
   * Lazy-load the target table's records and build a value → recordId index
   * for the chosen `matchBy` field. Cached in `relationIndexes` keyed by
   * `<relationFieldId>:<matchByFieldId>` so repeated picks don't re-fetch.
   */
  const ensureRelationIndex = async (
    relationFieldId: string,
    matchByFieldId: string,
  ): Promise<void> => {
    const cacheKey = `${relationFieldId}:${matchByFieldId}`;
    if (relationIndexes[cacheKey]) return;
    const rf = fieldById.get(relationFieldId);
    if (!rf || rf.type !== "relation") return;
    const cfg = rf.config as { type: "relation"; targetTableId: string };
    const targetTableId = cfg.targetTableId;
    if (!targetTableId) return;
    setWorking(true);
    try {
      // Hard cap mirrors useBaseRecords default. For larger tables the user
      // must match by id instead.
      const page = await api.get<{ items: Array<{ id: string; values: Record<string, unknown> }> }>(
        `/base-tables/${targetTableId}/records?limit=5000`,
      );
      const idx = new Map<string, string>();
      for (const r of page.items) {
        const raw = r.values?.[matchByFieldId];
        if (raw === null || raw === undefined || raw === "") continue;
        const key = String(raw).toLowerCase();
        // First write wins so duplicates surface a clear "ambiguous" error
        // only on the import row that actually uses the value.
        if (!idx.has(key)) idx.set(key, r.id);
      }
      setRelationIndexes((prev) => ({ ...prev, [cacheKey]: idx }));
    } catch (e) {
      setError(`Failed to load lookup index for ${rf.name}: ${e instanceof Error ? e.message : "fetch error"}`);
    } finally {
      setWorking(false);
    }
  };

  const parseSource = () => {
    setError(null);
    try {
      const parsed = parseCsv(text);
      if (parsed.rows.length > MAX_IMPORT_ROWS) {
        setError(`Too many rows (${parsed.rows.length}) — split your file (max ${MAX_IMPORT_ROWS} per import).`);
        return;
      }
      if (parsed.rows.length === 0) {
        setError("Empty CSV — nothing to import.");
        return;
      }
      setHeaders(parsed.headers);
      setRows(parsed.rows);
      // Auto-map by header name.
      const map: Record<string, string> = {};
      for (const h of parsed.headers) {
        const f = fieldByName.get(h.toLowerCase());
        if (f) map[h] = f.id;
      }
      setMapping(map);
      setStep("map");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Parse failed");
    }
  };

  const onFile = async (file: File) => {
    const t = await file.text();
    setText(t);
  };

  const advanceToReview = async () => {
    setError(null);
    setWorking(true);
    try {
      // Create any "new" fields the user opted in to.
      const updatedFields = [...fields];
      for (const [header, type] of Object.entries(createNew)) {
        if (!type) continue;
        if (mapping[header]) continue; // already mapped to existing
        const created = await onCreateField({ name: header, type });
        updatedFields.push(created);
        setMapping((prev) => ({ ...prev, [header]: created.id }));
        mapping[header] = created.id;
      }
      // Build relationSettings from the user's matchBy choices.
      const relationSettings: Record<string, RelationMatchSetting> = {};
      for (const [relationFieldId, matchByFieldId] of Object.entries(relationMatchBy)) {
        if (!matchByFieldId || matchByFieldId === "id") continue;
        await ensureRelationIndex(relationFieldId, matchByFieldId);
        const idx = relationIndexes[`${relationFieldId}:${matchByFieldId}`];
        if (idx) relationSettings[relationFieldId] = { matchBy: matchByFieldId, index: idx };
      }
      // Run dry-run.
      const results = rows.map((r, i) =>
        coerceRow(r, mapping, updatedFields, i + 1, {
          autoCreateSelectOptions: autoCreateSelect,
          relationSettings,
        }),
      );
      setDryRun(results);
      setStep("review");
    } catch (e) {
      setError(e instanceof Error ? e.message : "Field creation failed");
    } finally {
      setWorking(false);
    }
  };

  const commit = async () => {
    setStep("commit");
    setWorking(true);
    try {
      const ok = dryRun.filter((r) => r.errors.length === 0);
      const result = await onCommit(
        ok.map((r) => r.values),
        { autoCreateSelectOptions: autoCreateSelect },
      );
      setProgress(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Import failed");
    } finally {
      setWorking(false);
    }
  };

  const errorRows = dryRun.filter((r) => r.errors.length > 0);
  const okRows = dryRun.filter((r) => r.errors.length === 0);

  return (
    <div className="fixed inset-0 z-[80] flex items-center justify-center bg-black/40 backdrop-blur-sm">
      <div className="w-[640px] max-w-full max-h-[80vh] flex flex-col bg-surface border border-border rounded-xl shadow-2xl">
        <header className="flex items-center justify-between px-4 py-3 border-b border-border">
          <h2 className="text-sm font-semibold text-text">Import CSV</h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-surface-2 text-text-muted"
          >
            <X size={14} />
          </button>
        </header>

        <div className="flex-1 overflow-y-auto p-4 space-y-3">
          {error && (
            <div className="text-xs text-danger bg-danger/10 border border-danger/30 rounded p-2 flex items-start gap-2">
              <AlertTriangle size={12} className="shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}

          {step === "source" && (
            <>
              <p className="text-xs text-text-muted">
                Paste CSV text below or upload a file. Max {MAX_IMPORT_ROWS.toLocaleString()} rows per import.
              </p>
              <textarea
                value={text}
                onChange={(e) => setText(e.target.value)}
                placeholder="paste,csv,here
1,a,b"
                rows={10}
                className="w-full px-2 py-1.5 text-xs bg-bg border border-border rounded text-text font-mono focus:outline-none focus:border-accent"
              />
              <label className="inline-flex items-center gap-1.5 px-2 py-1 text-xs text-text-muted hover:text-text cursor-pointer">
                <Upload size={11} />
                <input
                  type="file"
                  accept=".csv,text/csv"
                  onChange={(e) => e.target.files?.[0] && void onFile(e.target.files[0])}
                  className="hidden"
                />
                Upload .csv file
              </label>
            </>
          )}

          {step === "map" && (
            <>
              {allUnmapped ? (
                <div className="text-xs text-info bg-info/10 border border-info/30 rounded p-2 flex items-start gap-2">
                  <Info size={12} className="shrink-0 mt-0.5" />
                  <div>
                    <strong>None of your CSV columns match an existing field.</strong>
                    {" "}Walk through each row below — for every column pick a destination field
                    (or pick a type under "Create new" to add it to the table). Columns you skip
                    won't be imported. {rows.length.toLocaleString()} rows detected.
                  </div>
                </div>
              ) : (
                <p className="text-xs text-text-muted">
                  Map each CSV column to a field. {rows.length.toLocaleString()} rows detected.{" "}
                  {mappedCount} of {headers.length} columns auto-matched.
                </p>
              )}
              <table className="w-full text-xs border border-border rounded">
                <thead className="bg-surface-2 text-text-muted">
                  <tr>
                    <th className="text-left px-2 py-1">CSV column</th>
                    <th className="text-left px-2 py-1">Maps to</th>
                  </tr>
                </thead>
                <tbody>
                  {headers.map((h) => {
                    const sample = rows.slice(0, 50).map((r) => r[h] ?? "");
                    const guess = guessFieldType(sample);
                    const mappedFieldId = mapping[h];
                    const mappedField = mappedFieldId ? fieldById.get(mappedFieldId) : undefined;
                    const isRelation = mappedField?.type === "relation";
                    const targetTableId = isRelation
                      ? (mappedField!.config as { targetTableId?: string }).targetTableId
                      : undefined;
                    const targetFields = targetTableId ? targetSchemas[targetTableId] ?? [] : [];
                    const matchBy = mappedField ? (relationMatchBy[mappedField.id] ?? "id") : "id";
                    return (
                      <tr key={h} className="border-t border-border">
                        <td className="px-2 py-1 text-text font-medium align-top">{h}</td>
                        <td className="px-2 py-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <select
                              value={mapping[h] ?? ""}
                              onChange={(e) => {
                                setMapping((prev) => ({ ...prev, [h]: e.target.value }));
                                setCreateNew((prev) => ({ ...prev, [h]: "" }));
                              }}
                              className="px-1.5 py-1 text-xs bg-bg border border-border rounded text-text"
                            >
                              <option value="">— skip —</option>
                              {fields.map((f) => (
                                <option key={f.id} value={f.id}>
                                  {f.name} ({f.type})
                                </option>
                              ))}
                            </select>
                            {!mapping[h] && (
                              <select
                                value={createNew[h] ?? ""}
                                onChange={(e) =>
                                  setCreateNew((prev) => ({
                                    ...prev,
                                    [h]: e.target.value as CreatableFieldType | "",
                                  }))
                                }
                                className="px-1.5 py-1 text-xs bg-bg border border-border rounded text-text-muted"
                                title="Or create a new field of this type"
                              >
                                <option value="">…or create new</option>
                                {CREATABLE_FIELD_TYPES.map((t) => (
                                  <option key={t} value={t}>create as {t}</option>
                                ))}
                              </select>
                            )}
                            {isRelation && mappedField && (
                              <select
                                value={matchBy}
                                onChange={(e) =>
                                  setRelationMatchBy((prev) => ({ ...prev, [mappedField.id]: e.target.value }))
                                }
                                className="px-1.5 py-1 text-xs bg-bg border border-accent/40 rounded text-text"
                                title="How to resolve the CSV value to a target record"
                              >
                                <option value="id">match by: record id</option>
                                {targetFields
                                  .filter((tf) => ["text", "long_text", "number", "email", "url"].includes(tf.type))
                                  .map((tf) => (
                                    <option key={tf.id} value={tf.id}>match by: {tf.name}</option>
                                  ))}
                              </select>
                            )}
                            <span className="text-[10px] text-text-muted">
                              guessed: {guess}
                            </span>
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <label className="inline-flex items-center gap-1.5 text-xs text-text">
                <input
                  type="checkbox"
                  checked={autoCreateSelect}
                  onChange={(e) => setAutoCreateSelect(e.target.checked)}
                />
                Auto-create select options that don't exist yet
              </label>
            </>
          )}

          {step === "review" && (
            <>
              <div className="text-xs text-text-muted">
                {okRows.length.toLocaleString()} rows ready · {errorRows.length.toLocaleString()} errors
              </div>
              {errorRows.length > 0 && (
                <div className="border border-warning/30 bg-warning/5 rounded p-2 max-h-48 overflow-y-auto">
                  <div className="text-[10px] uppercase tracking-wide text-warning mb-1">
                    Errors (will be skipped on commit)
                  </div>
                  <ul className="text-[11px] space-y-0.5">
                    {errorRows.slice(0, 100).map((r) => (
                      <li key={r.rowIndex} className="text-text">
                        <code className="text-text-muted">row {r.rowIndex}:</code>{" "}
                        {r.errors.map((e, i) => (
                          <span key={i} className="ml-1">
                            <code className="text-text-muted">{e.fieldId.slice(-6)}</code> {e.reason}
                            {i < r.errors.length - 1 ? "; " : ""}
                          </span>
                        ))}
                      </li>
                    ))}
                    {errorRows.length > 100 && (
                      <li className="text-text-muted italic">
                        +{errorRows.length - 100} more errors not shown
                      </li>
                    )}
                  </ul>
                </div>
              )}
            </>
          )}

          {step === "commit" && (
            <div className="text-center py-8">
              {working ? (
                <>
                  <Loader2 className="animate-spin mx-auto mb-2 text-accent" size={24} />
                  <p className="text-sm text-text">Importing…</p>
                </>
              ) : progress ? (
                <>
                  <CheckCircle2 className="mx-auto mb-2 text-success" size={28} />
                  <p className="text-sm text-text">
                    Imported {progress.created.toLocaleString()} records.
                  </p>
                  {progress.failed > 0 && (
                    <p className="text-xs text-warning mt-1">
                      {progress.failed} failed during commit.
                    </p>
                  )}
                </>
              ) : null}
            </div>
          )}
        </div>

        <footer className="flex items-center justify-between gap-2 px-4 py-3 border-t border-border">
          <button
            type="button"
            onClick={onClose}
            className="text-xs px-3 py-1.5 rounded border border-border text-text-muted hover:text-text hover:bg-surface-2"
          >
            {step === "commit" && progress ? "Done" : "Cancel"}
          </button>
          <div className="flex items-center gap-2">
            {step === "source" && (
              <button
                type="button"
                onClick={parseSource}
                disabled={!text.trim()}
                className="inline-flex items-center gap-1 text-xs px-3 py-1.5 rounded bg-accent text-white hover:bg-accent-hover disabled:opacity-50"
              >
                Parse <ArrowRight size={12} />
              </button>
            )}
            {step === "map" && (
              <button
                type="button"
                onClick={() => void advanceToReview()}
                disabled={working}
                className="inline-flex items-center gap-1 text-xs px-3 py-1.5 rounded bg-accent text-white hover:bg-accent-hover disabled:opacity-50"
              >
                {working ? <Loader2 size={11} className="animate-spin" /> : <>Dry run <ArrowRight size={12} /></>}
              </button>
            )}
            {step === "review" && (
              <button
                type="button"
                onClick={() => void commit()}
                disabled={okRows.length === 0}
                className="inline-flex items-center gap-1 text-xs px-3 py-1.5 rounded bg-accent text-white hover:bg-accent-hover disabled:opacity-50"
              >
                Import {okRows.length.toLocaleString()} rows
              </button>
            )}
          </div>
        </footer>
      </div>
    </div>
  );
}
