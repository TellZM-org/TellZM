"use client";

import { useEffect, useState } from "react";
import { X, Activity, Pencil } from "lucide-react";
import type { BaseField, ProjectedRecord, FieldValue, RecordActivityEntry } from "@axon/shared-types";
import { optionLabel, withComputedFormulas } from "@axon/shared-types";
import { CellEditor } from "./CellEditor";
import { InverseLinkList } from "./InverseLinkList";
import { api } from "../../lib/api-client";
import { formatDistanceToNow } from "date-fns";

type Props = {
  record: ProjectedRecord;
  fields: BaseField[];
  workspaceSlug: string;
  workspaceId?: string;
  onClose: () => void;
  onPatch: (values: Record<string, FieldValue>) => void;
};

type Tab = "fields" | "activity";

function formatFieldValue(field: BaseField | undefined, value: unknown): string {
  if (value === null || value === undefined || value === "") return "—";
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (field?.type === "select" || field?.type === "multi_select") {
    if (Array.isArray(value)) {
      return value.map((v) => (field ? optionLabel(field, v) : String(v))).join(", ");
    }
    return field ? optionLabel(field, value) : String(value);
  }
  if (typeof value === "object") return JSON.stringify(value);
  if (typeof value === "number" && field?.config.type === "formula" && !Number.isInteger(value)) {
    return value.toFixed(2);
  }
  return String(value);
}

export function RecordDetailDrawer({ record, fields, workspaceSlug, workspaceId, onClose, onPatch }: Props) {
  const [tab, setTab] = useState<Tab>("fields");
  const displayRecord =
    withComputedFormulas([record], fields)[0] ?? record;
  return (
    <div
      className="fixed inset-0 z-40 bg-black/40 flex justify-end"
      onClick={onClose}
    >
      <div
        className="w-[480px] h-full bg-bg border-l border-border overflow-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between p-4 border-b border-border">
          <div className="text-sm font-semibold text-text">Record details</div>
          <button
            type="button"
            onClick={onClose}
            className="text-text-muted hover:text-text"
          >
            <X size={16} />
          </button>
        </div>
        <div className="flex border-b border-border">
          <button
            type="button"
            onClick={() => setTab("fields")}
            className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs ${
              tab === "fields" ? "border-b-2 border-accent text-text" : "text-text-muted hover:text-text"
            }`}
          >
            <Pencil size={11} /> Fields
          </button>
          <button
            type="button"
            onClick={() => setTab("activity")}
            className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs ${
              tab === "activity" ? "border-b-2 border-accent text-text" : "text-text-muted hover:text-text"
            }`}
          >
            <Activity size={11} /> Activity
          </button>
        </div>
        {tab === "fields" ? (
          <div className="p-4 space-y-3">
            {fields.map((field) => (
              <div key={field.id}>
                <div className="text-[11px] font-medium text-text-muted uppercase tracking-wider mb-1">
                  {field.name}
                </div>
                <div className="border border-border rounded-md bg-surface min-h-[32px]">
                  <CellEditor
                    field={field}
                    value={displayRecord.values[field.id] ?? null}
                    recordId={record.id}
                    workspaceId={workspaceId}
                    readOnly={record.isReadOnly}
                    onCommit={(value) => onPatch({ [field.id]: value })}
                  />
                </div>
              </div>
            ))}
            <InverseLinkList recordId={record.id} workspaceSlug={workspaceSlug} />
          </div>
        ) : (
          <ActivityTab recordId={record.id} workspaceId={workspaceId} fields={fields} />
        )}
      </div>
    </div>
  );
}

function activityHeadline(entry: RecordActivityEntry): string {
  switch (entry.verb) {
    case "record.created":
      return "created this record";
    case "record.field_updated":
      return "updated this record";
    case "record.deleted":
      return "deleted this record";
    case "record.restored":
      return "restored this record";
    case "record.bulk_imported":
      return "imported this record from CSV";
    default:
      return "changed this record";
  }
}

function ActivityTab({
  recordId,
  workspaceId,
  fields,
}: {
  recordId: string;
  workspaceId?: string;
  fields: BaseField[];
}) {
  const fieldById = new Map(fields.map((f) => [f.id, f]));
  const [items, setItems] = useState<RecordActivityEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!workspaceId) return;
    void (async () => {
      try {
        const r = await api.get<{ items: RecordActivityEntry[]; nextCursor: string | null }>(
          `/workspaces/${workspaceId}/base-records/${recordId}/activity`,
        );
        setItems(r.items);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Load failed");
      }
    })();
  }, [recordId, workspaceId]);

  if (!workspaceId) {
    return <div className="p-4 text-xs text-text-muted">No workspace context.</div>;
  }
  if (error) {
    return <div className="p-4 text-xs text-danger">{error}</div>;
  }
  if (!items) {
    return <div className="p-4 text-xs text-text-muted">Loading activity…</div>;
  }
  if (items.length === 0) {
    return <div className="p-4 text-xs text-text-muted">No activity yet.</div>;
  }

  return (
    <div className="p-4 space-y-3">
      {items.map((entry) => (
        <div key={entry.id} className="border-l-2 border-border pl-3 text-xs">
          <div className="flex items-center gap-2 mb-1 flex-wrap">
            <span className="text-text font-medium">
              {entry.actor?.name ?? (entry.actor ? "Somebody who left" : "Someone")}
            </span>
            <span className="text-text-muted">{activityHeadline(entry)}</span>
            <span className="text-text-muted">{formatDistanceToNow(new Date(entry.createdAt), { addSuffix: true })}</span>
          </div>
          {entry.fieldChanges && entry.fieldChanges.length > 0 && (
            <ul className="space-y-0.5 ml-1">
              {entry.fieldChanges.map((c, i) => {
                const field = fieldById.get(c.fieldId);
                const name = c.fieldName || field?.name || "Field";
                const from = formatFieldValue(field, c.from);
                const to = formatFieldValue(field, c.to);
                return (
                  <li key={i} className="text-[11px] text-text">
                    changed <span className="font-medium">{name}</span> from{" "}
                    <span className="text-text-muted">{from}</span> to{" "}
                    <span className="text-text">{to}</span>
                  </li>
                );
              })}
            </ul>
          )}
          {entry.truncated && (
            <div className="text-[10px] text-warning italic mt-1">+ more changes (truncated)</div>
          )}
          {entry.source === "csv_import" && (
            <div className="text-[10px] text-text-muted italic mt-0.5">via CSV import</div>
          )}
          {entry.source === "form_view" && (
            <div className="text-[10px] text-text-muted italic mt-0.5">via Form view</div>
          )}
        </div>
      ))}
    </div>
  );
}

