"use client";

import { useState, useCallback, useMemo } from "react";
import { useParams } from "next/navigation";
import {
  X, Search, Database, FolderKanban, BarChart3, MessageSquare, RefreshCw,
  Table2, LayoutGrid, Columns3, CalendarDays, GanttChart, PieChart,
  ArrowLeft, Plus, Trash2,
} from "lucide-react";
import { useWorkspaceBySlug } from "../../../hooks/useWorkspace";
import { useBaseTables, useBaseTable } from "../../../hooks/useBaseTables";
import { useProjects } from "../../../hooks/useProjects";
import { useReports } from "../../../hooks/useReports";
import { useSpaces } from "../../../hooks/useSpaces";
import { useRoutines } from "../../../hooks/useRoutines";

type ViewConfig = {
  layout: string;
  editMode?: string;
  groupByFieldId?: string;
  dateFieldId?: string;
  imageFieldId?: string;
  filters?: Array<{ key: string; value: string }>;
};

type SavedProps = { sourceType: string; sourceId: string; viewConfig: ViewConfig };
type Props = { sourceType: string; sourceId: string; viewConfig: ViewConfig; onSave: (props: SavedProps) => void; onClose: () => void };

const SOURCES = [
  { value: "base_table", label: "Data Table", desc: "Embed rows from a data table", icon: Database },
  { value: "project", label: "Project", desc: "Embed tasks from a project", icon: FolderKanban },
  { value: "report", label: "Report", desc: "Embed a report chart", icon: BarChart3 },
  { value: "space", label: "Space", desc: "Embed posts from a space", icon: MessageSquare },
  { value: "routine", label: "Routine", desc: "Embed routine runs and checklists", icon: RefreshCw },
] as const;

const LAYOUT_ICONS: Record<string, typeof Table2> = {
  table: Table2, kanban: Columns3, gallery: LayoutGrid, calendar: CalendarDays, timeline: GanttChart, chart: PieChart,
};

const LAYOUTS: Record<string, string[]> = {
  base_table: ["table", "kanban", "gallery", "calendar"],
  project: ["table", "kanban", "timeline"],
  report: ["chart"],
  space: ["table", "gallery"],
  routine: ["checklist", "table", "progress"],
};

type SourceItem = { id: string; name: string };

