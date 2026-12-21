"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import * as Popover from "@radix-ui/react-popover";
import { api } from "../../lib/api-client";
import { useSpaceMutation } from "../../hooks/useSpaces";

const REACTIONS = [
  { type: "thumbs_up", emoji: "\u{1F44D}" },
  { type: "heart", emoji: "\u2764\uFE0F" },
  { type: "celebrate", emoji: "\u{1F389}" },
  { type: "eyes", emoji: "\u{1F440}" },
  { type: "thinking", emoji: "\u{1F914}" },
  { type: "rocket", emoji: "\u{1F680}" },
];

type Props = {
  spaceId: string;
  entryId: string;
  counts: Record<string, number>;
  userReactions: string[];
};

export function SpaceReactions({ spaceId, entryId, counts, userReactions }: Props) {
  const qc = useQueryClient();
  const [pickerOpen, setPickerOpen] = useState(false);

  const toggle = useSpaceMutation({
    mutationFn: (reactionType: string) =>
      api.post(`/spaces/${spaceId}/entries/${entryId}/reactions`, { reactionType }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["spaceEntries", spaceId] });
      setPickerOpen(false);
    },
  });

  const hasAny = Object.values(counts).some((v) => v > 0);

  return (
    <div className="flex items-center gap-1 flex-wrap">
      {REACTIONS.map((r) => {
        const count = counts[r.type] ?? 0;
        const isActive = userReactions.includes(r.type);
        if (count === 0 && !hasAny) return null;
        if (count === 0) return null;
        return (
          <button
            key={r.type}
            type="button"
            onClick={() => toggle.mutate(r.type)}
            className={`flex items-center gap-0.5 px-1.5 py-0.5 text-xs rounded-full border transition-colors ${isActive ? "border-accent bg-accent/10" : "border-border hover:bg-surface-2"}`}
          >
            <span>{r.emoji}</span>
            {count > 0 && <span className="text-text-muted">{count}</span>}
          </button>
        );
      })}
      <Popover.Root open={pickerOpen} onOpenChange={setPickerOpen}>
        <Popover.Trigger asChild>
          <button
            type="button"
            aria-haspopup="listbox"
            className="px-1.5 py-0.5 text-xs text-text-muted hover:bg-surface-2 rounded-full border border-border"
          >
            +
          </button>
        </Popover.Trigger>
        <Popover.Portal>
          <Popover.Content
            role="listbox"
            aria-label="Add reaction"
            side="top"
            align="start"
            sideOffset={6}
            collisionPadding={8}
            className="flex gap-0.5 p-1 rounded-lg border border-border bg-surface shadow-lg z-50"
          >
            {REACTIONS.map((r) => (
              <button
                key={r.type}
                type="button"
                role="option"
                aria-label={r.type.replace(/_/g, " ")}
                onClick={() => toggle.mutate(r.type)}
                className="px-1.5 py-1 text-sm rounded hover:bg-surface-2 focus:outline-none focus:ring-2 focus:ring-accent"
              >
                {r.emoji}
              </button>
            ))}
          </Popover.Content>
        </Popover.Portal>
      </Popover.Root>
    </div>
  );
}
