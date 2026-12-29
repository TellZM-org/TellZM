"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Paperclip, FileText, Download, X, Upload, Loader2, AlertCircle } from "lucide-react";
import { API_URL, getAuthHeader } from "../../lib/api-client";
import { StoredLink } from "../ui/StoredLink";
import { safeAttachmentHref } from "../../lib/public-page";
import { notifyPlanLimitFromApi } from "@edition/client-events";
import { reportWorkRefusal } from "../../lib/work-refusal";
import { useViewOnly } from "../access/ViewOnly";

type Attachment = {
  id: string;
  name: string;
  url: string;
  mimeType: string;
  sizeBytes: number;
};

type AttachmentSectionProps = {
  /** When passed, the component fetches+manages its own attachment list.
   *  When omitted, falls back to the legacy read-only `attachments` prop. */
  taskId?: string;
  attachments?: Attachment[];
  onDelete?: (attachmentId: string) => void;
};

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function AttachmentSection({ taskId, attachments: initialAttachments, onDelete }: AttachmentSectionProps) {
  const isViewOnly = useViewOnly();
  const [isDragOver, setIsDragOver] = useState(false);
  const [items, setItems] = useState<Attachment[]>(initialAttachments ?? []);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // Sync from prop when no taskId (read-only mode).
  useEffect(() => {
    if (!taskId && initialAttachments) setItems(initialAttachments);
  }, [initialAttachments, taskId]);

  // Fetch attachments when taskId is provided.
  useEffect(() => {
    if (!taskId) return;
    let cancelled = false;
    (async () => {
      try {
        const auth = await getAuthHeader();
        const headers: Record<string, string> = {};
        if (auth) headers.Authorization = auth;
        const resp = await fetch(`${API_URL}/tasks/${taskId}/attachments`, { headers });
        const json = await resp.json();
        if (!cancelled && resp.ok && json.success) setItems(json.data);
      } catch {
        // silent — the panel still renders without the list
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [taskId]);

  const upload = useCallback(
    async (file: File) => {
      if (!taskId) return;
      setUploading(true);
      setError(null);
      try {
        const auth = await getAuthHeader();
        const form = new FormData();
        form.append("file", file);
        const headers: Record<string, string> = {};
        if (auth) headers.Authorization = auth;
        const resp = await fetch(`${API_URL}/tasks/${taskId}/attachments`, {
          method: "POST",
          body: form,
          headers,
        });
        const json = await resp.json();
        if (!resp.ok || !json.success) {
          if (typeof json?.error?.code === "string" && typeof json?.error?.message === "string") {
            notifyPlanLimitFromApi(json.error.code, json.error.message, json.error.details);
            reportWorkRefusal(json.error.message);
          }
          setError(json.error?.message ?? "Upload failed");
          return;
        }
        setItems((prev) => [json.data, ...prev]);
      } catch (e) {
        setError(e instanceof Error ? e.message : "Upload failed");
      } finally {
        setUploading(false);
      }
    },
    [taskId],
  );

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragOver(false);
    if (!taskId || isViewOnly) return;
    const file = e.dataTransfer.files?.[0];
    if (file) void upload(file);
  };

  const handleFile = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (file) void upload(file);
    e.target.value = "";
  };

  const handleDelete = async (id: string) => {
    if (onDelete) {
      onDelete(id);
      return;
    }
    if (!taskId) return;
    if (!confirm("Delete this attachment?")) return;
    try {
      const auth = await getAuthHeader();
      const headers: Record<string, string> = {};
      if (auth) headers.Authorization = auth;
      const resp = await fetch(`${API_URL}/attachments/${id}`, {
        method: "DELETE",
        headers,
      });
      const json = await resp.json();
      if (resp.ok && json.success) {
        setItems((prev) => prev.filter((a) => a.id !== id));
      } else {
        reportWorkRefusal(json.error?.message);
        setError(json.error?.message ?? "Delete failed");
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Delete failed");
    }
  };

  return (
    <div
      className="px-4 py-3 border-b border-border relative"
      onDragOver={(e) => {
        if (!taskId || isViewOnly) return;
        e.preventDefault();
        setIsDragOver(true);
      }}
      onDragLeave={() => setIsDragOver(false)}
      onDrop={handleDrop}
    >
      {isDragOver && (
        <div className="absolute inset-0 bg-accent/10 border-2 border-dashed border-accent rounded-lg flex items-center justify-center z-10 pointer-events-none">
          <span className="text-sm text-accent font-medium">Drop file to upload</span>
        </div>
      )}

      <div className="flex items-center gap-1 mb-2">
        <Paperclip size={14} className="text-text-muted" />
        <span className="text-sm font-medium text-text">Attachments</span>
        <span className="text-xs text-text-muted">({items.length})</span>
        {taskId && !isViewOnly && (
          <button
            onClick={() => inputRef.current?.click()}
            disabled={uploading}
            className="ml-auto text-xs text-accent hover:underline flex items-center gap-1"
          >
            {uploading ? <Loader2 size={12} className="animate-spin" /> : <Upload size={12} />}
            {uploading ? "Uploading…" : "Upload"}
          </button>
        )}
        <input ref={inputRef} type="file" className="hidden" onChange={handleFile} />
      </div>

      {error && (
        <div className="flex items-start gap-1.5 text-xs text-danger mb-2">
          <AlertCircle size={12} className="mt-0.5 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {items.length > 0 ? (
        <div className="space-y-1">
          {items.map((att) => (
            <div key={att.id} className="flex items-center gap-2 py-1 group">
              {att.mimeType.startsWith("image/") ? (
                <StoredLink
                  href={att.url}
                  kind="attachment"
                  unsafe="none"
                  title={att.name}
                  className="shrink-0"
                >
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img
                    src={safeAttachmentHref(att.url) ?? undefined}
                    alt=""
                    className="h-10 w-10 rounded object-cover border border-border"
                  />
                </StoredLink>
              ) : (
                <FileText size={14} className="text-text-muted shrink-0" />
              )}
              <span className="text-sm text-text truncate flex-1">{att.name}</span>
              <span className="text-xs text-text-muted">{formatSize(att.sizeBytes)}</span>
              <StoredLink href={att.url} kind="attachment" unsafe="none" title={`Download ${att.name}`} className="text-text-muted hover:text-text">
                <Download size={14} />
              </StoredLink>
              {!isViewOnly && (
                <button
                  onClick={() => handleDelete(att.id)}
                  className="opacity-0 group-hover:opacity-100 text-text-muted hover:text-danger"
                  aria-label={`Delete ${att.name}`}
                >
                  <X size={14} />
                </button>
              )}
            </div>
          ))}
        </div>
      ) : (
        <p className="text-xs text-text-muted">{taskId && !isViewOnly ? "Drag files here or click Upload" : "No attachments"}</p>
      )}
    </div>
  );
}
