"use client";

import { useState } from "react";
import { X, Plus, Link as LinkIcon } from "lucide-react";
import { api, errorText } from "../../lib/api-client";
import { useToast } from "../ui/Toast";
import type { TaskLinkEntry } from "../../hooks/useTasks";
import { useViewOnly } from "../access/ViewOnly";


type TaskLinksSectionProps = {
  taskId: string;
  outgoing: TaskLinkEntry[];
  incoming: TaskLinkEntry[];
  onOpenTask: (taskId: string) => void;
  onRefresh: () => void;
};

const LINK_TYPE_LABELS: Record<string, string> = {
  BLOCKS: "Blocks",
  BLOCKED_BY: "Blocked by",
  DUPLICATES: "Duplicates",
  RELATED: "Related to",
  DEPENDS_ON: "Depends on",
};

export function TaskLinksSection({ taskId, outgoing, incoming, onOpenTask, onRefresh }: TaskLinksSectionProps) {
  const isViewOnly = useViewOnly();
  const { toast } = useToast();
  const [showAddForm, setShowAddForm] = useState(false);
  const [targetTaskId, setTargetTaskId] = useState("");
  const [linkType, setLinkType] = useState("RELATED");

  const handleAddLink = async () => {
    if (!targetTaskId.trim()) return;
    try {
      await api.post(`/tasks/${taskId}/links`, { targetTaskId: targetTaskId.trim(), linkType });
      setTargetTaskId("");
      setShowAddForm(false);
      onRefresh();
    } catch (err) {
      toast("error", errorText(err, "The relation could not be changed. Try again."));
    }
  };

  const handleDeleteLink = async (linkId: string) => {
    try {
      await api.delete(`/tasks/${taskId}/links/${linkId}`);
      onRefresh();
    } catch (err) {
      toast("error", errorText(err, "The relation could not be changed. Try again."));
    }
  };

  const allLinks = [
    ...outgoing.map((l) => ({ ...l, direction: "outgoing" as const, linkedTask: l.closed ? undefined : l.target })),
    ...incoming.map((l) => ({ ...l, direction: "incoming" as const, linkedTask: l.closed ? undefined : l.source })),
  ];

  const grouped = new Map<string, typeof allLinks>();
  for (const link of allLinks) {
    const type = link.linkType;
    const existing = grouped.get(type) ?? [];
    existing.push(link);
    grouped.set(type, existing);
  }

  if (allLinks.length === 0 && !taskId) return null;

  return (
    <div className="px-4 py-3 border-b border-border">
      <div className="flex items-center justify-between mb-2">
        <div className="flex items-center gap-1">
          <LinkIcon size={14} className="text-text-muted" />
          <span className="text-sm font-medium text-text">Relations</span>
        </div>
        {!isViewOnly && (
          <button onClick={() => setShowAddForm((v) => !v)} className="text-xs text-text-muted hover:text-text flex items-center gap-0.5">
            <Plus size={14} /> Add
          </button>
        )}
      </div>

      {Array.from(grouped.entries()).map(([type, links]) => (
        <div key={type} className="mb-2">
          <div className="text-xs text-text-muted uppercase tracking-wider mb-1">
            {LINK_TYPE_LABELS[type] ?? type}
          </div>
          {links.map((link) => (
            <div key={link.id} className="flex items-center gap-2 py-1 group">
              {link.closed ? (
                <span className="text-sm text-text-muted truncate flex-1">A task in a project you cannot open</span>
              ) : (
                <>
                  <button
                    onClick={() => link.linkedTask && onOpenTask(link.linkedTask.id)}
                    className="text-sm text-text hover:text-accent truncate flex-1 text-left"
                  >
                    {link.linkedTask?.title ?? "Unknown task"}
                  </button>
                  {!isViewOnly && (
                    <button
                      onClick={() => void handleDeleteLink(link.id)}
                      className="opacity-0 group-hover:opacity-100 text-text-muted hover:text-danger"
                      aria-label="Remove this relation"
                    >
                      <X size={14} />
                    </button>
                  )}
                </>
              )}
            </div>
          ))}
        </div>
      ))}

      {allLinks.length === 0 && !showAddForm && (
        <p className="text-xs text-text-muted">No relations</p>
      )}

      {showAddForm && (
        <div className="mt-2 space-y-2">
          <input
            type="text"
            value={targetTaskId}
            onChange={(e) => setTargetTaskId(e.target.value)}
            placeholder="Target task ID"
            className="w-full px-2 py-1 text-sm bg-surface border border-border rounded text-text placeholder:text-text-muted focus:outline-none focus:border-accent"
          />
          <select
            value={linkType}
            onChange={(e) => setLinkType(e.target.value)}
            className="w-full px-2 py-1 text-sm bg-surface border border-border rounded text-text focus:outline-none focus:border-accent"
          >
            {Object.entries(LINK_TYPE_LABELS).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
          <div className="flex gap-2">
            <button
              onClick={() => void handleAddLink()}
              className="px-3 py-1 text-xs bg-accent text-white rounded hover:bg-accent-hover"
            >
              Add
            </button>
            <button
              onClick={() => { setShowAddForm(false); setTargetTaskId(""); }}
              className="px-3 py-1 text-xs text-text-muted hover:text-text"
            >
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
