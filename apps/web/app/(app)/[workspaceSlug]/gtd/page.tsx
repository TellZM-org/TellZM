"use client";

import { ListChecks } from "lucide-react";
import { GtdSpreadsheet } from "../../../../src/components/gtd/GtdSpreadsheet";

export default function GtdPage({
  params,
}: {
  params: { workspaceSlug: string };
}) {
  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center gap-2 px-6 py-3 border-b border-border">
        <ListChecks size={18} className="text-accent" />
        <h1 className="text-base font-semibold text-text">Get Things Done</h1>
      </div>

      {/* Spreadsheet */}
      <div className="flex-1 overflow-hidden">
        <GtdSpreadsheet />
      </div>
    </div>
  );
}
