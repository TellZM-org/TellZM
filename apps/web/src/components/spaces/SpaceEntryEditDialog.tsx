"use client";

import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X, Link2, Check } from "lucide-react";
import { CellEditor } from "../base/CellEditor";
import { usePatchSpaceEntry } from "../../hooks/useSpaces";
import { applyContentTypeOverride, visibleFieldIdsFor } from "./contentTypeOverrides";
import type { BaseField, FieldValue, ProjectedRecord, SpaceContentTypeDTO } from "@axon/shared-types";

type Props = {
  spaceId: string;
  workspaceId?: string;
  entry: ProjectedRecord;
  fields: BaseField[];
  contentTypes?: SpaceContentTypeDTO[];
  canEdit: boolean;
  open: boolean;
  onClose: () => void;
};

export function SpaceEntryEditDialog({ spaceId, workspaceId, entry, fields, contentTypes, canEdit, open, onClose }: Props) {
  const patchEntry = usePatchSpaceEntry(spaceId);
  const primaryField = fields.find((f) => f.isPrimary);
  const title = primaryField
    ? (entry.values[primaryField.id] as string) ?? "Untitled"
    : "Untitled";

  // Resolve the entry's content type (if any) so we can layer its
  // per-type field overrides on top of the base fields.
  const contentTypeId = entry.values["__contentTypeId"] as string | undefined;
  const activeCt = contentTypeId
    ? (contentTypes ?? []).find((ct) => ct.id === contentTypeId)
    : undefined;

  // Restrict the form to the content type's chosen fields + every default
  // space data point (primary + Category + Tags + any system field). Falls
  // back to all non-deleted fields when no content type is set.
  const visibleIds = visibleFieldIdsFor(activeCt, fields);
  const editableFields = fields.filter((f) => !f.deletedAt && (!visibleIds || visibleIds.has(f.id)));

  const commit = (fieldId: string, value: FieldValue) => {
    patchEntry.mutate({ entryId: entry.id, values: { [fieldId]: value } });
  };

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/60 z-50" />
        <Dialog.Content className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-full max-w-xl max-h-[85vh] bg-surface border border-border rounded-lg shadow-2xl z-50 flex flex-col">
          <div className="px-4 py-3 border-b border-border flex items-center justify-between gap-2">
            <Dialog.Title className="text-sm font-semibold text-text truncate flex-1">
              {title}
            </Dialog.Title>
            <ShareEntryButton entryId={entry.id} />
            <button onClick={onClose} className="text-text-muted hover:text-text">
              <X size={16} />
            </button>
          </div>
          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            {editableFields.map((field) => {
              const effective = applyContentTypeOverride(field, activeCt?.fieldOverrides);
              return (
                <div key={field.id} className="flex items-start gap-3">
                  <label className="text-xs text-text-muted w-28 flex-shrink-0 pt-2 truncate">
                    {field.name}
                    {field.isPrimary && <span className="text-danger ml-1">*</span>}
                  </label>
                  <div className="flex-1 border border-border rounded-md overflow-hidden bg-bg">
                    <CellEditor
                      field={effective}
                      value={entry.values[field.id] ?? null}
                      readOnly={!canEdit}
                      workspaceId={workspaceId}
                      recordId={entry.id}
                      onCommit={(v) => commit(field.id, v)}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function ShareEntryButton({ entryId }: { entryId: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    if (typeof window === "undefined") return;
    const p = new URLSearchParams(window.location.search);
    p.set("entry", entryId);
    const url = `${window.location.origin}${window.location.pathname}?${p.toString()}`;
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      // Fallback for browsers without permission — quietly select the URL.
      const ta = document.createElement("textarea");
      ta.value = url;
      document.body.appendChild(ta);
      ta.select();
      try {
        document.execCommand("copy");
      } catch {
        /* ignore */
      }
      document.body.removeChild(ta);
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };
  return (
    <button
      type="button"
      onClick={() => void copy()}
      title="Copy entry link"
      className={`inline-flex items-center gap-1 px-2 py-1 text-[10px] rounded-md border transition-colors ${
        copied
          ? "border-success/40 text-success bg-success/10"
          : "border-border text-text-muted hover:text-accent hover:border-accent/40"
      }`}
    >
      {copied ? <Check size={12} /> : <Link2 size={12} />}
      {copied ? "Copied" : "Share"}
    </button>
  );
}
