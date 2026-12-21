"use client";

import { Folder, FolderTree, FileText } from "lucide-react";

type PreviewSection = {
  name: string;
  taskCount: number;
  sampleTasks: string[];
};

type PreviewComponent = {
  key: string;
  label: string;
  outputMode: string;
  sections: PreviewSection[];
  taskCount: number;
};

type TemplatePreview = {
  rootProject: {
    name: string;
    sections: PreviewSection[];
  };
  components: PreviewComponent[];
  totals: {
    projects: number;
    sections: number;
    tasks: number;
  };
};

type Props = {
  preview: TemplatePreview;
};

function SectionTree({ sections }: { sections: PreviewSection[] }) {
  return (
    <div className="ml-5 space-y-1">
      {sections.map((section, i) => (
        <div key={i}>
          <div className="flex items-center gap-2 text-xs text-text">
            <FileText size={12} className="text-text-muted" />
            <span>{section.name}</span>
            <span className="text-text-muted">({section.taskCount} tasks)</span>
          </div>
          {section.sampleTasks.length > 0 && (
            <div className="ml-5 space-y-0.5">
              {section.sampleTasks.map((task, j) => (
                <div key={j} className="text-xs text-text-muted">
                  {task}
                </div>
              ))}
              {section.taskCount > section.sampleTasks.length && (
                <div className="text-xs text-text-muted italic">
                  ...{section.taskCount - section.sampleTasks.length} more
                </div>
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

export function InstantiationPreview({ preview }: Props) {
  return (
    <div className="space-y-4">
      <h3 className="text-sm font-medium text-text-muted uppercase tracking-wider">
        What will be created
      </h3>

      <div className="rounded-lg border border-border bg-surface p-4 space-y-3">
        {/* Root project */}
        <div>
          <div className="flex items-center gap-2 text-sm font-medium text-text">
            <Folder size={16} className="text-accent" />
            {preview.rootProject.name}
            <span className="text-xs text-text-muted font-normal">(main project)</span>
          </div>
          <SectionTree sections={preview.rootProject.sections} />
        </div>

        {/* Child projects from components */}
        {preview.components
          .filter((c) => c.outputMode === "PROJECT")
          .map((comp) => (
            <div key={comp.key} className="ml-4">
              <div className="flex items-center gap-2 text-sm font-medium text-text">
                <FolderTree size={16} className="text-accent" />
                {comp.label}
                <span className="text-xs text-text-muted font-normal">(child project)</span>
              </div>
              <SectionTree sections={comp.sections} />
            </div>
          ))}
      </div>

      {/* Totals */}
      <div className="text-sm text-text-muted text-center">
        {preview.totals.projects} project{preview.totals.projects !== 1 ? "s" : ""} &middot;{" "}
        {preview.totals.sections} section{preview.totals.sections !== 1 ? "s" : ""} &middot;{" "}
        {preview.totals.tasks} task{preview.totals.tasks !== 1 ? "s" : ""}
      </div>
    </div>
  );
}
