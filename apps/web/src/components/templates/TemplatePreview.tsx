"use client";

import { useMemo, useState } from "react";
import { X, LayoutGrid, List as ListIcon, Table as TableIcon } from "lucide-react";

type TemplateTaskNode = {
  key: string;
  title: string;
  status?: string;
  priority?: string;
  sortOrder?: number;
};

type TemplateSection = {
  key: string;
  name: string;
  sortOrder?: number;
  tasks?: TemplateTaskNode[];
};

type TemplateStructure = {
  sections?: TemplateSection[];
};

type Template = {
  id: string;
  name: string;
  description?: string | null;
  structure: unknown;
};

type Props = {
  template: Template;
  onClose: () => void;
};

const STATUS_COLORS: Record<string, string> = {
  todo: "var(--color-text-muted)",
  in_progress: "var(--color-info)",
  done: "var(--color-success)",
  blocked: "var(--color-danger)",
};

const PRIORITY_COLORS: Record<string, string> = {
  URGENT: "var(--color-priority-urgent)",
  HIGH: "var(--color-priority-high)",
  MEDIUM: "var(--color-priority-medium)",
  LOW: "var(--color-priority-low)",
  NONE: "var(--color-priority-none)",
};

export function TemplatePreview({ template, onClose }: Props) {
  const [view, setView] = useState<"board" | "list" | "table">("board");

  const sections = useMemo<TemplateSection[]>(() => {
    const s = (template.structure as TemplateStructure | null)?.sections ?? [];
    return [...s].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  }, [template.structure]);

  const allTasks = useMemo(
    () =>
      sections.flatMap((s) =>
        (s.tasks ?? [])
          .slice()
          .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
          .map((t) => ({ ...t, sectionName: s.name })),
      ),
    [sections],
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
      <div className="bg-surface border border-border rounded-2xl w-full max-w-6xl h-[85vh] flex flex-col shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-border">
          <div className="min-w-0">
            <h2 className="text-lg font-semibold text-text truncate">{template.name}</h2>
            {template.description && (
              <p className="text-xs text-text-muted mt-0.5 line-clamp-1">
                {template.description}
              </p>
            )}
          </div>
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1 bg-surface-2 rounded-lg p-0.5">
              <TabButton active={view === "board"} onClick={() => setView("board")} icon={LayoutGrid} label="Board" />
              <TabButton active={view === "list"} onClick={() => setView("list")} icon={ListIcon} label="List" />
              <TabButton active={view === "table"} onClick={() => setView("table")} icon={TableIcon} label="Table" />
            </div>
            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-lg hover:bg-surface-2 text-text-muted hover:text-text transition-colors"
              aria-label="Close"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-auto p-6">
          {sections.length === 0 ? (
            <div className="flex items-center justify-center h-full text-sm text-text-muted">
              This template has no sections or tasks to preview.
            </div>
          ) : view === "board" ? (
            <BoardPreview sections={sections} />
          ) : view === "list" ? (
            <ListPreview sections={sections} />
          ) : (
            <TablePreview tasks={allTasks} />
          )}
        </div>
      </div>
    </div>
  );
}

