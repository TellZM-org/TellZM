"use client";

/**
 * EditorPalette — left sidebar listing forms + process projects available to
 * compose. Forms drag-create a "form" stage; process projects drag-create a
 * "project_step" stage. The drop handler in FormProcessEditor uses the data
 * mime type to discriminate.
 */

import { useState, useMemo } from "react";
import { FileText, Search, FolderKanban, ListChecks } from "lucide-react";

type Form = { id: string; name: string };
type ProcessProject = { id: string; name: string };
type Checklist = { id: string; name: string };

export function EditorPalette({
  forms,
  processTemplates = [],
  checklists = [],
}: {
  forms: Form[];
  processTemplates?: ProcessProject[];
  checklists?: Checklist[];
}) {
  const [tab, setTab] = useState<"forms" | "projects" | "checklists">("forms");
  const [query, setQuery] = useState("");
  const items = tab === "forms" ? forms : tab === "projects" ? processTemplates : checklists;
  const filtered = useMemo(() => {
    if (!query.trim()) return items;
    const q = query.toLowerCase();
    return items.filter((it) => it.name.toLowerCase().includes(q));
  }, [query, items]);

  return (
    <div className="w-[260px] border-r border-border bg-surface flex flex-col shrink-0">
      <div className="p-3 border-b border-border">
        <div className="flex gap-1 mb-2">
          <button
            type="button"
            onClick={() => setTab("forms")}
            className={`flex-1 px-2 py-1 text-[11px] rounded ${tab === "forms" ? "bg-accent text-white" : "text-text-muted hover:bg-surface-2"}`}
          >
            Forms
          </button>
          <button
            type="button"
            onClick={() => setTab("projects")}
            className={`flex-1 px-2 py-1 text-[11px] rounded ${tab === "projects" ? "bg-accent text-white" : "text-text-muted hover:bg-surface-2"}`}
          >
            Projects
          </button>
          <button
            type="button"
            onClick={() => setTab("checklists")}
            className={`flex-1 px-2 py-1 text-[11px] rounded ${tab === "checklists" ? "bg-accent text-white" : "text-text-muted hover:bg-surface-2"}`}
          >
            Checklists
          </button>
        </div>
        <p className="text-[11px] text-text-muted mb-2">
          {tab === "forms"
            ? "Drag a form onto the canvas to create a stage. The first form you drop becomes the trigger."
            : tab === "projects"
              ? "Drag a process template to create a project_step stage — it spawns a project on activation."
              : "Drag a checklist template to create a checklist stage — it spawns a tree-of-tasks run on activation."}
        </p>
        <div className="relative">
          <Search size={12} className="absolute left-2 top-1/2 -translate-y-1/2 text-text-muted" />
          <input
            type="text"
            placeholder="Filter…"
            value={query}
            onChange={e => setQuery(e.target.value)}
            className="w-full text-xs pl-7 pr-2 py-1.5 bg-bg border border-border rounded focus:outline-none focus:border-accent text-text"
          />
        </div>
      </div>
      <div className="flex-1 overflow-y-auto p-2 space-y-1">
        {filtered.length === 0 && (
          <p className="text-[11px] text-text-muted px-2 py-3 text-center">
            {items.length === 0
              ? tab === "forms"
                ? "No published forms in this workspace."
                : "No process templates in this workspace."
              : "No matches."}
          </p>
        )}
        {filtered.map((it) => (
          <div
            key={it.id}
            draggable
            onDragStart={(evt) => {
              if (tab === "forms") {
                evt.dataTransfer.setData("application/x-form-id", it.id);
                evt.dataTransfer.setData("application/x-form-name", it.name);
              } else if (tab === "projects") {
                evt.dataTransfer.setData("application/x-process-template-id", it.id);
                evt.dataTransfer.setData("application/x-process-template-name", it.name);
              } else {
                evt.dataTransfer.setData("application/x-checklist-id", it.id);
                evt.dataTransfer.setData("application/x-checklist-name", it.name);
              }
              evt.dataTransfer.effectAllowed = "copy";
            }}
            className="border border-border rounded-md px-2 py-1.5 bg-surface-2 hover:border-accent/50 hover:bg-accent/5 cursor-grab active:cursor-grabbing"
            title={it.name}
          >
            <div className="flex items-center gap-1.5 min-w-0">
              {tab === "forms" ? (
                <FileText size={12} className="text-text-muted shrink-0" />
              ) : tab === "projects" ? (
                <FolderKanban size={12} className="text-text-muted shrink-0" />
              ) : (
                <ListChecks size={12} className="text-text-muted shrink-0" />
              )}
              <span className="text-xs text-text truncate">{it.name}</span>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