export function EmbedConfigPanel({ sourceType: initType, sourceId: initId, viewConfig: initConfig, onSave, onClose }: Props) {
  const params = useParams<{ workspaceSlug: string }>();
  const { data: workspace } = useWorkspaceBySlug(params.workspaceSlug);
  const wId = workspace?.id;

  const [step, setStep] = useState<"source" | "config">(initId ? "config" : "source");
  const [sourceType, setSourceType] = useState(initType || "");
  const [sourceId, setSourceId] = useState(initId);
  const [sourceName, setSourceName] = useState("");
  const [search, setSearch] = useState("");
  const [layout, setLayout] = useState(initConfig.layout || "table");
  const [editMode, setEditMode] = useState(initConfig.editMode || "readonly");
  const [groupByFieldId, setGroupByFieldId] = useState(initConfig.groupByFieldId || "");
  const [dateFieldId, setDateFieldId] = useState(initConfig.dateFieldId || "");
  const [imageFieldId, setImageFieldId] = useState(initConfig.imageFieldId || "");
  const [filters, setFilters] = useState<Array<{ key: string; value: string }>>(initConfig.filters ?? []);

  const { data: tables } = useBaseTables(sourceType === "base_table" ? wId : undefined);
  const { data: tableDetail } = useBaseTable(sourceType === "base_table" && sourceId ? sourceId : undefined);
  const { data: projects } = useProjects(sourceType === "project" ? wId : undefined);
  const { data: reports } = useReports(sourceType === "report" ? wId : undefined);
  const { data: spaces } = useSpaces(sourceType === "space" ? wId : undefined);
  const { data: routines } = useRoutines(sourceType === "routine" ? wId : undefined);

  const items: SourceItem[] = useMemo(() => {
    const raw = sourceType === "base_table" ? tables : sourceType === "project" ? projects : sourceType === "report" ? reports : sourceType === "space" ? spaces : sourceType === "routine" ? routines : [];
    return ((raw ?? []) as Record<string, unknown>[]).map(r => ({ id: r.id as string, name: (r.name ?? r.title ?? "Untitled") as string }));
  }, [sourceType, tables, projects, reports, spaces, routines]);

  const filtered = useMemo(() => {
    if (!search) return items;
    const q = search.toLowerCase();
    return items.filter(i => i.name.toLowerCase().includes(q));
  }, [items, search]);

  const selectSource = useCallback((type: string) => {
    setSourceType(type);
    setSourceId("");
    setSourceName("");
    setSearch("");
    setLayout(LAYOUTS[type]?.[0] ?? "table");
  }, []);

  const selectItem = useCallback((item: SourceItem) => {
    setSourceId(item.id);
    setSourceName(item.name);
    setStep("config");
  }, []);

  const handleSave = useCallback(() => {
    onSave({
      sourceType,
      sourceId,
      viewConfig: {
        layout,
        editMode,
        ...(groupByFieldId && { groupByFieldId }),
        ...(dateFieldId && { dateFieldId }),
        ...(imageFieldId && { imageFieldId }),
        filters: filters.filter(f => f.key && f.value),
      },
    });
  }, [sourceType, sourceId, layout, editMode, groupByFieldId, dateFieldId, imageFieldId, filters, onSave]);

  const selectedSource = SOURCES.find(s => s.value === sourceType);
  const selectedName = items.find(i => i.id === sourceId)?.name ?? sourceName;
  const layouts = LAYOUTS[sourceType] ?? [];

  type FieldInfo = { id: string; name: string; type: string };
  const sourceFields: FieldInfo[] = useMemo(() => {
    if (sourceType !== "base_table" || !tableDetail) return [];
    const td = tableDetail as Record<string, unknown>;
    const flds = (td.fields ?? []) as FieldInfo[];
    return flds;
  }, [sourceType, tableDetail]);

  const selectFields = useMemo(() => sourceFields.filter(f => f.type === "select" || f.type === "single_select" || f.type === "status"), [sourceFields]);
  const dateFields = useMemo(() => sourceFields.filter(f => f.type === "date" || f.type === "datetime" || f.type === "created_at"), [sourceFields]);
  const imageFields = useMemo(() => sourceFields.filter(f => f.type === "attachment" || f.type === "image" || f.type === "url"), [sourceFields]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" onClick={onClose}>
      <div className="w-full max-w-md bg-surface border border-border rounded-2xl shadow-2xl overflow-hidden" onClick={e => e.stopPropagation()}>

        {/* Header */}
        <div className="flex items-center gap-3 px-5 py-4 border-b border-border">
          {step === "config" && (
            <button type="button" onClick={() => setStep("source")} className="p-1 rounded hover:bg-surface-2 text-text-muted">
              <ArrowLeft size={16} />
            </button>
          )}
          <h3 className="text-sm font-semibold text-text flex-1">
            {step === "source" ? "Embed Live Data" : `Configure ${selectedSource?.label ?? ""}`}
          </h3>
          <button type="button" onClick={onClose} className="p-1 rounded hover:bg-surface-2 text-text-muted"><X size={16} /></button>
        </div>

        {/* Step 1: Pick source */}
        {step === "source" && (
          <div className="p-4">
            {!sourceType ? (
              <div className="space-y-2">
                <p className="text-xs text-text-muted mb-3">What do you want to embed?</p>
                {SOURCES.map(s => (
                  <button
                    key={s.value}
                    type="button"
                    onClick={() => selectSource(s.value)}
                    className="flex items-center gap-3 w-full px-4 py-3 rounded-xl border border-border hover:border-accent/40 hover:bg-accent/5 transition-all text-left group"
                  >
                    <div className="w-9 h-9 rounded-lg bg-accent/10 flex items-center justify-center group-hover:bg-accent/20 transition-colors">
                      <s.icon size={18} className="text-accent" />
                    </div>
                    <div>
                      <span className="text-sm font-medium text-text block">{s.label}</span>
                      <span className="text-[11px] text-text-muted">{s.desc}</span>
                    </div>
                  </button>
                ))}
              </div>
            ) : (
              <div>
                <button type="button" onClick={() => setSourceType("")} className="flex items-center gap-1 text-xs text-text-muted hover:text-text mb-3">
                  <ArrowLeft size={12} /> Back to types
                </button>
                <div className="relative mb-3">
                  <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-text-muted" />
                  <input
                    type="text"
                    value={search}
                    onChange={e => setSearch(e.target.value)}
                    placeholder={`Search ${selectedSource?.label?.toLowerCase()}s...`}
                    className="w-full text-sm bg-bg border border-border rounded-lg pl-9 pr-3 py-2.5 text-text placeholder:text-text-muted focus:outline-none focus:border-accent"
                    autoFocus
                  />
                </div>
                <div className="max-h-52 overflow-y-auto space-y-1">
                  {filtered.length === 0 ? (
                    <p className="text-xs text-text-muted text-center py-6">
                      {items.length === 0 ? `No ${selectedSource?.label?.toLowerCase()}s in this workspace` : "No results"}
                    </p>
                  ) : filtered.map(item => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => selectItem(item)}
                      className="flex items-center gap-3 w-full px-3 py-2.5 rounded-lg text-left text-sm text-text hover:bg-surface-2 transition-colors"
                    >
                      {selectedSource && <selectedSource.icon size={14} className="text-text-muted flex-shrink-0" />}
                      <span className="truncate">{item.name}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Step 2: Configure */}
        {step === "config" && (
          <div className="p-4 space-y-5">
            {/* Selected source */}
            <div className="flex items-center gap-3 px-3 py-2.5 bg-accent/5 border border-accent/20 rounded-lg">
              {selectedSource && <selectedSource.icon size={16} className="text-accent" />}
              <div className="flex-1 min-w-0">
                <span className="text-sm font-medium text-text block truncate">{selectedName}</span>
                <span className="text-[11px] text-text-muted">{selectedSource?.label}</span>
              </div>
              <button type="button" onClick={() => { setStep("source"); setSourceId(""); }} className="text-[11px] text-accent hover:underline">Change</button>
            </div>

            {/* Layout */}
            {layouts.length > 1 && (
              <div>
                <label className="text-xs font-medium text-text-muted mb-2 block">Layout</label>
                <div className="flex rounded-lg border border-border overflow-hidden">
                  {layouts.map(l => (
                    <button
                      key={l}
                      type="button"
                      onClick={() => setLayout(l)}
                      className={`flex-1 py-2 text-xs text-center capitalize transition-colors ${layout === l ? "bg-accent text-white" : "text-text-muted hover:bg-surface-2"}`}
                    >
                      {l}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {/* Layout-specific options */}
            {layout === "kanban" && sourceType === "base_table" && (
              <div>
                <label className="text-xs font-medium text-text-muted mb-2 block">Group by</label>
                <select
                  value={groupByFieldId}
                  onChange={e => setGroupByFieldId(e.target.value)}
                  className="w-full text-sm bg-bg border border-border rounded-lg px-3 py-2 text-text focus:outline-none focus:border-accent"
                >
                  <option value="">Select a field...</option>
                  {selectFields.length > 0 ? selectFields.map(f => (
                    <option key={f.id} value={f.id}>{f.name}</option>
                  )) : sourceFields.map(f => (
                    <option key={f.id} value={f.id}>{f.name} ({f.type})</option>
                  ))}
                </select>
                {selectFields.length === 0 && sourceFields.length > 0 && (
                  <p className="text-[10px] text-text-muted mt-1">No select/status fields found — showing all fields</p>
                )}
              </div>
            )}

            {layout === "kanban" && sourceType === "project" && (
              <div>
                <label className="text-xs font-medium text-text-muted mb-2 block">Group by</label>
                <select
                  value={groupByFieldId}
                  onChange={e => setGroupByFieldId(e.target.value)}
                  className="w-full text-sm bg-bg border border-border rounded-lg px-3 py-2 text-text focus:outline-none focus:border-accent"
                >
                  <option value="status">Status</option>
                  <option value="priority">Priority</option>
                  <option value="assigneeId">Assignee</option>
                  <option value="sectionId">Section</option>
                </select>
              </div>
            )}

            {layout === "calendar" && (
              <div>
                <label className="text-xs font-medium text-text-muted mb-2 block">Date field</label>
                <select
                  value={dateFieldId}
                  onChange={e => setDateFieldId(e.target.value)}
                  className="w-full text-sm bg-bg border border-border rounded-lg px-3 py-2 text-text focus:outline-none focus:border-accent"
                >
                  <option value="">Select a date field...</option>
                  {dateFields.length > 0 ? dateFields.map(f => (
                    <option key={f.id} value={f.id}>{f.name}</option>
                  )) : sourceFields.map(f => (
                    <option key={f.id} value={f.id}>{f.name} ({f.type})</option>
                  ))}
                </select>
                {dateFields.length === 0 && sourceFields.length > 0 && (
                  <p className="text-[10px] text-text-muted mt-1">No date fields found — showing all fields</p>
                )}
              </div>
            )}

            {layout === "gallery" && (
              <div>
                <label className="text-xs font-medium text-text-muted mb-2 block">Image / cover field</label>
                <select
                  value={imageFieldId}
                  onChange={e => setImageFieldId(e.target.value)}
                  className="w-full text-sm bg-bg border border-border rounded-lg px-3 py-2 text-text focus:outline-none focus:border-accent"
                >
                  <option value="">None (text only)</option>
                  {imageFields.length > 0 ? imageFields.map(f => (
                    <option key={f.id} value={f.id}>{f.name}</option>
                  )) : sourceFields.map(f => (
                    <option key={f.id} value={f.id}>{f.name} ({f.type})</option>
                  ))}
                </select>
              </div>
            )}

            {layout === "timeline" && sourceType === "project" && (
              <p className="text-[11px] text-text-muted bg-surface-2 rounded-lg px-3 py-2">
                Timeline uses task start date and due date. Tasks without dates will not appear.
              </p>
            )}

            {/* Edit mode */}
            <div>
              <label className="text-xs font-medium text-text-muted mb-2 block">Permissions</label>
              <div className="flex rounded-lg border border-border overflow-hidden">
                {[
                  { v: "readonly", l: "View only" },
                  { v: "editable", l: "Can edit" },
                  { v: "full", l: "Full access" },
                ].map(m => (
                  <button
                    key={m.v}
                    type="button"
                    onClick={() => setEditMode(m.v)}
                    className={`flex-1 py-2 text-xs text-center transition-colors ${editMode === m.v ? "bg-accent text-white" : "text-text-muted hover:bg-surface-2"}`}
                  >
                    {m.l}
                  </button>
                ))}
              </div>
            </div>

            {/* Filters */}
            <div>
              <div className="flex items-center justify-between mb-2">
                <label className="text-xs font-medium text-text-muted">Filters</label>
                <button type="button" onClick={() => setFilters(p => [...p, { key: "", value: "" }])} className="flex items-center gap-1 text-[11px] text-accent hover:text-accent-hover">
                  <Plus size={10} /> Add
                </button>
              </div>
              {filters.length === 0 ? (
                <p className="text-[11px] text-text-muted">No filters — showing all records</p>
              ) : (
                <div className="space-y-1.5">
                  {filters.map((f, i) => (
                    <div key={i} className="flex items-center gap-1.5">
                      <input
                        type="text"
                        value={f.key}
                        onChange={e => setFilters(p => p.map((x, j) => j === i ? { ...x, key: e.target.value } : x))}
                        placeholder="Field"
                        className="flex-1 text-xs bg-bg border border-border rounded px-2 py-1.5 text-text focus:outline-none focus:border-accent"
                      />
                      <span className="text-[10px] text-text-muted">=</span>
                      <input
                        type="text"
                        value={f.value}
                        onChange={e => setFilters(p => p.map((x, j) => j === i ? { ...x, value: e.target.value } : x))}
                        placeholder="Value or {{token}}"
                        className="flex-1 text-xs bg-bg border border-border rounded px-2 py-1.5 text-text focus:outline-none focus:border-accent"
                      />
                      <button type="button" onClick={() => setFilters(p => p.filter((_, j) => j !== i))} className="p-1 text-text-muted hover:text-danger">
                        <Trash2 size={11} />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Footer */}
        {step === "config" && (
          <div className="flex justify-end gap-2 px-5 py-3 border-t border-border bg-surface-2/50">
            <button type="button" onClick={onClose} className="px-4 py-2 text-sm text-text-muted hover:text-text rounded-lg transition-colors">Cancel</button>
            <button type="button" onClick={handleSave} disabled={!sourceId} className="px-5 py-2 text-sm bg-accent text-white rounded-lg hover:bg-accent-hover disabled:opacity-40 transition-colors">
              Save
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
