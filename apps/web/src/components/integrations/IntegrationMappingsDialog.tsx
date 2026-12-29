"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { useEffect, useMemo, useState } from "react";
import { ArrowRight, Clock, Pencil, Plus, Power, RefreshCw, Trash2, X } from "lucide-react";
import { api, errorText } from "../../lib/api-client";
import { ViewOnlyNotice } from "../ui/ViewOnlyNotice";
import { FieldMappingBuilder } from "./FieldMappingBuilder";
import { useBaseTables, useBaseTable } from "../../hooks/useBaseTables";
import { useRoutines } from "../../hooks/useRoutines";
import { useWorkspaces } from "../../hooks/useWorkspace";
import { useParams } from "next/navigation";

type Mapping = {
  id: string;
  integrationId: string;
  direction: "INBOUND" | "OUTBOUND" | "BIDIRECTIONAL";
  sourceEntity: string;
  targetEntity: string;
  fieldMap: Record<string, string>;
  filterConditions?: Array<{ field: string; operator: string; value: string }> | null;
  transformRules?: Array<{ field: string; transform: string }> | null;
  /**
   * Provider/destination-specific extras. For target=base_table:
   *   { baseTableId: string }
   */
  config?: Record<string, unknown> | null;
  isActive: boolean;
  status: string;
  lastSyncAt: string | null;
  lastSyncStatus: string | null;
};

const TARGET_ENTITY_PRESETS = [
  { value: "task", label: "Task" },
  { value: "project", label: "Project" },
  { value: "base_table", label: "Data table" },
  { value: "routine", label: "Routine (today's run)" },
] as const;

type TargetPreset = (typeof TARGET_ENTITY_PRESETS)[number]["value"] | "custom";

type Integration = {
  id: string;
  provider: string;
  name: string;
  config?: Record<string, unknown>;
  lastSyncAt?: string | null;
  syncStatus?: string | null;
};

type SyncFrequency = "manual" | "1min" | "15min" | "hourly" | "6h" | "daily";

const FREQUENCY_LABELS: Record<SyncFrequency, string> = {
  manual: "Manual only",
  "1min": "Every minute",
  "15min": "Every 15 minutes",
  hourly: "Every hour",
  "6h": "Every 6 hours",
  daily: "Daily",
};

const FREQUENCY_ORDER: SyncFrequency[] = ["manual", "1min", "15min", "hourly", "6h", "daily"];

function readFrequency(cfg: Record<string, unknown> | undefined | null): SyncFrequency {
  const v = (cfg ?? {})["syncFrequency"];
  if (typeof v !== "string") return "manual";
  if (FREQUENCY_ORDER.includes(v as SyncFrequency)) return v as SyncFrequency;
  return "manual";
}

type Props = {
  integration: Integration | null;
  open: boolean;
  onClose: () => void;
  onChanged?: () => void; // refetch parent list when mappings change
  /** Why this person may only look; nothing = they may change all. */
  refusal?: string;
};

const DIRECTIONS: Array<Mapping["direction"]> = ["INBOUND", "OUTBOUND", "BIDIRECTIONAL"];

const DIRECTION_LABELS: Record<Mapping["direction"], string> = {
  INBOUND: "External → Platform",
  OUTBOUND: "Platform → External",
  BIDIRECTIONAL: "Both ways",
};

