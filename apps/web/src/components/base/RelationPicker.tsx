"use client";

import { useState, useMemo, useRef, useEffect } from "react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { X, Search } from "lucide-react";
import type { BaseField, FieldValue, FieldTypeConfig, PublicFormField } from "@axon/shared-types";
import { useBaseTable, useBaseRecords } from "../../hooks/useBaseTables";
import { api } from "../../lib/api-client";
import { API_URL } from "../../lib/api-url";
import { isClosedAnswer } from "../../lib/closed-answer";
import { closedEntryText, isClosedEntry, type ClosedEntry } from "../../lib/closed-entry";

type LinkEntry = { id: string; sourceRecordId: string; targetRecordId: string; fieldId: string };
type LinksResponse = { outgoing: Array<LinkEntry & { targetRecord: { id: string; values: Record<string, unknown> } }>; incoming: Array<LinkEntry & { sourceRecord: { id: string; values: Record<string, unknown> } }> };



/** `entity` is closed when the person cannot open it, and null when it is gone. */
type CrossLink = {
  link: { id: string; entityId: string | null; entityType?: string };
  entity: { id: string; name: string; type: string } | ClosedEntry | null;
};
const isClosedLink = (entry: CrossLink): boolean => isClosedEntry(entry) || isClosedEntry(entry.entity);

type Props = {
  field: BaseField | PublicFormField;
  value: FieldValue;
  recordId?: string;
  workspaceId?: string;
  publicFormToken?: string;
  onCommit: (value: FieldValue) => void;
};

