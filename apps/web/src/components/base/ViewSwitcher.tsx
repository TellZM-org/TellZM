"use client";

import { useState } from "react";
import Link from "next/link";
import {
  Table as TableIcon,
  Columns3,
  List as ListIcon,
  Calendar as CalendarIcon,
  GanttChart,
  Plus,
  MoreHorizontal,
  Lock,
  Globe,
  Trash2,
  Copy,
  FormInput,
  Grid3x3,
} from "lucide-react";
import type { BaseView, BaseViewType, SourceRef, BaseViewConfig } from "@axon/shared-types";
import { useCompanySlug } from "../../hooks/useCompanySlug";

const VIEW_ICONS: Record<BaseViewType, typeof TableIcon> = {
  table: TableIcon,
  kanban: Columns3,
  list: ListIcon,
  calendar: CalendarIcon,
  timeline: GanttChart,
  form: FormInput,
  pivot: Grid3x3,
};

type Props = {
  workspaceSlug: string;
  tableId: string;
  views: BaseView[];
  activeViewId: string | null;
  source: SourceRef;
  availableGroupByFields: Array<{ id: string; label: string }>;
  availableDateFields: Array<{ id: string; label: string }>;
  onCreate: (data: { name: string; type: BaseViewType; config: BaseViewConfig }) => void;
  onDelete: (viewId: string) => void;
  onDuplicate: (viewId: string) => void;
  onTogglePrivacy: (view: BaseView) => void;
  /** A view is deleted by its maker, an owner or an admin, and shared by its maker alone. */
  mayDelete: (view: BaseView) => boolean;
  maySetPrivacy: (view: BaseView) => boolean;
};