export function IntegrationMappingsDialog({ integration, open, onClose, onChanged, refusal }: Props) {
  const params = useParams<{ workspaceSlug: string }>();
  const { data: workspaces = [] } = useWorkspaces();
  const workspace = workspaces.find((w) => w.slug === params.workspaceSlug);
  const { data: baseTables = [] } = useBaseTables(open ? workspace?.id : undefined);
  const { data: routines = [] } = useRoutines(open ? workspace?.id : undefined);

  const [mappings, setMappings] = useState<Mapping[]>([]);
  const [editing, setEditing] = useState<Mapping | "new" | null>(null);
  const [draftDirection, setDraftDirection] = useState<Mapping["direction"]>("INBOUND");
  const [draftSourceEntity, setDraftSourceEntity] = useState("");
  const [draftTargetPreset, setDraftTargetPreset] = useState<TargetPreset>("task");
  const [draftTargetEntity, setDraftTargetEntity] = useState("task"); // raw value when preset=custom
  const [draftBaseTableId, setDraftBaseTableId] = useState<string | null>(null);
  const [draftKeyFieldId, setDraftKeyFieldId] = useState<string | null>(null);
  const [draftAction, setDraftAction] = useState<"upsert" | "insert" | "update">("upsert");
  const [draftRoutineId, setDraftRoutineId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [frequency, setFrequency] = useState<SyncFrequency>("manual");
  const [syncing, setSyncing] = useState(false);

  // Selected base table fields drive the FieldMappingBuilder's target dropdown.
  const { data: selectedBaseTable } = useBaseTable(
    draftTargetPreset === "base_table" && draftBaseTableId ? draftBaseTableId : undefined,
  );
  const baseTableTargetFields = useMemo(
    () =>
      (selectedBaseTable?.fields ?? [])
        .filter((f) => !f.deletedAt)
        .map((f) => ({ value: f.id, label: f.name })),
    [selectedBaseTable],
  );

  const refresh = async () => {
    if (!integration) return;
    try {
      const data = await api.get<Mapping[]>(`/integrations/${integration.id}/mappings`);
      setMappings(data);
    } catch {
      setError("Failed to load mappings");
    }
  };

  useEffect(() => {
    if (open && integration) {
      void refresh();
      setEditing(null);
      setError(null);
      setFrequency(readFrequency(integration.config ?? null));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, integration?.id]);

  const handleFrequencyChange = async (next: SyncFrequency) => {
    if (!integration) return;
    const prev = frequency;
    setFrequency(next);
    try {
      const newConfig = { ...(integration.config ?? {}), syncFrequency: next };
      await api.patch(`/integrations/${integration.id}`, { config: newConfig });
      onChanged?.();
    } catch (err) {
      setFrequency(prev);
      setError(errorText(err, "Failed to update frequency"));
    }
  };

  const handleSyncNow = async () => {
    if (!integration || syncing) return;
    setSyncing(true);
    setError(null);
    try {
      await api.post(`/integrations/${integration.id}/sync`);
      onChanged?.();
    } catch (err) {
      setError(errorText(err, "Sync failed to start"));
    } finally {
      setSyncing(false);
    }
  };

  if (!integration) return null;

  const startNew = () => {
    setEditing("new");
    setDraftDirection("INBOUND");
    setDraftSourceEntity("");
    setDraftTargetPreset("task");
    setDraftTargetEntity("task");
    setDraftBaseTableId(null);
    setDraftKeyFieldId(null);
    setDraftAction("upsert");
    setDraftRoutineId(null);
  };

  const startEdit = (m: Mapping) => {
    setEditing(m);
    setDraftDirection(m.direction);
    setDraftSourceEntity(m.sourceEntity);
    setDraftTargetEntity(m.targetEntity);
    const matchingPreset = TARGET_ENTITY_PRESETS.find((p) => p.value === m.targetEntity);
    setDraftTargetPreset(matchingPreset ? matchingPreset.value : "custom");
    const cfg = (m.config ?? {}) as {
      baseTableId?: string;
      keyFieldId?: string;
      action?: "upsert" | "insert" | "update";
      routineId?: string;
    };
    setDraftBaseTableId(cfg.baseTableId ?? null);
    setDraftKeyFieldId(cfg.keyFieldId ?? null);
    setDraftAction(cfg.action ?? "upsert");
    setDraftRoutineId(cfg.routineId ?? null);
  };

  const handleSave = async (payload: {
    fieldMap: Record<string, string>;
    filterConditions: Array<{ field: string; operator: string; value: string }>;
    transformRules: Array<{ field: string; transform: string }>;
  }) => {
    if (!editing) return;
    const targetEntity = draftTargetPreset === "custom" ? draftTargetEntity.trim() : draftTargetPreset;
    if (!draftSourceEntity.trim() || !targetEntity) {
      setError("Source and target entity are required");
      return;
    }
    if (draftTargetPreset === "base_table" && !draftBaseTableId) {
      setError("Pick a data table as the destination");
      return;
    }
    if (draftTargetPreset === "base_table" && (draftAction === "upsert" || draftAction === "update") && !draftKeyFieldId) {
      setError(`Action "${draftAction}" needs a key column — pick one to identify existing records.`);
      return;
    }
    if (draftTargetPreset === "routine" && !draftRoutineId) {
      setError("Pick a routine as the destination");
      return;
    }
    const config: Record<string, unknown> = {};
    if (draftTargetPreset === "base_table" && draftBaseTableId) {
      config.baseTableId = draftBaseTableId;
      config.action = draftAction;
      if (draftKeyFieldId) config.keyFieldId = draftKeyFieldId;
    }
    if (draftTargetPreset === "routine" && draftRoutineId) {
      config.routineId = draftRoutineId;
    }
    setBusy(true);
    setError(null);
    try {
      const body = {
        direction: draftDirection,
        sourceEntity: draftSourceEntity.trim(),
        targetEntity,
        fieldMap: payload.fieldMap,
        filterConditions: payload.filterConditions,
        transformRules: payload.transformRules,
        ...(Object.keys(config).length > 0 ? { config } : {}),
      };
      if (editing === "new") {
        await api.post(`/integrations/${integration.id}/mappings`, body);
      } else {
        await api.patch(`/integrations/${integration.id}/mappings/${editing.id}`, body);
      }
      await refresh();
      setEditing(null);
      onChanged?.();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed");
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (id: string) => {
    if (!window.confirm("Delete this mapping?")) return;
    setBusy(true);
    try {
      await api.delete(`/integrations/${integration.id}/mappings/${id}`);
      await refresh();
      onChanged?.();
    } catch (err) {
      setError(errorText(err, "Delete failed"));
    } finally {
      setBusy(false);
    }
  };

  const handleToggleActive = async (m: Mapping) => {
    setBusy(true);
    try {
      await api.patch(`/integrations/${integration.id}/mappings/${m.id}`, { isActive: !m.isActive });
      await refresh();
    } catch (err) {
      setError(errorText(err, "Toggle failed"));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/50 z-50" />
        <Dialog.Content className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-50 w-[760px] max-h-[88vh] bg-bg border border-border rounded-lg shadow-2xl flex flex-col">
          <div className="flex items-center justify-between px-4 py-3 border-b border-border">
            <Dialog.Title className="text-sm font-medium text-text">
              Mappings — {integration.name} <span className="text-text-muted ml-1">({integration.provider})</span>
            </Dialog.Title>
            <Dialog.Close asChild>
              <button type="button" className="p-1 rounded hover:bg-surface-2" aria-label="Close">
                <X size={16} />
              </button>
            </Dialog.Close>
          </div>

          <div className="flex-1 overflow-y-auto p-4">
            {refusal !== undefined && <ViewOnlyNotice what="integration" reason={refusal} />}
            <fieldset disabled={refusal !== undefined} className="m-0 min-w-0 space-y-4 border-0 p-0">
            {/* Schedule + manual trigger row */}
            <section className="flex items-center justify-between gap-3 px-3 py-2 bg-surface border border-border rounded">
              <div className="flex items-center gap-2 min-w-0">
                <Clock size={14} className="text-text-muted shrink-0" />
                <label className="flex items-center gap-2 text-xs text-text-muted">
                  Auto-sync
                  <select
                    value={frequency}
                    onChange={(e) => void handleFrequencyChange(e.target.value as SyncFrequency)}
                    className="px-2 py-1 bg-surface-2 border border-border rounded text-text"
                  >
                    {FREQUENCY_ORDER.map((f) => (
                      <option key={f} value={f}>
                        {FREQUENCY_LABELS[f]}
                      </option>
                    ))}
                  </select>
                </label>
                {integration.lastSyncAt && (
                  <span className="text-[11px] text-text-muted ml-1 truncate">
                    Last sync {new Date(integration.lastSyncAt).toLocaleString()}
                    {integration.syncStatus ? ` · ${integration.syncStatus}` : ""}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => void handleSyncNow()}
                disabled={syncing}
                className="flex items-center gap-1 px-2.5 py-1 text-xs rounded bg-accent text-white hover:bg-accent-hover disabled:opacity-60 shrink-0"
                title="Sync now"
              >
                <RefreshCw size={12} className={syncing ? "animate-spin" : ""} />
                {syncing ? "Syncing…" : "Sync now"}
              </button>
            </section>

            {error && (
              <div className="px-3 py-2 bg-danger/10 border border-danger/30 rounded text-xs text-danger">{error}</div>
            )}

            {/* Editor (new or edit) */}
            {editing && (
              <section className="border border-border rounded-md p-4 bg-surface">
                <div className="flex items-center justify-between mb-3">
                  <h3 className="text-sm font-medium text-text">{editing === "new" ? "New mapping" : "Edit mapping"}</h3>
                  <button
                    type="button"
                    onClick={() => setEditing(null)}
                    className="text-xs text-text-muted hover:text-text"
                  >
                    Cancel
                  </button>
                </div>
                <div className="grid grid-cols-3 gap-2 mb-3">
                  <label className="flex flex-col gap-1 text-xs text-text-muted">
                    Direction
                    <select
                      value={draftDirection}
                      onChange={(e) => setDraftDirection(e.target.value as Mapping["direction"])}
                      className="px-2 py-1.5 bg-surface-2 border border-border rounded text-text"
                    >
                      {DIRECTIONS.map((d) => (
                        <option key={d} value={d}>
                          {DIRECTION_LABELS[d]}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-text-muted">
                    Source entity
                    <input
                      type="text"
                      value={draftSourceEntity}
                      onChange={(e) => setDraftSourceEntity(e.target.value)}
                      placeholder="e.g. issue, message"
                      className="px-2 py-1.5 bg-surface-2 border border-border rounded text-text"
                    />
                  </label>
                  <label className="flex flex-col gap-1 text-xs text-text-muted">
                    Target entity
                    <select
                      value={draftTargetPreset}
                      onChange={(e) => {
                        const v = e.target.value as TargetPreset;
                        setDraftTargetPreset(v);
                        if (v !== "custom") setDraftTargetEntity(v);
                        if (v !== "base_table") setDraftBaseTableId(null);
                      }}
                      className="px-2 py-1.5 bg-surface-2 border border-border rounded text-text"
                    >
                      {TARGET_ENTITY_PRESETS.map((p) => (
                        <option key={p.value} value={p.value}>
                          {p.label}
                        </option>
                      ))}
                      <option value="custom">Custom…</option>
                    </select>
                  </label>
                </div>
                {draftTargetPreset === "custom" && (
                  <div className="mb-3">
                    <label className="flex flex-col gap-1 text-xs text-text-muted">
                      Custom target entity name
                      <input
                        type="text"
                        value={draftTargetEntity}
                        onChange={(e) => setDraftTargetEntity(e.target.value)}
                        placeholder="e.g. routine, user"
                        className="px-2 py-1.5 bg-surface-2 border border-border rounded text-text"
                      />
                    </label>
                  </div>
                )}
                {draftTargetPreset === "base_table" && (
                  <div className="mb-3 space-y-2">
                    <label className="flex flex-col gap-1 text-xs text-text-muted">
                      Destination data table
                      <select
                        value={draftBaseTableId ?? ""}
                        onChange={(e) => {
                          setDraftBaseTableId(e.target.value || null);
                          setDraftKeyFieldId(null); // reset key when table changes
                        }}
                        className="px-2 py-1.5 bg-surface-2 border border-border rounded text-text"
                      >
                        <option value="">Pick a table…</option>
                        {baseTables.map((t) => (
                          <option key={t.id} value={t.id}>
                            {t.icon ? `${t.icon} ` : ""}
                            {t.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    {draftBaseTableId && (
                      <div className="grid grid-cols-2 gap-2">
                        <label className="flex flex-col gap-1 text-xs text-text-muted">
                          Action
                          <select
                            value={draftAction}
                            onChange={(e) => setDraftAction(e.target.value as "upsert" | "insert" | "update")}
                            className="px-2 py-1.5 bg-surface-2 border border-border rounded text-text"
                          >
                            <option value="upsert">Upsert (insert if missing, update if exists)</option>
                            <option value="insert">Insert only (skip if exists)</option>
                            <option value="update">Update only (skip if missing)</option>
                          </select>
                        </label>
                        <label className="flex flex-col gap-1 text-xs text-text-muted">
                          Key column
                          {draftAction === "insert" && (
                            <span className="text-[10px] text-text-muted italic">Optional for insert-only</span>
                          )}
                          <select
                            value={draftKeyFieldId ?? ""}
                            onChange={(e) => setDraftKeyFieldId(e.target.value || null)}
                            className="px-2 py-1.5 bg-surface-2 border border-border rounded text-text"
                          >
                            <option value="">{draftAction === "insert" ? "(none)" : "Pick a column…"}</option>
                            {baseTableTargetFields.map((f) => (
                              <option key={f.value} value={f.value}>
                                {f.label}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>
                    )}
                    {draftBaseTableId && baseTableTargetFields.length === 0 && (
                      <p className="text-[11px] text-text-muted">Loading table columns…</p>
                    )}
                    {draftBaseTableId && draftKeyFieldId && (
                      <p className="text-[11px] text-text-muted">
                        Records are matched by the key column's value. Make sure the field map populates the key column for every incoming record.
                      </p>
                    )}
                  </div>
                )}
                {draftTargetPreset === "routine" && (
                  <div className="mb-3">
                    <label className="flex flex-col gap-1 text-xs text-text-muted">
                      Destination routine
                      <select
                        value={draftRoutineId ?? ""}
                        onChange={(e) => setDraftRoutineId(e.target.value || null)}
                        className="px-2 py-1.5 bg-surface-2 border border-border rounded text-text"
                      >
                        <option value="">Pick a routine…</option>
                        {routines.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <p className="text-[11px] text-text-muted mt-1">
                      Each synced record updates a RoutineRunTask in today's run. If no run exists for today, the sync logs a detailed reason.
                    </p>
                  </div>
                )}
                <FieldMappingBuilder
                  targetFields={
                    draftTargetPreset === "base_table" && draftBaseTableId
                      ? baseTableTargetFields
                      : draftTargetPreset === "routine"
                      ? [
                          { value: "routineTaskName", label: "Match RoutineTask by name" },
                          { value: "isCompleted", label: "Is completed (boolean)" },
                          { value: "completionStatus", label: "Completion status (string)" },
                          { value: "completionData.note", label: "Note (in completionData)" },
                          { value: "completionData.value", label: "Value (in completionData)" },
                          { value: "completionData.metric", label: "Metric (in completionData)" },
                        ]
                      : undefined
                  }
                  targetPlaceholder={
                    draftTargetPreset === "base_table"
                      ? "Pick a column…"
                      : draftTargetPreset === "routine"
                      ? "RoutineRunTask field…"
                      : draftTargetPreset === "project"
                      ? "Project field…"
                      : draftTargetPreset === "custom"
                      ? "Field…"
                      : undefined
                  }
                  mappings={
                    editing !== "new"
                      ? Object.entries(editing.fieldMap ?? {}).map(([sourceField, targetField], i) => ({
                          id: `m-${i}`,
                          sourceField,
                          targetField,
                        }))
                      : undefined
                  }
                  filterConditions={
                    editing !== "new"
                      ? (editing.filterConditions ?? []).map((f, i) => ({ id: `f-${i}`, ...f }))
                      : undefined
                  }
                  transformRules={
                    editing !== "new"
                      ? (editing.transformRules ?? []).map((t, i) => ({
                          id: `t-${i}`,
                          field: t.field,
                          transform: t.transform as "uppercase" | "lowercase" | "trim",
                        }))
                      : undefined
                  }
                  onSave={handleSave}
                />
                {busy && <p className="text-xs text-text-muted mt-2">Saving…</p>}
              </section>
            )}

            {/* Mapping list */}
            {!editing && (
              <section>
                <div className="flex items-center justify-between mb-2">
                  <h3 className="text-sm font-medium text-text">
                    {mappings.length} mapping{mappings.length === 1 ? "" : "s"}
                  </h3>
                  <button
                    type="button"
                    onClick={startNew}
                    className="flex items-center gap-1.5 px-2.5 py-1 text-xs bg-accent text-white rounded hover:bg-accent-hover"
                  >
                    <Plus size={12} /> New mapping
                  </button>
                </div>
                {mappings.length === 0 ? (
                  <div className="px-4 py-8 text-center text-xs text-text-muted bg-surface border border-border rounded">
                    No mappings yet. Click "New mapping" to add one.
                  </div>
                ) : (
                  <ul className="space-y-2">
                    {mappings.map((m) => (
                      <li
                        key={m.id}
                        className="flex items-center justify-between px-3 py-2 bg-surface border border-border rounded text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 text-text">
                            <span className="font-medium">{m.sourceEntity}</span>
                            <ArrowRight size={12} className="text-text-muted" />
                            <span className="font-medium">{m.targetEntity}</span>
                            <span className="text-[10px] uppercase tracking-wide text-text-muted ml-2">
                              {DIRECTION_LABELS[m.direction]}
                            </span>
                            {!m.isActive && (
                              <span className="text-[10px] uppercase tracking-wide text-warning">Paused</span>
                            )}
                          </div>
                          <div className="text-[11px] text-text-muted mt-0.5">
                            {Object.keys(m.fieldMap ?? {}).length} field{Object.keys(m.fieldMap ?? {}).length === 1 ? "" : "s"} ·
                            {(m.filterConditions ?? []).length} filter{(m.filterConditions ?? []).length === 1 ? "" : "s"}
                            {m.lastSyncAt && (
                              <>
                                {" · last "}
                                <span className={m.lastSyncStatus === "error" ? "text-danger" : ""}>
                                  {m.lastSyncStatus ?? "ok"}
                                </span>{" "}
                                {new Date(m.lastSyncAt).toLocaleString()}
                              </>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-1 shrink-0 ml-3">
                          <button
                            type="button"
                            onClick={() => void handleToggleActive(m)}
                            className={`p-1.5 rounded hover:bg-surface-2 ${m.isActive ? "text-success" : "text-text-muted"}`}
                            title={m.isActive ? "Pause" : "Activate"}
                          >
                            <Power size={12} />
                          </button>
                          <button
                            type="button"
                            onClick={() => startEdit(m)}
                            className="p-1.5 rounded hover:bg-surface-2 text-text-muted hover:text-text"
                            title="Edit"
                          >
                            <Pencil size={12} />
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDelete(m.id)}
                            className="p-1.5 rounded hover:bg-danger/10 text-text-muted hover:text-danger"
                            title="Delete"
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}
            </fieldset>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