export function RelationPicker({ field, value, recordId, workspaceId, publicFormToken, onCommit }: Props) {
  const config = field.config as FieldTypeConfig;
  if (config.type !== "relation") return null;
  const targetTableId = "targetTableId" in config ? config.targetTableId : undefined;
  const cardinality = config.cardinality;
  const isM2M = cardinality === "many_to_many";
  const inverseFieldId =
    config.type === "relation" && "inverseFieldId" in config
      ? (config.inverseFieldId as string | undefined)
      : undefined;
  const targetType =
    config.type === "relation" && "targetType" in config
      ? (config.targetType as string | undefined)
      : undefined;
  const isCrossEntity = !!targetType && ["project", "task", "section"].includes(targetType);
  const isPublicForm = !!publicFormToken;

  const { data: targetTable, error: targetError } = useBaseTable(isCrossEntity || isPublicForm ? undefined : targetTableId);
  const { data: recordsPage } = useBaseRecords(isCrossEntity || isPublicForm ? undefined : targetTableId);

  const qc = useQueryClient();

  // Cross-entity links
  const { data: crossLinks } = useQuery({
    queryKey: ["crossEntityLinks", "record", recordId, field.id],
    queryFn: () => api.get<CrossLink[]>(`/cross-entity-links?recordId=${recordId}&fieldId=${field.id}`),
    enabled: !!isCrossEntity && !!recordId,
  });

  // Entity options for cross-entity pickers
  const { data: entityOptions } = useQuery({
    queryKey: ["crossEntityOptions", targetType, workspaceId],
    queryFn: async () => {
      if (targetType === "project" && workspaceId) {
        const projects = await api.get<Array<{ id: string; name: string }>>(`/workspaces/${workspaceId}/projects`);
        return projects.map((p) => ({ id: p.id, name: p.name }));
      }
      if (targetType === "task") {
        const tasks = await api.get<Array<{ id: string; title: string }>>("/tasks?limit=200");
        return tasks.map((t) => ({ id: t.id, name: t.title }));
      }
      if (targetType === "section" && workspaceId) {
        const projects = await api.get<Array<{ id: string; name: string }>>(`/workspaces/${workspaceId}/projects`);
        const allSections: Array<{ id: string; name: string }> = [];
        for (const p of projects.slice(0, 10)) {
          const proj = await api.get<{ sections?: Array<{ id: string; name: string }> }>(`/projects/${p.id}`);
          for (const s of proj.sections ?? []) allSections.push({ id: s.id, name: `${p.name} / ${s.name}` });
        }
        return allSections;
      }
      return [] as Array<{ id: string; name: string }>;
    },
    enabled: !!isCrossEntity && !!workspaceId,
  });

  const createCrossLink = useMutation({
    mutationFn: (entityId: string) =>
      api.post("/cross-entity-links", { recordId, fieldId: field.id, entityType: targetType, entityId }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["crossEntityLinks"] });
    },
  });

  const deleteCrossLink = useMutation({
    mutationFn: (linkId: string) => api.delete(`/cross-entity-links/${linkId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["crossEntityLinks"] });
    },
  });

  // Standard record-to-record links
  const { data: linksData } = useQuery({
    queryKey: ["base", "record", recordId, "links", field.id],
    queryFn: async () => {
      const byField = await api.get<LinksResponse>(`/base-records/${recordId}/links?fieldId=${field.id}`);
      if (inverseFieldId) {
        const byInverse = await api.get<LinksResponse>(`/base-records/${recordId}/links?fieldId=${inverseFieldId}`);
        byField.outgoing.push(...byInverse.outgoing.filter((l) => !byField.outgoing.some((e) => e.id === l.id)));
        byField.incoming.push(...byInverse.incoming.filter((l) => !byField.incoming.some((e) => e.id === l.id)));
      }
      return byField;
    },
    enabled: isM2M && !isCrossEntity && !!recordId,
  });

  const createLink = useMutation({
    mutationFn: (targetRecordId: string) =>
      api.post(`/base-records/${recordId}/links`, { fieldId: field.id, targetRecordId }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["base", "record", recordId, "links"] });
      void qc.invalidateQueries({ queryKey: ["base", "record"] });
    },
  });

  const deleteLink = useMutation({
    mutationFn: (linkId: string) => api.delete(`/base-records/${recordId}/links/${linkId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["base", "record", recordId, "links"] });
      void qc.invalidateQueries({ queryKey: ["base", "record"] });
    },
  });

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const containerRef = useRef<HTMLDivElement>(null);

  // A public form never gets the whole table, only what a search found: the names of chosen records are kept here.
  const [chosenNames, setChosenNames] = useState<Record<string, string>>({});

  const { data: publicRelationResults } = useQuery({
    queryKey: ["publicFormRelations", publicFormToken, field.id, query],
    queryFn: async () => {
      const q = query.trim();
      if (!publicFormToken || q.length < 2) return [] as Array<{ id: string; name: string }>;
      const r = await fetch(
        `${API_URL}/forms/views/${publicFormToken}/relations/${field.id}?q=${encodeURIComponent(q)}&limit=20`,
      );
      if (!r.ok) return [];
      const body = (await r.json()) as { data?: { results?: Array<{ id: string; name: string }> } };
      return body.data?.results ?? [];
    },
    enabled: isPublicForm && open && query.trim().length >= 2,
  });

  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  const primaryFieldId = targetTable?.primaryFieldId;
  const records = recordsPage?.items ?? [];

  // Cross-entity linked IDs
  const crossLinkedIds = useMemo<Map<string, string>>(() => {
    if (!isCrossEntity || !crossLinks) return new Map();
    const map = new Map<string, string>();
    for (const cl of crossLinks) {
      if (!isClosedLink(cl) && cl.link.entityId !== null) map.set(cl.link.entityId, cl.link.id);
    }
    return map;
  }, [isCrossEntity, crossLinks]);

  // Shown without a name, and nobody takes away what they cannot see.
  const closedLinks = isCrossEntity ? (crossLinks ?? []).filter(isClosedLink) : [];

  const m2mLinkedIds = useMemo<Map<string, string>>(() => {
    if (isCrossEntity) return crossLinkedIds;
    if (!isM2M || !linksData || !recordId) return new Map();
    const map = new Map<string, string>();
    for (const l of linksData.outgoing) {
      const otherId = l.sourceRecordId === recordId ? l.targetRecordId : l.sourceRecordId;
      map.set(otherId, l.id);
    }
    for (const l of linksData.incoming) {
      const otherId = l.sourceRecordId === recordId ? l.targetRecordId : l.sourceRecordId;
      if (!map.has(otherId)) map.set(otherId, l.id);
    }
    return map;
  }, [isCrossEntity, crossLinkedIds, isM2M, linksData, recordId]);

  const selectedIds = useMemo<string[]>(() => {
    if (isCrossEntity || isM2M) return Array.from(m2mLinkedIds.keys());
    if (value === null || value === undefined) return [];
    if (cardinality === "single") return typeof value === "string" ? [value] : [];
    return Array.isArray(value) ? (value as string[]) : [];
  }, [value, cardinality, isM2M, isCrossEntity, m2mLinkedIds]);

  const displayFor = (id: string): string => {
    if (isCrossEntity) {
      const cl = crossLinks?.find((c) => c.link.entityId === id);
      if (cl?.entity && !isClosedEntry(cl.entity)) return cl.entity.name;
      const eo = entityOptions?.find((e) => e.id === id);
      if (eo) return eo.name;
      return id.slice(0, 8);
    }
    if (isPublicForm) return chosenNames[id] ?? id.slice(0, 8);
    const rec = records.find((r) => r.id === id);
    if (!rec) return `⚠ ${id.slice(0, 8)}`;
    if (primaryFieldId && rec.values[primaryFieldId])
      return String(rec.values[primaryFieldId]);
    return id.slice(0, 8);
  };

  const allOptions = useMemo(() => {
    if (isCrossEntity) return entityOptions ?? [];
    return records.map((r) => ({
      id: r.id,
      name: primaryFieldId ? String(r.values[primaryFieldId] ?? r.id.slice(0, 8)) : r.id.slice(0, 8),
    }));
  }, [isCrossEntity, entityOptions, records, primaryFieldId]);

  const filteredRecords = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (isPublicForm) {
      const opts = publicRelationResults ?? [];
      if (!q || q.length < 2) return [];
      return opts;
    }
    if (isCrossEntity) {
      const opts = entityOptions ?? [];
      if (!q) return opts;
      return opts.filter((o) => o.name.toLowerCase().includes(q));
    }
    if (!q) return records;
    return records.filter((r) => {
      if (!primaryFieldId) return false;
      const primary = r.values[primaryFieldId];
      return typeof primary === "string" && primary.toLowerCase().includes(q);
    });
  }, [isPublicForm, publicRelationResults, isCrossEntity, entityOptions, records, query, primaryFieldId]);

  const toggle = (id: string) => {
    if (isCrossEntity) {
      const linkId = crossLinkedIds.get(id);
      if (linkId) deleteCrossLink.mutate(linkId);
      else createCrossLink.mutate(id);
      return;
    }
    if (isM2M) {
      const linkId = m2mLinkedIds.get(id);
      if (linkId) deleteLink.mutate(linkId);
      else createLink.mutate(id);
      return;
    }
    const found = publicRelationResults?.find((r) => r.id === id);
    if (found) setChosenNames((names) => ({ ...names, [id]: found.name }));
    if (cardinality === "single") {
      onCommit(selectedIds.includes(id) ? null : id);
      setOpen(false);
    } else {
      const next = selectedIds.includes(id)
        ? selectedIds.filter((x) => x !== id)
        : [...selectedIds, id];
      onCommit(next);
    }
  };

  const removeChip = (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (isCrossEntity) {
      const linkId = crossLinkedIds.get(id);
      if (linkId) deleteCrossLink.mutate(linkId);
      return;
    }
    if (isM2M) {
      const linkId = m2mLinkedIds.get(id);
      if (linkId) deleteLink.mutate(linkId);
      return;
    }
    if (cardinality === "single") {
      onCommit(null);
    } else {
      onCommit(selectedIds.filter((x) => x !== id));
    }
  };

  // The entry is of a space, the other end in a data table that is closed to this person.
  if (isClosedAnswer(targetError)) return <span className="px-2 py-1 text-sm text-text-muted">Not available to you</span>;

  return (
    <div className="relative" ref={containerRef}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="w-full text-left px-2 py-1 hover:bg-surface-2 flex flex-wrap gap-1 min-h-[28px]"
      >
        {closedLinks.map((cl) => (
          <span
            key={cl.link.id}
            className="inline-flex items-center text-[11px] px-1.5 py-0.5 rounded border border-border text-text-muted italic"
          >
            {closedEntryText(cl.link.entityType ?? targetType)}
          </span>
        ))}
        {selectedIds.length === 0 && closedLinks.length === 0 ? (
          <span className="text-text-muted text-xs italic">— pick a record —</span>
        ) : (
          selectedIds.map((id) => {
            const isDeleted = isCrossEntity || isPublicForm ? false : !records.find((r) => r.id === id);
            return (
              <span
                key={id}
                className={`inline-flex items-center gap-1 text-[11px] px-1.5 py-0.5 rounded border ${
                  isDeleted
                    ? "border-border text-text-muted line-through"
                    : "border-accent/40 bg-accent/10 text-accent"
                }`}
              >
                {displayFor(id)}
                <span
                  role="button"
                  tabIndex={0}
                  onClick={(e) => removeChip(id, e)}
                  className="hover:text-danger cursor-pointer"
                >
                  <X size={10} />
                </span>
              </span>
            );
          })
        )}
      </button>
      {open && (
        <div className="absolute top-full left-0 mt-1 z-20 w-[280px] bg-surface border border-border rounded-md shadow-lg">
          <div className="p-2 border-b border-border flex items-center gap-2">
            <Search size={12} className="text-text-muted" />
            <input
              type="text"
              value={query}
              autoFocus
              onChange={(e) => setQuery(e.target.value)}
              placeholder={
                isPublicForm
                  ? "Search records"
                  : isCrossEntity
                    ? `Search ${targetType}s`
                    : targetTable
                      ? `Search ${targetTable.name}`
                      : "Search records"
              }
              className="flex-1 bg-transparent outline-none text-sm text-text"
            />
          </div>
          <div className="max-h-[240px] overflow-auto">
            {filteredRecords.length === 0 ? (
              <div className="p-3 text-xs text-text-muted text-center">No records.</div>
            ) : (
              filteredRecords.map((r: { id: string; name?: string; values?: Record<string, unknown> }) => {
                const isSelected = selectedIds.includes(r.id);
                const label = r.name
                  ? r.name
                  : primaryFieldId && r.values
                    ? String(r.values[primaryFieldId] ?? r.id.slice(0, 8))
                    : r.id.slice(0, 8);
                return (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => toggle(r.id)}
                    className={`w-full text-left px-3 py-1.5 text-xs hover:bg-surface-2 ${
                      isSelected ? "bg-accent/10 text-accent" : "text-text"
                    }`}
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