function TabButton({
  active,
  onClick,
  icon: Icon,
  label,
}: {
  active: boolean;
  onClick: () => void;
  icon: typeof LayoutGrid;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex items-center gap-1.5 px-3 py-1.5 rounded-md text-xs font-medium transition-colors ${
        active ? "bg-surface text-text shadow-sm" : "text-text-muted hover:text-text"
      }`}
    >
      <Icon size={14} />
      {label}
    </button>
  );
}

function BoardPreview({ sections }: { sections: TemplateSection[] }) {
  return (
    <div className="flex gap-4 h-full overflow-x-auto pb-2">
      {sections.map((s) => {
        const tasks = (s.tasks ?? []).slice().sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
        return (
          <div key={s.key} className="shrink-0 w-72 bg-surface-2 rounded-lg p-3">
            <div className="flex items-center justify-between mb-3">
              <h3 className="text-sm font-medium text-text truncate">{s.name}</h3>
              <span className="text-xs text-text-muted">{tasks.length}</span>
            </div>
            <div className="space-y-2">
              {tasks.map((t) => (
                <div
                  key={t.key}
                  className="bg-surface border border-border rounded-md p-2.5 text-sm text-text"
                >
                  <div className="flex items-start gap-2">
                    <div
                      className="w-1 h-4 rounded-sm shrink-0 mt-0.5"
                      style={{ backgroundColor: PRIORITY_COLORS[t.priority ?? "NONE"] }}
                    />
                    <span className="flex-1 truncate">{t.title}</span>
                  </div>
                </div>
              ))}
              {tasks.length === 0 && (
                <div className="text-xs text-text-muted italic py-2">No tasks</div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function ListPreview({ sections }: { sections: TemplateSection[] }) {
  return (
    <div className="space-y-6">
      {sections.map((s) => {
        const tasks = (s.tasks ?? []).slice().sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
        return (
          <div key={s.key}>
            <div className="flex items-center gap-2 mb-2">
              <h3 className="text-sm font-semibold text-text">{s.name}</h3>
              <span className="text-xs text-text-muted">({tasks.length})</span>
            </div>
            <div className="border border-border rounded-lg overflow-hidden">
              {tasks.map((t, i) => (
                <div
                  key={t.key}
                  className={`flex items-center gap-3 px-3 py-2 text-sm ${
                    i > 0 ? "border-t border-border" : ""
                  }`}
                >
                  <div
                    className="w-2 h-2 rounded-full shrink-0"
                    style={{ backgroundColor: STATUS_COLORS[t.status ?? "todo"] }}
                  />
                  <span className="flex-1 text-text truncate">{t.title}</span>
                  <span
                    className="text-xs px-2 py-0.5 rounded-full uppercase tracking-wider"
                    style={{
                      color: PRIORITY_COLORS[t.priority ?? "NONE"],
                      backgroundColor: "var(--color-surface-2)",
                    }}
                  >
                    {t.priority ?? "NONE"}
                  </span>
                </div>
              ))}
              {tasks.length === 0 && (
                <div className="px-3 py-3 text-xs text-text-muted italic">No tasks</div>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function TablePreview({
  tasks,
}: {
  tasks: (TemplateTaskNode & { sectionName: string })[];
}) {
  return (
    <div className="border border-border rounded-lg overflow-hidden">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-border bg-surface-2">
            <th className="px-3 py-2 text-left text-xs font-medium text-text-muted uppercase tracking-wider">
              Title
            </th>
            <th className="px-3 py-2 text-left text-xs font-medium text-text-muted uppercase tracking-wider">
              Section
            </th>
            <th className="px-3 py-2 text-left text-xs font-medium text-text-muted uppercase tracking-wider">
              Status
            </th>
            <th className="px-3 py-2 text-left text-xs font-medium text-text-muted uppercase tracking-wider">
              Priority
            </th>
          </tr>
        </thead>
        <tbody>
          {tasks.map((t) => (
            <tr key={t.key} className="border-t border-border">
              <td className="px-3 py-2 text-text">{t.title}</td>
              <td className="px-3 py-2 text-text-muted">{t.sectionName}</td>
              <td className="px-3 py-2">
                <span
                  className="inline-flex items-center gap-1.5 text-xs"
                  style={{ color: STATUS_COLORS[t.status ?? "todo"] }}
                >
                  <span
                    className="w-1.5 h-1.5 rounded-full"
                    style={{ backgroundColor: STATUS_COLORS[t.status ?? "todo"] }}
                  />
                  {t.status ?? "todo"}
                </span>
              </td>
              <td className="px-3 py-2">
                <span
                  className="text-xs font-medium"
                  style={{ color: PRIORITY_COLORS[t.priority ?? "NONE"] }}
                >
                  {t.priority ?? "NONE"}
                </span>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
