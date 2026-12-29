"use client";

import { GitCommit } from "lucide-react";
import { personName } from "../../lib/person-name";
import type { ProcessChangelogEntry } from "../../hooks/useProcessTemplates";

const FIELD_LABELS: Record<string, string> = {
  recipe: "Recipe",
  quickNotes: "Quick notes",
  templateLinks: "Template links",
  decisionTree: "Decision tree",
};

function formatRelative(iso: string): string {
  const ms = Date.now() - new Date(iso).getTime();
  if (ms < 60_000) return "just now";
  if (ms < 60 * 60_000) return `${Math.round(ms / 60_000)}m ago`;
  if (ms < 24 * 60 * 60_000) return `${Math.round(ms / (60 * 60_000))}h ago`;
  return `${Math.round(ms / (24 * 60 * 60_000))}d ago`;
}

export function ProcessChangelogTimeline({ entries }: { entries: ProcessChangelogEntry[] }) {
  if (entries.length === 0) {
    return (
      <div className="text-xs text-text-muted italic">
        No template changes recorded yet. Edit a recipe, checklist, or note on the template's
        own project to start the changelog.
      </div>
    );
  }

  return (
    <ol className="border-l border-border pl-4 space-y-3">
      {entries.map((entry) => {
        const actor = personName(entry.changedBy);
        return (
          <li key={entry.id} className="relative">
            <div className="absolute -left-[21px] top-1 w-2.5 h-2.5 rounded-full bg-accent ring-2 ring-bg" />
            <div className="flex items-center gap-1.5 text-xs text-text-muted">
              <GitCommit size={11} />
              {formatRelative(entry.createdAt)}
            </div>
            <div className="text-sm text-text mt-0.5">{entry.diffSummary}</div>
            <div className="text-xs text-text-muted mt-0.5">
              by <strong className="text-text">{actor}</strong>
              {entry.fieldsChanged.length > 0 && (
                <>
                  {" · "}
                  {entry.fieldsChanged.map((f, i) => (
                    <span key={f}>
                      {i > 0 && ", "}
                      <span className="text-accent">{FIELD_LABELS[f] ?? f}</span>
                    </span>
                  ))}
                </>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
