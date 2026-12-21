"use client";

import { useEffect, useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { AccessMode, DataTableApiDTO, WriteOperation } from "@axon/shared-types";
import { ApiError } from "../../lib/api-client";
import { RowFilterField } from "./RowFilterField";
import { useBaseTable } from "../../hooks/useBaseTables";
import { useUpdateDataTableApi } from "../../hooks/useDataTableApis";
import {
  AccessModeToggle,
  FieldAllowlistPickers,
  WritableFieldPicker,
  RequiredWritableFieldPicker,
  WriteOperationsToggle,
  DailyWriteQuotaInput,
  PublicAcknowledgeCheckbox,
  AnonymousWriteAcknowledgeCheckbox,
} from "./ApiConfigFields";

function toWriteOperations(ops: string[]): WriteOperation[] {
  const out: WriteOperation[] = [];
  for (const op of ops) {
    if (op === "create" || op === "update" || op === "delete") out.push(op);
  }
  return out;
}

type EditApiModalProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  api: DataTableApiDTO;
};

/**
 * Feature 070 — edit an existing endpoint's config (owner or workspace
 * admin, VR-6). Feature 071 US2 extends this with write operations, writable
 * + required field allowlists, and anonymous-write acknowledgement.
 */
export function EditApiModal({ open, onOpenChange, api }: EditApiModalProps) {
  const { data: table } = useBaseTable(api.tableId);
  const updateApi = useUpdateDataTableApi(api.tableId);

  const [name, setName] = useState(api.name);
  const [description, setDescription] = useState(api.description ?? "");
  const [accessMode, setAccessMode] = useState<AccessMode>(api.accessMode);
  const [exposedFieldIds, setExposedFieldIds] = useState<string[]>(api.exposedFieldIds);
  const [queryableFieldIds, setQueryableFieldIds] = useState<string[]>(api.queryableFieldIds);
  const [writeOperations, setWriteOperations] = useState<WriteOperation[]>(
    toWriteOperations(api.writeOperations ?? []),
  );
  const [writableFieldIds, setWritableFieldIds] = useState<string[]>(api.writableFieldIds ?? []);
  const [requiredWritableFieldIds, setRequiredWritableFieldIds] = useState<string[]>(
    api.requiredWritableFieldIds ?? [],
  );
  const [dailyWriteQuota, setDailyWriteQuota] = useState(
    api.dailyWriteQuota != null ? String(api.dailyWriteQuota) : "",
  );
  const [rowFilterText, setRowFilterText] = useState(
    api.rowFilter ? JSON.stringify(api.rowFilter, null, 2) : "",
  );
  const [maxPageSize, setMaxPageSize] = useState(
    api.maxPageSize != null ? String(api.maxPageSize) : "",
  );
  const [status, setStatus] = useState(api.status);
  const [publicAcknowledged, setPublicAcknowledged] = useState(api.publicAcknowledged);
  const [anonymousWriteAcknowledged, setAnonymousWriteAcknowledged] = useState(
    api.anonymousWriteAcknowledged,
  );
  const [formError, setFormError] = useState<string | null>(null);

  // Re-seed local state whenever a different (or freshly refetched) endpoint
  // is opened for editing.
  useEffect(() => {
    if (!open) return;
    setName(api.name);
    setDescription(api.description ?? "");
    setAccessMode(api.accessMode);
    setExposedFieldIds(api.exposedFieldIds);
    setQueryableFieldIds(api.queryableFieldIds);
    setWriteOperations(toWriteOperations(api.writeOperations ?? []));
    setWritableFieldIds(api.writableFieldIds ?? []);
    setRequiredWritableFieldIds(api.requiredWritableFieldIds ?? []);
    setDailyWriteQuota(api.dailyWriteQuota != null ? String(api.dailyWriteQuota) : "");
    setRowFilterText(api.rowFilter ? JSON.stringify(api.rowFilter, null, 2) : "");
    setMaxPageSize(api.maxPageSize != null ? String(api.maxPageSize) : "");
    setStatus(api.status);
    setPublicAcknowledged(api.publicAcknowledged);
    setAnonymousWriteAcknowledged(api.anonymousWriteAcknowledged);
    setFormError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, api.id]);

  const fields = table?.fields ?? [];
  const writesEnabled = writeOperations.length > 0;
  const needsAnonWriteAck = accessMode === "public" && writesEnabled;

  const rowFilterParsed = useMemo(() => {
    if (!rowFilterText.trim()) return { ok: true as const, value: undefined };
    try {
      return { ok: true as const, value: JSON.parse(rowFilterText) };
    } catch {
      return { ok: false as const, value: undefined };
    }
  }, [rowFilterText]);

  const maxPageSizeParsed = useMemo(() => {
    if (!maxPageSize.trim()) return { ok: true as const, value: undefined };
    const n = Number(maxPageSize);
    if (!Number.isInteger(n) || n <= 0) return { ok: false as const, value: undefined };
    return { ok: true as const, value: n };
  }, [maxPageSize]);

  const dailyWriteQuotaParsed = useMemo(() => {
    if (!dailyWriteQuota.trim()) return { ok: true as const, value: null as number | null };
    const n = Number(dailyWriteQuota);
    if (!Number.isInteger(n) || n < 1) return { ok: false as const, value: null };
    return { ok: true as const, value: n };
  }, [dailyWriteQuota]);

  // Cache TTL in MINUTES in the UI; 0 = off, otherwise min 5. Stored as seconds.
  const [cacheTtlMinutes, setCacheTtlMinutes] = useState(String(Math.round((api.cacheTtlSeconds ?? 600) / 60)));
  const cacheTtlParsed = useMemo(() => {
    if (!cacheTtlMinutes.trim()) return { ok: true as const, value: undefined };
    const m = Number(cacheTtlMinutes);
    if (!Number.isInteger(m) || m < 0) return { ok: false as const, value: undefined };
    if (m !== 0 && m < 5) return { ok: false as const, value: undefined }; // 5-min floor
    return { ok: true as const, value: m * 60 };
  }, [cacheTtlMinutes]);

  const canSubmit =
    name.trim().length > 0 &&
    exposedFieldIds.length > 0 &&
    queryableFieldIds.every((id) => exposedFieldIds.includes(id)) &&
    requiredWritableFieldIds.every((id) => writableFieldIds.includes(id)) &&
    (accessMode !== "public" || publicAcknowledged) &&
    (!needsAnonWriteAck || anonymousWriteAcknowledged) &&
    rowFilterParsed.ok &&
    maxPageSizeParsed.ok &&
    dailyWriteQuotaParsed.ok &&
    cacheTtlParsed.ok;

  function toggleExposed(fieldId: string) {
    const willBeExposed = !exposedFieldIds.includes(fieldId);
    setExposedFieldIds((prev) =>
      prev.includes(fieldId) ? prev.filter((id) => id !== fieldId) : [...prev, fieldId],
    );
    // Removing a field from the allowlist must also drop it from the queryable
    // set (queryable ⊆ exposed). Only prune when it's being removed, not added.
    if (!willBeExposed) {
      setQueryableFieldIds((prev) => prev.filter((id) => id !== fieldId));
    }
  }

  function toggleQueryable(fieldId: string) {
    if (!exposedFieldIds.includes(fieldId)) return;
    setQueryableFieldIds((prev) =>
      prev.includes(fieldId) ? prev.filter((id) => id !== fieldId) : [...prev, fieldId],
    );
  }

  function toggleWritable(fieldId: string) {
    const willBeWritable = !writableFieldIds.includes(fieldId);
    setWritableFieldIds((prev) =>
      prev.includes(fieldId) ? prev.filter((id) => id !== fieldId) : [...prev, fieldId],
    );
    if (!willBeWritable) {
      setRequiredWritableFieldIds((prev) => prev.filter((id) => id !== fieldId));
    }
  }

  function toggleRequired(fieldId: string) {
    if (!writableFieldIds.includes(fieldId)) return;
    setRequiredWritableFieldIds((prev) =>
      prev.includes(fieldId) ? prev.filter((id) => id !== fieldId) : [...prev, fieldId],
    );
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    if (!canSubmit) {
      if (!rowFilterParsed.ok) setFormError("Row filter must be valid JSON");
      else if (!maxPageSizeParsed.ok) setFormError("Max page size must be a positive integer");
      else if (!dailyWriteQuotaParsed.ok) setFormError("Daily write quota must be a positive integer");
      else if (!cacheTtlParsed.ok) setFormError("Cache TTL must be 0 (off) or at least 5 minutes");
      return;
    }
    try {
      await updateApi.mutateAsync({
        id: api.id,
        data: {
          name: name.trim(),
          description: description.trim() || undefined,
          accessMode,
          exposedFieldIds: exposedFieldIds as [string, ...string[]],
          queryableFieldIds,
          rowFilter: rowFilterParsed.value,
          maxPageSize: maxPageSizeParsed.value,
          ...(cacheTtlParsed.value !== undefined ? { cacheTtlSeconds: cacheTtlParsed.value } : {}),
          status,
          publicAcknowledged: accessMode === "public" ? publicAcknowledged : undefined,
          writeOperations,
          writableFieldIds,
          requiredWritableFieldIds,
          anonymousWriteAcknowledged: needsAnonWriteAck ? anonymousWriteAcknowledged : undefined,
          // Empty input clears to unlimited (null); otherwise set the positive int.
          dailyWriteQuota: dailyWriteQuotaParsed.value,
        },
      });
      onOpenChange(false);
    } catch (err) {
      if (err instanceof ApiError) {
        const details = err.details;
        const detailText =
          details !== undefined && details !== null
            ? typeof details === "string"
              ? details
              : JSON.stringify(details)
            : null;
        setFormError(detailText ? `${err.message}: ${detailText}` : err.message);
      } else {
        setFormError("Failed to save changes. Please try again.");
      }
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/50 z-40" />
        <Dialog.Content className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-full max-w-lg bg-surface border border-border rounded-xl shadow-xl z-50 p-6 max-h-[85vh] overflow-y-auto">
          <div className="flex items-center justify-between mb-4">
            <Dialog.Title className="text-lg font-semibold text-text">Edit endpoint</Dialog.Title>
            <Dialog.Close asChild>
              <button className="p-1 rounded hover:bg-surface-2 text-text-muted hover:text-text transition-colors">
                <X size={18} />
              </button>
            </Dialog.Close>
          </div>

          <form onSubmit={handleSubmit} className="space-y-4">
            <div>
              <label htmlFor="dea-name" className="block text-sm font-medium text-text mb-1.5">
                Name
              </label>
              <input
                id="dea-name"
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-bg border border-border rounded-md text-text focus:outline-none focus:ring-2 focus:ring-accent/50 focus:border-accent transition-colors"
                required
              />
            </div>

            <div>
              <label htmlFor="dea-description" className="block text-sm font-medium text-text mb-1.5">
                Description
              </label>
              <textarea
                id="dea-description"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                rows={2}
                className="w-full px-3 py-2 text-sm bg-bg border border-border rounded-md text-text focus:outline-none focus:ring-2 focus:ring-accent/50 focus:border-accent transition-colors resize-none"
              />
            </div>

            <div>
              <span className="block text-sm font-medium text-text mb-1.5">Status</span>
              <div className="flex gap-2">
                <button
                  type="button"
                  onClick={() => setStatus("active")}
                  className={`px-3 py-1.5 text-sm rounded-md border transition-colors ${
                    status === "active"
                      ? "bg-accent text-white border-accent"
                      : "border-border text-text-muted hover:text-text"
                  }`}
                >
                  Active
                </button>
                <button
                  type="button"
                  onClick={() => setStatus("disabled")}
                  className={`px-3 py-1.5 text-sm rounded-md border transition-colors ${
                    status === "disabled"
                      ? "bg-accent text-white border-accent"
                      : "border-border text-text-muted hover:text-text"
                  }`}
                >
                  Disabled
                </button>
              </div>
            </div>

            <AccessModeToggle value={accessMode} onChange={setAccessMode} />

            <FieldAllowlistPickers
              fields={fields}
              exposedFieldIds={exposedFieldIds}
              queryableFieldIds={queryableFieldIds}
              onToggleExposed={toggleExposed}
              onToggleQueryable={toggleQueryable}
            />

            <WriteOperationsToggle value={writeOperations} onChange={setWriteOperations} />

            {writesEnabled && (
              <>
                <WritableFieldPicker
                  fields={fields}
                  writableFieldIds={writableFieldIds}
                  onToggleWritable={toggleWritable}
                />
                <RequiredWritableFieldPicker
                  fields={fields}
                  writableFieldIds={writableFieldIds}
                  requiredWritableFieldIds={requiredWritableFieldIds}
                  onToggleRequired={toggleRequired}
                />
                <DailyWriteQuotaInput value={dailyWriteQuota} onChange={setDailyWriteQuota} />
              </>
            )}

            <RowFilterField id="dea-filter" value={rowFilterText} onChange={setRowFilterText} fields={fields} />

            <div>
              <label htmlFor="dea-max-page-size" className="block text-sm font-medium text-text mb-1.5">
                Max page size (optional)
              </label>
              <input
                id="dea-max-page-size"
                type="number"
                min={1}
                step={1}
                value={maxPageSize}
                onChange={(e) => setMaxPageSize(e.target.value)}
                placeholder="Default limit"
                className="w-full px-3 py-2 text-sm bg-bg border border-border rounded-md text-text placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-accent/50 focus:border-accent transition-colors"
              />
            </div>

            <div>
              <label htmlFor="dea-cache-ttl" className="block text-sm font-medium text-text mb-1.5">
                Cache responses (minutes)
              </label>
              <input
                id="dea-cache-ttl"
                type="number"
                min={0}
                step={1}
                value={cacheTtlMinutes}
                onChange={(e) => setCacheTtlMinutes(e.target.value)}
                placeholder="10"
                className="w-full px-3 py-2 text-sm bg-bg border border-border rounded-md text-text placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-accent/50 focus:border-accent transition-colors"
              />
              <p className="mt-1 text-xs text-text-muted">
                0 = off. Minimum 5 minutes. Cache auto-refreshes when the table's data changes.
              </p>
            </div>

            {accessMode === "public" && (
              <PublicAcknowledgeCheckbox checked={publicAcknowledged} onChange={setPublicAcknowledged} />
            )}

            {needsAnonWriteAck && (
              <AnonymousWriteAcknowledgeCheckbox
                checked={anonymousWriteAcknowledged}
                onChange={setAnonymousWriteAcknowledged}
              />
            )}

            {formError && <p className="text-sm text-danger">{formError}</p>}

            <div className="flex justify-end gap-2 pt-2">
              <Dialog.Close asChild>
                <button
                  type="button"
                  className="px-4 py-2 text-sm text-text-muted hover:text-text hover:bg-surface-2 rounded-md transition-colors"
                >
                  Cancel
                </button>
              </Dialog.Close>
              <button
                type="submit"
                disabled={!canSubmit || updateApi.isPending}
                className="px-4 py-2 text-sm font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {updateApi.isPending ? "Saving…" : "Save changes"}
              </button>
            </div>
          </form>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
