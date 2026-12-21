"use client";

/**
 * Media (attachment) cell.
 *
 * Files go straight to the workspace's configured storage via
 * `POST /workspaces/:workspaceId/uploads`; the cell value keeps only the
 * resulting reference. Images render as thumbnails, everything else as a file
 * chip. The value is stored as a list so one cell can hold a small gallery,
 * but a legacy single-object value still reads correctly.
 */

import { useRef, useState } from "react";
import { Paperclip, X, FileText, Loader2 } from "lucide-react";
import { StoredLink } from "../ui/StoredLink";
import type { AttachmentValue, FieldValue } from "@axon/shared-types";
import { uploadWorkspaceFile } from "../../lib/upload";

type Props = {
  value: FieldValue;
  config?: { maxFiles?: number; maxSizeMb?: number; accept?: string };
  workspaceId: string | undefined;
  readOnly?: boolean;
  onCommit: (value: FieldValue) => void;
};

export function toAttachmentList(value: FieldValue): AttachmentValue[] {
  if (!value) return [];
  const items = Array.isArray(value) ? value : [value];
  return items.filter(
    (v): v is AttachmentValue =>
      typeof v === "object" && v !== null && "url" in v && "attachmentId" in v,
  );
}

function isImage(item: AttachmentValue): boolean {
  if (item.mimeType) return item.mimeType.startsWith("image/");
  return /\.(png|jpe?g|gif|webp|svg)$/i.test(item.filename);
}

export function MediaCell({ value, config, workspaceId, readOnly, onCommit }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const items = toAttachmentList(value);
  const maxFiles = config?.maxFiles ?? 10;
  const canAdd = !readOnly && !!workspaceId && items.length < maxFiles;

  const upload = async (files: FileList | null) => {
    if (!files || files.length === 0 || !workspaceId) return;
    setUploading(true);
    setError(null);
    const next = [...items];
    try {
      for (const file of Array.from(files).slice(0, maxFiles - items.length)) {
        const result = await uploadWorkspaceFile(workspaceId, file);
        if ("error" in result) {
          setError(result.error);
          break;
        }
        next.push(result.data);
      }
      if (next.length !== items.length) onCommit(next as unknown as FieldValue);
    } finally {
      setUploading(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  const remove = (attachmentId: string) => {
    // The stored object stays put — dropping the reference is enough to take
    // it off the post, and keeps an accidental removal recoverable.
    onCommit(items.filter((i) => i.attachmentId !== attachmentId) as unknown as FieldValue);
  };

  return (
    <div className="px-2 py-1.5 space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        {items.map((item) => (
          <div key={item.attachmentId} className="relative group">
            <StoredLink href={item.url} kind="attachment" title={item.filename} downloadName={item.filename} className="block">
              {isImage(item) ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={item.url}
                  alt={item.filename}
                  className="w-16 h-16 rounded-md object-cover border border-border"
                />
              ) : (
                <span className="inline-flex items-center gap-1.5 px-2 py-1 text-[11px] border border-border rounded bg-surface-2/40 hover:border-accent/40">
                  <FileText size={12} className="text-text-muted" />
                  <span className="text-text truncate max-w-[140px]">{item.filename}</span>
                </span>
              )}
            </StoredLink>
            {!readOnly && (
              <button
                type="button"
                onClick={() => remove(item.attachmentId)}
                aria-label={`Remove ${item.filename}`}
                className="absolute -top-1.5 -right-1.5 p-0.5 rounded-full bg-surface border border-border text-text-muted hover:text-danger opacity-0 group-hover:opacity-100 focus:opacity-100 transition-opacity"
              >
                <X size={11} />
              </button>
            )}
          </div>
        ))}

        {canAdd && (
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            disabled={uploading}
            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] border border-dashed border-border rounded text-text-muted hover:text-accent hover:border-accent/40 disabled:opacity-50"
          >
            {uploading ? <Loader2 size={12} className="animate-spin" /> : <Paperclip size={12} />}
            {uploading ? "Uploading…" : "Add media"}
          </button>
        )}
      </div>

      {items.length === 0 && !canAdd && (
        <p className="text-[11px] text-text-muted italic">
          {workspaceId ? "No media." : "Media unavailable here."}
        </p>
      )}
      {error && <p className="text-[11px] text-danger">{error}</p>}

      <input
        ref={inputRef}
        type="file"
        multiple
        accept={config?.accept}
        className="hidden"
        onChange={(e) => void upload(e.target.files)}
      />
    </div>
  );
}
