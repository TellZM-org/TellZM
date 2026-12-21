"use client";
import { ChevronUp, ChevronDown } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { api } from "../../lib/api-client";
import { useSpaceMutation } from "../../hooks/useSpaces";

type Props = {
  spaceId: string;
  entryId: string;
  score: number;
  userVote: "up" | "down" | null;
};

export function SpaceVoteButton({ spaceId, entryId, score, userVote }: Props) {
  const qc = useQueryClient();
  const vote = useSpaceMutation({
    mutationFn: (direction: "up" | "down") => api.post(`/spaces/${spaceId}/entries/${entryId}/vote`, { direction }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["spaceEntries", spaceId] }); },
  });

  return (
    <div className="flex flex-col items-center gap-0.5">
      <button type="button" onClick={() => vote.mutate("up")}
        className={`p-0.5 rounded ${userVote === "up" ? "text-accent" : "text-text-muted hover:text-text"}`}>
        <ChevronUp size={16} />
      </button>
      <span className={`text-xs font-mono tabular-nums ${score > 0 ? "text-accent" : score < 0 ? "text-danger" : "text-text-muted"}`}>{score}</span>
      <button type="button" onClick={() => vote.mutate("down")}
        className={`p-0.5 rounded ${userVote === "down" ? "text-danger" : "text-text-muted hover:text-text"}`}>
        <ChevronDown size={16} />
      </button>
    </div>
  );
}