export function ViewSwitcher({
  workspaceSlug,
  tableId,
  views,
  activeViewId,
  source,
  availableGroupByFields,
  availableDateFields,
  onCreate,
  onDelete,
  onDuplicate,
  onTogglePrivacy,
  mayDelete,
  maySetPrivacy,
}: Props) {
  const companySlug = useCompanySlug();
  const [adding, setAdding] = useState(false);
  const [newType, setNewType] = useState<BaseViewType>("table");
  const [newName, setNewName] = useState("");
  const [newGroupBy, setNewGroupBy] = useState("");
  const [newDateField, setNewDateField] = useState("");
  const [menuFor, setMenuFor] = useState<string | null>(null);

  const submit = () => {
    const name = newName.trim();
    if (!name) return;
    const config = buildConfig(newType, newGroupBy, newDateField);
    if (!config) return;
    onCreate({ name, type: newType, config });
    setAdding(false);
    setNewName("");
    setNewType("table");
    setNewGroupBy("");
    setNewDateField("");
  };

  const needsGroupBy = newType === "kanban" || newType === "pivot";
  const needsDateField = newType === "calendar" || newType === "timeline";

  return (
    <div className="flex items-center gap-1 border-b border-border mb-4">
      {views.map((view) => {
        const Icon = VIEW_ICONS[view.type];
        const isActive = view.id === activeViewId;
        const isMenuOpen = menuFor === view.id;
        return (
          <div key={view.id} className="relative">
            <Link
              href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/data/${tableId}/${view.id}`}
              className={`flex items-center gap-1.5 px-3 py-2 text-xs no-underline border-b-2 ${
                isActive
                  ? "border-accent text-text font-medium"
                  : "border-transparent text-text-muted hover:text-text"
              }`}
            >
              <Icon size={12} />
              {view.name}
              {view.privacy === "private" && <Lock size={10} className="text-text-muted" />}
              <button
                type="button"
                onClick={(e) => {
                  e.preventDefault();
                  e.stopPropagation();
                  setMenuFor(isMenuOpen ? null : view.id);
                }}
                className="ml-0.5 text-text-muted hover:text-text"
              >
                <MoreHorizontal size={10} />
              </button>
            </Link>
            {isMenuOpen && (
              <div className="absolute top-full left-0 z-20 mt-0.5 bg-surface border border-border rounded-md shadow-lg min-w-[180px] py-1">
                {maySetPrivacy(view) && <button
                  type="button"
                  onClick={() => {
                    setMenuFor(null);
                    onTogglePrivacy(view);
                  }}
                  className="w-full flex items-center gap-2 px-3 py-1.5 text-xs text-text hover:bg-surface-2 text-left"
                >
                  {view.privacy === "private" ? <Globe size={12} /> : <Lock size={12} />}
                  {view.privacy === "private" ? "Share with workspace" : "Make private"}
                </button>}
                <button
                  type="button"
                  onClick={() => {
                    setMenuFor(null);
                    onDuplicate(view.id);
                  }}
                  className="w-full flex items-center gap-2 px-3 py-1.5 text-xs text-text hover:bg-surface-2 text-left"
                >
                  <Copy size={12} /> Duplicate
                </button>
                {mayDelete(view) && <button
                  type="button"
                  onClick={() => {
                    setMenuFor(null);
                    if (confirm(`Delete view "${view.name}"?`)) onDelete(view.id);
                  }}
                  className="w-full flex items-center gap-2 px-3 py-1.5 text-xs text-danger hover:bg-surface-2 text-left"
                >
                  <Trash2 size={12} /> Delete
                </button>}
              </div>
            )}
          </div>
        );
      })}

      {adding ? (
        <div className="flex items-center gap-1 px-2 py-1">
          <select
            value={newType}
            onChange={(e) => setNewType(e.target.value as BaseViewType)}
            className="bg-bg border border-border px-1 py-1 text-[10px] rounded text-text"
          >
            <option value="table">table</option>
            <option value="kanban">kanban</option>
            <option value="list">list</option>
            <option value="calendar">calendar</option>
            <option value="timeline">timeline</option>
            <option value="pivot">pivot</option>
          </select>
          <input
            type="text"
            value={newName}
            autoFocus
            placeholder="View name"
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") submit();
              if (e.key === "Escape") setAdding(false);
            }}
            className="w-[120px] bg-bg border border-border px-2 py-1 text-xs rounded text-text"
          />
          {needsGroupBy && (
            <select
              value={newGroupBy}
              onChange={(e) => setNewGroupBy(e.target.value)}
              className="bg-bg border border-border px-1 py-1 text-[10px] rounded text-text"
            >
              <option value="">group by…</option>
              {availableGroupByFields.map((f) => (
                <option key={f.id} value={f.id}>{f.label}</option>
              ))}
            </select>
          )}
          {needsDateField && (
            <select
              value={newDateField}
              onChange={(e) => setNewDateField(e.target.value)}
              className="bg-bg border border-border px-1 py-1 text-[10px] rounded text-text"
            >
              <option value="">date field…</option>
              {availableDateFields.map((f) => (
                <option key={f.id} value={f.id}>{f.label}</option>
              ))}
            </select>
          )}
          <button type="button" onClick={submit} className="text-accent text-xs px-1">ok</button>
          <button
            type="button"
            onClick={() => setAdding(false)}
            className="text-text-muted text-xs px-1"
          >
            cancel
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setAdding(true)}
          className="flex items-center gap-1 px-3 py-2 text-xs text-text-muted hover:text-text"
        >
          <Plus size={12} /> New view
        </button>
      )}
      <span className="ml-auto text-[10px] text-text-muted italic">
        {source.kind === "system" ? "read-only system source" : `${views.length} views`}
      </span>
    </div>
  );
}

function buildConfig(
  type: BaseViewType,
  groupByFieldId: string,
  dateFieldId: string,
): BaseViewConfig | null {
  const base: Omit<BaseViewConfig, "typeConfig"> = {
    filter: { op: "and", children: [] },
    sort: [{ fieldId: "__createdAt", direction: "desc" }],
    groupBy: null,
    visibleFieldIds: [],
  };
  switch (type) {
    case "table":
      return { ...base, typeConfig: { type: "table" } };
    case "list":
      return { ...base, typeConfig: { type: "list" } };
    case "kanban":
      if (!groupByFieldId) return null;
      return {
        ...base,
        groupBy: { fieldId: groupByFieldId },
        typeConfig: { type: "kanban", groupByFieldId },
      };
    case "calendar":
      if (!dateFieldId) return null;
      return { ...base, typeConfig: { type: "calendar", dateFieldId } };
    case "timeline":
      if (!dateFieldId) return null;
      return { ...base, typeConfig: { type: "timeline", startFieldId: dateFieldId } };
    case "form":
      // 058 US 10 — Form view; minimal config at create time, admin fills in
      // title/visible fields/auth via View Settings.
      return {
        ...base,
        typeConfig: {
          type: "form",
          visibleFieldIds: [],
          requiresAuth: true,
        },
      };
    case "pivot":
      // Pivot view; pick one row dimension at create time. Add more row /
      // column dimensions, value field, and aggregator in View Settings.
      if (!groupByFieldId) return null;
      return {
        ...base,
        typeConfig: {
          type: "pivot",
          rowFieldIds: [groupByFieldId],
          columnFieldIds: [],
          aggregator: "count",
          showRowTotals: true,
          showColumnTotals: true,
        },
      };
    default:
      return null;
  }
}
