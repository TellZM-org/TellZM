"use client";

import { formatDistanceToNow } from "date-fns";
import { Pin, Bot, Shield, Undo2, User as UserIcon } from "lucide-react";
import type { EntitySnapshotDTO } from "@axon/shared-types";

type Props = {
  snapshot: EntitySnapshotDTO;
  isSelected: boolean;
  onClick: () => void;
};

export function VersionListItem({ snapshot, isSelected, onClick }: Props) {
  // Pick an icon by precedence: pinned > pre-restore safety > restore marker > MCP > USER
  const Icon = snapshot.isPinned
    ? Pin
    : snapshot.label?.startsWith("pre-restore:")
    ? Shield
    : snapshot.label?.startsWith("restore:")
    ? Undo2
    : snapshot.source === "MCP"
    ? Bot
    : UserIcon;

  // Render a friendly label string
  const labelText = (() => {
    const l = snapshot.label;
    if (!l) return `Edit by ${snapshot.authorName ?? "Unknown"}`;
    if (l.startsWith("mcp:")) return l; // show the tool name verbatim
    if (l === "legacy-import") return "Legacy import";
    if (l.startsWith("pre-restore:")) return "Before restoring";
    if (l.startsWith("restore:from-seq-"))
      return `Restore → from v${l.slice("restore:from-seq-".length)}`;
    return l; // named user checkpoint
  })();

  return (
    <button
      type="button"
      data-testid="version-item"
      onClick={onClick}
      className={`w-full text-left px-3 py-2 hover:bg-surface-2 transition-colors border-l-2 ${
        isSelected ? "bg-surface-2 border-accent" : "border-transparent"
      }`}
    >
      <div className="flex items-center gap-2">
        <Icon size={14} className="text-text-muted" />
        <span className="text-sm text-text">v{snapshot.sequence}</span>
        <span className="text-text-muted text-xs">·</span>
        <span className="text-text-muted text-xs">
          {formatDistanceToNow(new Date(snapshot.createdAt), { addSuffix: true })}
        </span>
      </div>
      <div className="text-text-muted text-xs mt-0.5 truncate">{labelText}</div>
    </button>
  );
}
