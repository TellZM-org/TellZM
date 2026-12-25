"use client";

import { useState, useCallback } from "react";
import { Loader2, Settings, RefreshCw, Maximize2, Minimize2, Database, FolderKanban, BarChart3, MessageSquare, ExternalLink, AlertCircle, RotateCw } from "lucide-react";
import { useEmbedData } from "../../../hooks/usePages";
import { isClosedEntry } from "../../../lib/closed-entry";
import { isClosedAnswer } from "../../../lib/closed-answer";
import { EmbedEditMode } from "../embed/EmbedEditMode";
import { useQueryClient } from "@tanstack/react-query";
import dynamic from "next/dynamic";

const EmbedConfigPanel = dynamic(() => import("../embed/EmbedConfigPanel").then((m) => ({ default: m.EmbedConfigPanel })), { ssr: false });
const EmbedTableView = dynamic(() => import("../embed/EmbedTableView").then((m) => ({ default: m.EmbedTableView })), { ssr: false });
const EmbedKanbanView = dynamic(() => import("../embed/EmbedKanbanView").then((m) => ({ default: m.EmbedKanbanView })), { ssr: false });
const EmbedProjectView = dynamic(() => import("../embed/EmbedProjectView").then((m) => ({ default: m.EmbedProjectView })), { ssr: false });
const EmbedReportView = dynamic(() => import("../embed/EmbedReportView").then((m) => ({ default: m.EmbedReportView })), { ssr: false });
const EmbedSpaceView = dynamic(() => import("../embed/EmbedSpaceView").then((m) => ({ default: m.EmbedSpaceView })), { ssr: false });
const EmbedRoutineView = dynamic(() => import("../embed/EmbedRoutineView").then((m) => ({ default: m.EmbedRoutineView })), { ssr: false });

type Block = {
  /** Undefined for an island nested in a column or a toggle: it has no row of its own. */
  id?: string;
  type: string;
  content: unknown;
  props: Record<string, unknown>;
  direction: string;
  pageId?: string;
};

type ViewConfig = {
  layout: string;
  editMode?: string;
  groupByFieldId?: string;
  filters?: Array<{ key: string; value: string }>;
};

type Props = {
  block: Block;
  readOnly?: boolean;
  onUpdate: (content: unknown, props?: Record<string, unknown>) => void;
  /**
   * The block's settings are not yet stored (spec 079 T095). The server reads
   * an embed's source from the stored row, so the data is not requested until
   * the save that carries them has answered; the loading state shows meanwhile.
   */
  unsaved?: boolean;
};

const SOURCE_ICONS: Record<string, typeof Database> = {
  base_table: Database,
  project: FolderKanban,
  report: BarChart3,
  space: MessageSquare,
  routine: RotateCw,
};

const SOURCE_LABELS: Record<string, string> = {
  base_table: "Data Table",
  project: "Project",
  report: "Report",
  space: "Space",
  routine: "Routine",
};

