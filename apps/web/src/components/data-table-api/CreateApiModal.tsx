"use client";

import { useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X, Copy, Check } from "lucide-react";
import type { AccessMode, DataTableApiDTO, WriteOperation } from "@axon/shared-types";
import { RowFilterField } from "./RowFilterField";
import { ApiError } from "../../lib/api-client";
import { useBaseTables, useBaseTable } from "../../hooks/useBaseTables";
import { useCreateDataTableApi } from "../../hooks/useDataTableApis";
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

type CreateApiModalProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workspaceId: string;
  /** Pre-select a table (e.g. opened from the table detail panel) and skip the picker. */
  initialTableId?: string;
};

export function CreateApiModal({
  open,
  onOpenChange,
  workspaceId,
  initialTableId,
}: CreateApiModalProps) {
  const [tableId, setTableId] = useState<string>(initialTableId ?? "");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [accessMode, setAccessMode] = useState<AccessMode>("authenticated");
  const [exposedFieldIds, setExposedFieldIds] = useState<string[]>([]);
  const [queryableFieldIds, setQueryableFieldIds] = useState<string[]>([]);
  const [writeOperations, setWriteOperations] = useState<WriteOperation[]>([]);
  const [writableFieldIds, setWritableFieldIds] = useState<string[]>([]);
  const [requiredWritableFieldIds, setRequiredWritableFieldIds] = useState<string[]>([]);
  const [dailyWriteQuota, setDailyWriteQuota] = useState("");
  const [rowFilterText, setRowFilterText] = useState("");
  const [publicAcknowledged, setPublicAcknowledged] = useState(false);
  const [anonymousWriteAcknowledged, setAnonymousWriteAcknowledged] = useState(false);
  const [created, setCreated] = useState<DataTableApiDTO | null>(null);
  const [copied, setCopied] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const { data: tables } = useBaseTables(workspaceId);
  const { data: table } = useBaseTable(tableId || undefined);
  const createApi = useCreateDataTableApi(tableId);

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

  const dailyWriteQuotaParsed = useMemo(() => {
    if (!dailyWriteQuota.trim()) return { ok: true as const, value: undefined as number | undefined };
    const n = Number(dailyWriteQuota);
    if (!Number.isInteger(n) || n < 1) return { ok: false as const, value: undefined };
    return { ok: true as const, value: n };
  }, [dailyWriteQuota]);

  const canSubmit =
    !!tableId &&
    name.trim().length > 0 &&
    exposedFieldIds.length > 0 &&
    queryableFieldIds.every((id) => exposedFieldIds.includes(id)) &&
    requiredWritableFieldIds.every((id) => writableFieldIds.includes(id)) &&
    (accessMode !== "public" || publicAcknowledged) &&
    (!needsAnonWriteAck || anonymousWriteAcknowledged) &&
    dailyWriteQuotaParsed.ok;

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
    // Removing from writable must also drop from required (required ⊆ writable).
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

  function reset() {
    setTableId(initialTableId ?? "");
    setName("");
    setDescription("");
    setAccessMode("authenticated");
    setExposedFieldIds([]);
    setQueryableFieldIds([]);
    setWriteOperations([]);
    setWritableFieldIds([]);
    setRequiredWritableFieldIds([]);
    setDailyWriteQuota("");
    setRowFilterText("");
    setPublicAcknowledged(false);
    setAnonymousWriteAcknowledged(false);
    setCreated(null);
    setCopied(false);
    setFormError(null);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    if (!canSubmit) return;
    if (!rowFilterParsed.ok) {
      setFormError("Row filter must be valid JSON");
      return;
    }
    if (!dailyWriteQuotaParsed.ok) {
      setFormError("Daily write quota must be a positive integer");
      return;
    }
    if (exposedFieldIds.length === 0) return;
    const allowlist = exposedFieldIds as [string, ...string[]];
    try {
      const result = await createApi.mutateAsync({
        name: name.trim(),
        description: description.trim() || undefined,
        accessMode,
        exposedFieldIds: allowlist,
        queryableFieldIds,
        rowFilter: rowFilterParsed.value,
        publicAcknowledged: accessMode === "public" ? publicAcknowledged : undefined,
        writeOperations: writeOperations.length > 0 ? writeOperations : undefined,
        writableFieldIds: writableFieldIds.length > 0 ? writableFieldIds : undefined,
        requiredWritableFieldIds:
          requiredWritableFieldIds.length > 0 ? requiredWritableFieldIds : undefined,
        anonymousWriteAcknowledged: needsAnonWriteAck ? anonymousWriteAcknowledged : undefined,
        dailyWriteQuota: dailyWriteQuotaParsed.value,
      });
      setCreated(result);
    } catch (err) {
      setFormError(
        err instanceof ApiError ? err.message : "Failed to create endpoint. Please try again.",
      );
    }
  }

  function handleOpenChange(next: boolean) {
    if (!next) reset();
    onOpenChange(next);
  }

  async function copyUrl() {
    if (!created) return;
    try {
      await navigator.clipboard.writeText(created.endpointUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore
    }
  }

  return (
    <Dialog.Root open={open} onOpenChange={handleOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/50 z-40" />
        <Dialog.Content className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-full max-w-lg bg-surface border border-border rounded-xl shadow-xl z-50 p-6 max-h-[85vh] overflow-y-auto">
          <div className="flex items-center justify-between mb-4">
            <Dialog.Title className="text-lg font-semibold text-text">
              {created ? "Endpoint created" : "New Data API"}
            </Dialog.Title>
            <Dialog.Close asChild>
              <button className="p-1 rounded hover:bg-surface-2 text-text-muted hover:text-text transition-colors">
                <X size={18} />
              </button>
            </Dialog.Close>
          </div>

          {created ? (
            <div className="space-y-4">
              <p className="text-sm text-text-muted">
                Your endpoint is live. Copy the URL below — for authenticated
                endpoints you&apos;ll still need to issue an API key before
                calling it.
              </p>
              <div className="flex items-center gap-2">
                <input
                  readOnly
                  value={created.endpointUrl}
                  className="flex-1 px-3 py-2 text-sm bg-bg border border-border rounded-md text-text font-mono"
                />
                <button
                  type="button"
                  onClick={copyUrl}
                  className="p-2 rounded-md border border-border text-text-muted hover:text-text hover:bg-surface-2 transition-colors"
                  aria-label="Copy endpoint URL"
                >
                  {copied ? <Check size={16} /> : <Copy size={16} />}
                </button>
              </div>
              <div className="flex justify-end pt-2">
                <button
                  type="button"
                  onClick={() => handleOpenChange(false)}
                  className="px-4 py-2 text-sm font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors"
                >
                  Done
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4">
              {!initialTableId && (
                <div>
                  <label htmlFor="dta-table" className="block text-sm font-medium text-text mb-1.5">
                    Table
                  </label>
                  <select
                    id="dta-table"
                    value={tableId}
                    onChange={(e) => {
                      setTableId(e.target.value);
                      setExposedFieldIds([]);
                      setQueryableFieldIds([]);
                      setWritableFieldIds([]);
                      setRequiredWritableFieldIds([]);
                    }}
                    className="w-full px-3 py-2 text-sm bg-bg border border-border rounded-md text-text focus:outline-none focus:ring-2 focus:ring-accent/50 focus:border-accent transition-colors"
                    required
                  >
                    <option value="" disabled>
                      Select a table…
                    </option>
                    {(tables ?? []).map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              <div>
                <label htmlFor="dta-name" className="block text-sm font-medium text-text mb-1.5">
                  Name
                </label>
                <input
                  id="dta-name"
                  type="text"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="e.g. Contacts feed"
                  className="w-full px-3 py-2 text-sm bg-bg border border-border rounded-md text-text placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-accent/50 focus:border-accent transition-colors"
                  required
                />
              </div>

              <div>
                <label htmlFor="dta-description" className="block text-sm font-medium text-text mb-1.5">
                  Description
                </label>
                <textarea
                  id="dta-description"
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  rows={2}
                  className="w-full px-3 py-2 text-sm bg-bg border border-border rounded-md text-text placeholder:text-text-muted focus:outline-none focus:ring-2 focus:ring-accent/50 focus:border-accent transition-colors resize-none"
                />
              </div>

              <AccessModeToggle value={accessMode} onChange={setAccessMode} />

              {tableId && (
                <>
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

                  <RowFilterField id="dta-filter" value={rowFilterText} onChange={setRowFilterText} fields={fields} />
                </>
              )}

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
                  disabled={!canSubmit || createApi.isPending}
                  className="px-4 py-2 text-sm font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  {createApi.isPending ? "Creating…" : "Create endpoint"}
                </button>
              </div>
            </form>
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
