"use client";

/**
 * Attachment field input.
 *
 * Local state tracks the current attached files (string[] of {fileId, name,
 * mime, size, dataUrl}). Each upload / removal also fires an audit event via
 * `onAttachmentEvent` (the form's wiring decides what to do with it — on the
 * process view it POSTs to the audit-log table).
 *
 * Files are read as base64 dataUrls; large files are rejected client-side
 * (default 2 MB) so the inline blob doesn't blow up the form payload.
 */

import { useRef } from "react";
import { Paperclip, Plus, X, FileText, Image as ImageIcon } from "lucide-react";
import { safeAttachmentHref } from "../../lib/public-page";

export type AttachmentItem = {
  fileId: string;
  fileName: string;
  mimeType: string;
  size: number;
  dataUrl?: string;
  storageUrl?: string;
  uploadedAt?: string;
};

export type AttachmentEventPayload = {
  action: "added" | "removed" | "replaced";
  file: AttachmentItem;
};

type Config = {
  maxFiles?: number;
  maxFileSizeMB?: number;
  accept?: string;
};

type Props = {
  value: AttachmentItem[];
  config?: Config;
  disabled?: boolean;
  emptyLabel?: string;
  attachLabel?: string;
  onChange: (next: AttachmentItem[]) => void;
  onAttachmentEvent?: (event: AttachmentEventPayload) => void;
};

export function AttachmentInput({
  value,
  config,
  disabled,
  emptyLabel = "No attachments.",
  attachLabel = "Attach",
  onChange,
  onAttachmentEvent,
}: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const maxFiles = config?.maxFiles ?? 10;
  const maxBytes = (config?.maxFileSizeMB ?? 2) * 1024 * 1024;
  const accept = config?.accept;

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const remaining = Math.max(0, maxFiles - value.length);
    const picked = Array.from(files).slice(0, remaining);
    const next: AttachmentItem[] = [...value];
    for (const f of picked) {
      if (f.size > maxBytes) {
        // eslint-disable-next-line no-alert
        alert(`"${f.name}" is too large (max ${config?.maxFileSizeMB ?? 2} MB).`);
        continue;
      }
      const dataUrl = await readAsDataUrl(f);
      const item: AttachmentItem = {
        fileId: cryptoRandomId(),
        fileName: f.name,
        mimeType: f.type || "application/octet-stream",
        size: f.size,
        dataUrl,
        uploadedAt: new Date().toISOString(),
      };
      next.push(item);
      onAttachmentEvent?.({ action: "added", file: item });
    }
    onChange(next);
    if (inputRef.current) inputRef.current.value = "";
  };

  const remove = (i: number) => {
    const removed = value[i];
    if (!removed) return;
    onChange(value.filter((_, j) => j !== i));
    onAttachmentEvent?.({ action: "removed", file: removed });
  };

  const open = (item: AttachmentItem) => {
    const href = safeAttachmentHref(item.dataUrl ?? item.storageUrl);
    if (!href) return;
    if (href.startsWith("data:")) {
      const anchor = document.createElement("a");
      anchor.href = href;
      anchor.download = item.fileName || "download";
      anchor.rel = "noopener";
      anchor.click();
      return;
    }
    window.open(href, "_blank", "noopener");
  };

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-2">
        {value.map((item, i) => (
          <button
            key={item.fileId}
            type="button"
            onClick={() => open(item)}
            className="group inline-flex items-center gap-1.5 px-2 py-1 text-[11px] border border-border rounded bg-surface-2/40 hover:border-accent/40 hover:bg-surface-2"
            title={`Open ${item.fileName} (${formatBytes(item.size)})`}
          >
            {item.mimeType.startsWith("image/") && item.dataUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={item.dataUrl} alt={item.fileName} className="w-6 h-6 rounded object-cover" />
            ) : item.mimeType.startsWith("image/") ? (
              <ImageIcon size={12} className="text-text-muted" />
            ) : (
              <FileText size={12} className="text-text-muted" />
            )}
            <span className="text-text truncate max-w-[160px]">{item.fileName}</span>
            <span className="text-text-muted">{formatBytes(item.size)}</span>
            {!disabled && (
              <span
                role="button"
                tabIndex={-1}
                onClick={(e) => { e.stopPropagation(); remove(i); }}
                className="ml-1 p-0.5 rounded text-text-muted hover:text-danger"
                aria-label="Remove"
              >
                <X size={11} />
              </span>
            )}
          </button>
        ))}
        {!disabled && value.length < maxFiles && (
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            className="inline-flex items-center gap-1 px-2 py-1 text-[11px] border border-dashed border-border rounded text-text-muted hover:text-accent hover:border-accent/40"
          >
            <Plus size={12} /> <Paperclip size={11} /> {attachLabel}
          </button>
        )}
      </div>
      <input
        ref={inputRef}
        type="file"
        multiple
        accept={accept}
        className="hidden"
        onChange={(e) => handleFiles(e.target.files)}
      />
      {value.length === 0 && disabled && (
        <p className="text-[11px] text-text-muted italic">{emptyLabel}</p>
      )}
    </div>
  );
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

function cryptoRandomId(): string {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) return crypto.randomUUID();
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