export function EmbedBlock({ block, readOnly, onUpdate, unsaved = false }: Props) {
  const [showConfig, setShowConfig] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const qc = useQueryClient();

  const sourceType = (block.props.sourceType as string) ?? "";
  const sourceId = (block.props.sourceId as string) ?? "";
  const viewConfig = (block.props.viewConfig as ViewConfig) ?? { layout: "table" };
  // The page the block is shown on. A stored `props.pageId` (nothing writes one) is
  // ignored: a block's own settings must never choose the route its data comes from.
  const pageId = block.pageId ?? "";

  const query = useEmbedData(pageId || undefined, sourceId && !unsaved ? block.id : undefined);
  const { data, isError } = query;
  // Closed and deleted look the same: the text must not say which of the two it is.
  const unavailable = !unsaved && (isClosedEntry(data) || isClosedAnswer(query.error));
  const isLoading = query.isLoading || (unsaved && sourceId !== "");

  const embedData = data as Record<string, unknown> | undefined;
  const fields = (embedData?.fields ?? []) as Array<{ id: string; name: string; type: string }>;
  const records = (embedData?.records ?? []) as Array<Record<string, unknown>>;
  const aggregations = (embedData?.aggregations ?? {}) as Record<string, unknown>;
  const warnings = (embedData?.warnings ?? []) as string[];
  const report = (embedData?.report ?? null) as Record<string, unknown> | null;
  const routine = (embedData?.routine ?? null) as Record<string, unknown> | null;

  const SourceIcon = SOURCE_ICONS[sourceType] ?? Database;
  const sourceLabel = SOURCE_LABELS[sourceType] ?? sourceType;

  const handleRefresh = useCallback(() => {
    void qc.invalidateQueries({ queryKey: ["pages", "embed", pageId, block.id] });
  }, [qc, pageId, block.id]);

  if (!sourceId) {
    return (
      <div className="border-2 border-dashed border-border rounded-xl p-10 text-center bg-surface/50">
        {readOnly ? (
          <p className="text-sm text-text-muted">Embed not configured</p>
        ) : (
          <>
            <Database size={28} className="mx-auto text-text-muted/40 mb-3" />
            <p className="text-sm text-text-muted mb-1">Embed Live Data</p>
            <p className="text-xs text-text-muted/60 mb-4">Tables, projects, reports, or spaces</p>
            <button
              type="button"
              onClick={() => setShowConfig(true)}
              className="px-4 py-2 text-sm bg-accent text-white rounded-lg hover:bg-accent-hover transition-colors"
            >
              Configure
            </button>
            {showConfig && (
              <EmbedConfigPanel
                sourceType={sourceType}
                sourceId={sourceId}
                viewConfig={viewConfig}
                onSave={(props) => { onUpdate(block.content, { ...block.props, ...props }); setShowConfig(false); }}
                onClose={() => setShowConfig(false)}
              />
            )}
          </>
        )}
      </div>
    );
  }

  return (
    <div className={`border border-border rounded-xl overflow-hidden bg-surface transition-all ${expanded ? "fixed inset-4 z-40 shadow-2xl" : ""}`}>
      {/* Header */}
      <div className="flex items-center gap-2 px-4 py-2.5 bg-surface-2/80 border-b border-border">
        <SourceIcon size={14} className="text-accent flex-shrink-0" />
        <span className="text-xs font-medium text-text truncate">{sourceLabel}</span>
        <span className="text-[10px] text-text-muted capitalize">· {viewConfig.layout}</span>
        {records.length > 0 && (
          <span className="text-[10px] text-text-muted bg-bg px-1.5 py-0.5 rounded-full">{records.length}</span>
        )}

        <div className="flex-1" />

        {warnings.length > 0 && (
          <span className="flex items-center gap-1 text-[10px] text-warning" title={warnings.join(", ")}>
            <AlertCircle size={11} />
            {warnings.length}
          </span>
        )}

        {/* Controls */}
        <button type="button" onClick={handleRefresh} className="p-1 rounded hover:bg-surface transition-colors text-text-muted hover:text-text" title="Refresh data">
          <RefreshCw size={13} />
        </button>
        <button type="button" onClick={() => setExpanded(!expanded)} className="p-1 rounded hover:bg-surface transition-colors text-text-muted hover:text-text" title={expanded ? "Collapse" : "Expand"}>
          {expanded ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
        </button>
        {!readOnly && (
          <button type="button" onClick={() => setShowConfig(!showConfig)} className="p-1 rounded hover:bg-surface transition-colors text-text-muted hover:text-text" title="Configure">
            <Settings size={13} />
          </button>
        )}
      </div>

      {showConfig && (
        <EmbedConfigPanel
          sourceType={sourceType}
          sourceId={sourceId}
          viewConfig={viewConfig}
          onSave={(props) => { onUpdate(block.content, { ...block.props, ...props }); setShowConfig(false); }}
          onClose={() => setShowConfig(false)}
        />
      )}

      {/* Content */}
      <div className={expanded ? "flex-1 overflow-hidden" : ""}>
        {isLoading ? (
          <div className="flex flex-col items-center justify-center py-16 gap-2" data-embed-loading="">
            <Loader2 size={20} className="animate-spin text-accent" />
            <span className="text-xs text-text-muted">Loading data...</span>
          </div>
        ) : unavailable ? (
          <div className="flex flex-col items-center justify-center py-12 px-6 gap-2 text-center">
            <SourceIcon size={24} className="text-text-muted/30" aria-hidden />
            <span className="text-sm text-text-muted">This content is not available. It was deleted, or you do not have access to it.</span>
          </div>
        ) : isError && !unsaved ? (
          <div className="flex flex-col items-center justify-center py-12 gap-2">
            <AlertCircle size={20} className="text-danger" />
            <span className="text-sm text-danger">Failed to load embed data</span>
            <button type="button" onClick={handleRefresh} className="text-xs text-accent hover:underline mt-1">Try again</button>
          </div>
        ) : records.length === 0 && fields.length === 0 && !routine ? (
          <div className="flex flex-col items-center justify-center py-12 gap-1">
            <SourceIcon size={24} className="text-text-muted/30" />
            <span className="text-sm text-text-muted">No data found</span>
            {warnings.length > 0 && <span className="text-xs text-warning">{warnings[0]}</span>}
          </div>
        ) : (
          <EmbedEditMode sourceType={sourceType} setting={viewConfig.editMode}>
            {(editMode) =>
              sourceType === "routine" ? (
                <EmbedRoutineView records={records as any} routine={routine as any} aggregations={aggregations} editMode={editMode} layout={viewConfig.layout ?? "checklist"} />
              ) : sourceType === "project" ? (
                <EmbedProjectView records={records} editMode={editMode} sourceId={sourceId} />
              ) : sourceType === "report" ? (
                <EmbedReportView records={records} report={report} />
              ) : sourceType === "space" ? (
                <EmbedSpaceView records={records} editMode={editMode} />
              ) : viewConfig.layout === "kanban" ? (
                <EmbedKanbanView records={records} groupByFieldId={viewConfig.groupByFieldId ?? ""} fields={fields} editMode={editMode} sourceId={sourceId} />
              ) : (
                <EmbedTableView fields={fields} records={records} aggregations={aggregations} editMode={editMode} sourceId={sourceId} />
              )
            }
          </EmbedEditMode>
        )}
      </div>
    </div>
  );
}
