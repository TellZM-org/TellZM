"use client";

import { X, FolderOpen, FileText } from "lucide-react";

type TemplateStructure = {
  sections?: { key: string; name: string; tasks: { key: string; title: string }[] }[];
};

type Props = {
  component: {
    label: string;
    child: { name: string; structure: unknown };
  };
  onClose: () => void;
};

export function ComponentPreviewPanel({ component, onClose }: Props) {
  const structure = component.child.structure as TemplateStructure | null;
  const sections = structure?.sections ?? [];

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <div className="relative w-[420px] bg-surface border-l border-border h-full overflow-y-auto animate-in slide-in-from-right duration-200">
        <div className="sticky top-0 bg-surface border-b border-border p-4 flex items-center justify-between">
          <h3 className="text-sm font-medium text-text">{component.label}</h3>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-surface-2 text-text-muted hover:text-text transition-colors"
          >
            <X size={16} />
          </button>
        </div>

        <div className="p-4 space-y-3">
          <p className="text-xs text-text-muted">
            Template: {component.child.name}
          </p>

          {sections.length === 0 ? (
            <p className="text-sm text-text-muted">No sections defined</p>
          ) : (
            <div className="space-y-2">
              {sections.map((section) => (
                <div key={section.key}>
                  <div className="flex items-center gap-2 text-sm text-text font-medium">
                    <FolderOpen size={14} className="text-accent" />
                    {section.name}
                    <span className="text-xs text-text-muted">({section.tasks.length} tasks)</span>
                  </div>
                  <div className="ml-5 mt-1 space-y-0.5">
                    {section.tasks.map((task) => (
                      <div key={task.key} className="flex items-center gap-2 text-xs text-text-muted">
                        <FileText size={12} />
                        {task.title}
                      </div>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
