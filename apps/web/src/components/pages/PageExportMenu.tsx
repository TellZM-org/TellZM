"use client";

import { useState, useRef, useEffect } from "react";
import { Download, FileText, Code, Printer } from "lucide-react";
import { useToast } from "../ui/Toast";
import { getAuthHeader } from "../../lib/api-client";
import { absoluteApiUrl } from "../../lib/api-url";

type Props = { pageId: string; pageTitle: string };

export function PageExportMenu({ pageId, pageTitle }: Props) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const { toast } = useToast();

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDoc);
    return () => document.removeEventListener("mousedown", onDoc);
  }, [open]);

  async function downloadFile(format: "markdown" | "html") {
    setOpen(false);
    try {
      const auth = await getAuthHeader();
      const res = await fetch(
        `${absoluteApiUrl()}/pages/${pageId}/export?format=${format}`,
        {
          credentials: "include",
          headers: auth ? { Authorization: auth } : {},
        },
      );
      if (!res.ok) throw new Error(`Export failed (${res.status})`);
      const blob = await res.blob();
      const ext = format === "markdown" ? "md" : "html";
      const safeName = pageTitle.replace(/[^a-z0-9-_]+/gi, "_") || "page";
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `${safeName}.${ext}`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(a.href);
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "Export failed");
    }
  }

  function printPdf() {
    setOpen(false);
    // Browser-native PDF: user picks "Save as PDF" in the print dialog. Works
    // without any server-side PDF dependency.
    window.print();
  }

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="p-1.5 rounded hover:bg-surface-2 transition-colors"
        title="Export"
      >
        <Download size={15} />
      </button>
      {open && (
        <div className="absolute right-0 mt-1 w-44 bg-surface border border-border rounded-lg shadow-lg z-50 py-1">
          <button
            type="button"
            onClick={() => void downloadFile("markdown")}
            className="flex items-center gap-2 w-full px-3 py-1.5 text-sm text-text hover:bg-surface-2"
          >
            <FileText size={14} /> Markdown (.md)
          </button>
          <button
            type="button"
            onClick={() => void downloadFile("html")}
            className="flex items-center gap-2 w-full px-3 py-1.5 text-sm text-text hover:bg-surface-2"
          >
            <Code size={14} /> HTML (.html)
          </button>
          <button
            type="button"
            onClick={printPdf}
            className="flex items-center gap-2 w-full px-3 py-1.5 text-sm text-text hover:bg-surface-2"
          >
            <Printer size={14} /> PDF (Print → Save as PDF)
          </button>
        </div>
      )}
    </div>
  );
}
