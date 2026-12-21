"use client";

import { useState } from "react";
import { Check, Plus, ArrowRight } from "lucide-react";

type StatusPreset = {
  id: string;
  label: string;
  color: string;
};

const STATUS_PRESETS: StatusPreset[] = [
  { id: "todo", label: "To Do", color: "#888884" },
  { id: "in_progress", label: "In Progress", color: "#60A5FA" },
  { id: "done", label: "Done", color: "#34D399" },
];

const FULL_STATUS_PRESETS: StatusPreset[] = [
  { id: "todo", label: "To Do", color: "#888884" },
  { id: "in_progress", label: "In Progress", color: "#60A5FA" },
  { id: "in_review", label: "In Review", color: "#FBBF24" },
  { id: "blocked", label: "Blocked", color: "#F87171" },
  { id: "done", label: "Done", color: "#34D399" },
];

type BoardTemplate = {
  id: string;
  name: string;
  description: string;
  columns: { name: string; color: string }[];
  statuses: StatusPreset[];
};

const BOARD_TEMPLATES: BoardTemplate[] = [
  {
    id: "basic",
    name: "Basic",
    description: "To Do, In Progress, Done",
    columns: [
      { name: "To Do", color: "#888884" },
      { name: "In Progress", color: "#60A5FA" },
      { name: "Done", color: "#34D399" },
    ],
    statuses: STATUS_PRESETS,
  },
  {
    id: "project_management",
    name: "Project Management",
    description: "Backlog, Todo, In Progress, Review, Done",
    columns: [
      { name: "Backlog", color: "#6B7280" },
      { name: "To Do", color: "#888884" },
      { name: "In Progress", color: "#60A5FA" },
      { name: "In Review", color: "#FBBF24" },
      { name: "Done", color: "#34D399" },
    ],
    statuses: FULL_STATUS_PRESETS,
  },
  {
    id: "bug_tracking",
    name: "Bug Tracking",
    description: "Reported, Triaged, In Progress, Resolved, Closed",
    columns: [
      { name: "Reported", color: "#F87171" },
      { name: "Triaged", color: "#FB923C" },
      { name: "In Progress", color: "#60A5FA" },
      { name: "Resolved", color: "#34D399" },
      { name: "Closed", color: "#6B7280" },
    ],
    statuses: [
      { id: "todo", label: "Reported", color: "#F87171" },
      { id: "in_progress", label: "In Progress", color: "#60A5FA" },
      { id: "in_review", label: "Triaged", color: "#FB923C" },
      { id: "done", label: "Resolved", color: "#34D399" },
    ],
  },
  {
    id: "blank",
    name: "Blank Board",
    description: "Start from scratch with no columns",
    columns: [],
    statuses: STATUS_PRESETS,
  },
];

type BoardSetupProps = {
  onApplyTemplate: (template: BoardTemplate) => void;
};

export function BoardSetup({ onApplyTemplate }: BoardSetupProps) {
  const [selected, setSelected] = useState<string | null>(null);

  return (
    <div className="flex items-center justify-center h-full p-8">
      <div className="max-w-2xl w-full">
        <div className="text-center mb-8">
          <h2 className="text-xl font-semibold text-text mb-2">Set up your board</h2>
          <p className="text-sm text-text-muted">Choose a template to get started, or start from scratch.</p>
        </div>

        <div className="grid grid-cols-2 gap-4">
          {BOARD_TEMPLATES.map((template) => {
            const isSelected = selected === template.id;
            return (
              <button
                key={template.id}
                onClick={() => setSelected(template.id)}
                className={`flex flex-col p-4 rounded-xl border text-left transition-all ${
                  isSelected
                    ? "border-accent bg-accent/10 ring-1 ring-accent"
                    : "border-border bg-surface hover:border-accent/50 hover:bg-surface-2"
                }`}
              >
                <div className="flex items-center gap-2 mb-1">
                  {isSelected && <Check size={16} className="text-accent shrink-0" />}
                  <h3 className={`text-sm font-semibold ${isSelected ? "text-accent" : "text-text"}`}>
                    {template.name}
                  </h3>
                </div>
                <p className="text-xs text-text-muted mb-3">{template.description}</p>

                <div className="flex gap-1.5">
                  {template.columns.length > 0 ? (
                    template.columns.map((col) => (
                      <div
                        key={col.name}
                        className="px-2 py-1 text-[10px] rounded-md text-white font-medium truncate"
                        style={{ backgroundColor: col.color }}
                      >
                        {col.name}
                      </div>
                    ))
                  ) : (
                    <span className="text-[10px] text-text-muted">No columns — add your own</span>
                  )}
                </div>
              </button>
            );
          })}
        </div>

        <div className="flex justify-center mt-6">
          <button
            disabled={!selected}
            onClick={() => {
              const template = BOARD_TEMPLATES.find((t) => t.id === selected);
              if (template) onApplyTemplate(template);
            }}
            className={`flex items-center gap-2 px-6 py-2.5 rounded-lg text-sm font-medium transition-colors ${
              selected
                ? "bg-accent text-white hover:bg-accent-hover"
                : "bg-surface-2 text-text-muted cursor-not-allowed"
            }`}
          >
            Get started
            {selected && <ArrowRight size={16} />}
          </button>
        </div>
      </div>
    </div>
  );
}

export type { BoardTemplate, StatusPreset };
export { BOARD_TEMPLATES, STATUS_PRESETS, FULL_STATUS_PRESETS };
