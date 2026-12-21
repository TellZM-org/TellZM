"use client";

import { useState } from "react";
import { Download, FileSpreadsheet, Loader2, Printer } from "lucide-react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { api } from "../../lib/api-client";

type Props = {
  reportId: string;
};

export function ExportMenu({ reportId }: Props) {
  const [exporting, setExporting] = useState(false);

  const exportCsv = async () => {
    setExporting(true);
    try {
      const result = await api.post<{ files: Array<{ name: string; content: string }> }>(
        `/reports/${reportId}/export/csv`,
      );
      for (const file of result.files) {
        const blob = new Blob([file.content], { type: "text/csv" });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = file.name;
        a.click();
        URL.revokeObjectURL(url);
      }
    } catch {
      // silent — user sees no download
    } finally {
      setExporting(false);
    }
  };

  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button className="flex items-center gap-1.5 px-3 py-1.5 text-xs border border-border rounded text-text-muted hover:text-text">
          {exporting ? <Loader2 size={12} className="animate-spin" /> : <Download size={12} />}
          Export
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={4}
          className="bg-surface border border-border rounded-lg shadow-lg p-1 z-50 min-w-[180px]"
        >
          <DropdownMenu.Item
            onClick={() => void exportCsv()}
            disabled={exporting}
            className="flex items-center gap-2 px-2 py-1.5 text-sm text-text rounded-md hover:bg-surface-2 cursor-pointer outline-none"
          >
            <FileSpreadsheet size={14} />
            Export as CSV
          </DropdownMenu.Item>
          <DropdownMenu.Item
            onClick={() => window.print()}
            className="flex items-center gap-2 px-2 py-1.5 text-sm text-text rounded-md hover:bg-surface-2 cursor-pointer outline-none"
          >
            <Printer size={14} />
            Print / Save as PDF
          </DropdownMenu.Item>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
