"use client";

import { useState, useMemo } from "react";
import { Plus, X, Search, Link2 } from "lucide-react";
import { useCrossEntityLinksByEntity, useCreateCrossEntityLink, useDeleteCrossEntityLink } from "../../hooks/useCrossEntityLinks";
import { useBaseRecords } from "../../hooks/useBaseTables";
import { useViewOnly } from "../access/ViewOnly";

type Props = {
  entityType: string;
  entityId: string;
  workspaceId: string;
  fieldId: string;
  fieldName: string;
  sourceTableId: string;
  sourceTableName: string;
};

export function CrossEntityRelations({
  entityType,
  entityId,
  workspaceId,
  fieldId,
  fieldName,
  sourceTableId,
  sourceTableName,
}: Props) {
  const { data: links } = useCrossEntityLinksByEntity(entityType, entityId, workspaceId);
  const { data: recordsPage } = useBaseRecords(sourceTableId);
  const isViewOnly = useViewOnly();
  const createLink = useCreateCrossEntityLink();
  const deleteLink = useDeleteCrossEntityLink();
  const [adding, setAdding] = useState(false);
  const [query, setQuery] = useState("");

  const linkedRecordIds = useMemo(() => {
    if (!links) return new Set<string>();
    return new Set(links.filter((l) => l.link.fieldId === fieldId).map((l) => l.link.recordId));
  }, [links, fieldId]);

  const fieldLinks = useMemo(() => {
    if (!links) return [];
    return links.filter((l) => l.link.fieldId === fieldId);
  }, [links, fieldId]);

  const availableRecords = useMemo(() => {
    const records = recordsPage?.items ?? [];
    const q = query.trim().toLowerCase();
    return records
      .filter((r) => !linkedRecordIds.has(r.id))
      .filter((r) => {
        if (!q) return true;
        const vals = Object.values(r.values).map((v) => String(v ?? "").toLowerCase());
        return vals.some((v) => v.includes(q));
      });
  }, [recordsPage, linkedRecordIds, query]);

  const getPrimaryValue = (recordId: string): string => {
    const match = fieldLinks.find((l) => l.link.recordId === recordId);
    if (match) return match.record.displayName;
    return recordId.slice(0, 8);
  };

  return (
    <div className="border border-border rounded-lg p-4 bg-surface/50">
      <div className="flex items-center justify-between mb-3">
        <div className="flex items-center gap-2">
          <Link2 size={14} className="text-accent" />
          <span className="text-sm font-medium text-text">{fieldName}</span>
          <span className="text-[10px] text-text-muted px-1.5 py-0.5 bg-surface-2 rounded">{sourceTableName}</span>
        </div>
        {!isViewOnly && (
          <button
            type="button"
            onClick={() => setAdding(!adding)}
            className="text-xs text-accent hover:text-accent-hover flex items-center gap-1"
          >
            <Plus size={12} /> Add
          </button>
        )}
      </div>

      {fieldLinks.length === 0 && !adding && (
        <p className="text-xs text-text-muted italic">No linked records.</p>
      )}

      {fieldLinks.length > 0 && (
        <div className="space-y-1 mb-2">
          {fieldLinks.map((l) => (
            <div key={l.link.id} className="flex items-center justify-between px-2 py-1.5 bg-bg rounded border border-border/50 group">
              <span className="text-xs text-text">{l.record.displayName}</span>
              {!isViewOnly && (
                <button
                  type="button"
                  onClick={() => deleteLink.mutate(l.link.id)}
                  className="opacity-0 group-hover:opacity-100 text-text-muted hover:text-danger"
                >
                  <X size={12} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      {adding && (
        <div className="border border-border rounded-md bg-bg mt-2">
          <div className="p-2 border-b border-border/50 flex items-center gap-2">
            <Search size={12} className="text-text-muted" />
            <input
              type="text"
              value={query}
              autoFocus
              onChange={(e) => setQuery(e.target.value)}
              placeholder={`Search ${sourceTableName}...`}
              className="flex-1 bg-transparent outline-none text-xs text-text"
            />
          </div>
          <div className="max-h-[160px] overflow-auto">
            {availableRecords.length === 0 ? (
              <div className="p-3 text-xs text-text-muted text-center">No records available.</div>
            ) : (
              availableRecords.slice(0, 20).map((r) => {
                const label = Object.values(r.values).find((v) => typeof v === "string" && v) as string ?? r.id.slice(0, 8);
                return (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => {
                      createLink.mutate({ recordId: r.id, fieldId, entityType, entityId });
                    }}
                    className="w-full text-left px-3 py-1.5 text-xs text-text hover:bg-surface-2 border-b border-border/30 last:border-0"
                  >
                    {label}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
