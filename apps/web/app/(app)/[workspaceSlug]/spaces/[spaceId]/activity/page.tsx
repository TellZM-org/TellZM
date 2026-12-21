"use client";
import { useParams } from "next/navigation";
import { Loader2, Activity } from "lucide-react";
import { useSpaceActivity } from "../../../../../../src/hooks/useSpaces";
import { formatDistanceToNow } from "date-fns";

export default function SpaceActivityPage() {
  const params = useParams<{ spaceId: string }>();
  const { data, isLoading } = useSpaceActivity(params?.spaceId || undefined);

  if (isLoading) return <div className="flex justify-center py-8"><Loader2 className="animate-spin text-text-muted" /></div>;

  const items = data?.items ?? [];
  const actionLabels: Record<string, string> = {
    entry_created: "created",
    comment_added: "commented on",
    status_changed: "changed status of",
    reaction_added: "reacted to",
    entry_pinned: "pinned",
    entry_unpinned: "unpinned",
    vote_changed: "voted on",
  };

  return (
    <div className="p-6">
      <h2 className="text-lg font-semibold text-text mb-4 flex items-center gap-2"><Activity size={18} /> Activity</h2>
      {items.length === 0 ? (
        <p className="text-sm text-text-muted">No activity yet.</p>
      ) : (
        <div className="space-y-3">
          {items.map((item) => (
            <div key={item.id} className="flex items-start gap-3 text-sm">
              <div className="w-8 h-8 rounded-full bg-surface-2 flex items-center justify-center text-text-muted text-xs font-medium shrink-0">
                {(item.actorName ?? "?")[0]?.toUpperCase()}
              </div>
              <div>
                <span className="text-text font-medium">{item.actorName}</span>
                <span className="text-text-muted"> {actionLabels[item.action] ?? item.action} </span>
                {item.metadata != null && typeof item.metadata === "object" && "entryTitle" in (item.metadata as Record<string, string>) ? (
                  <span className="text-text font-medium">{(item.metadata as Record<string, string>).entryTitle}</span>
                ) : null}
                <div className="text-[10px] text-text-muted mt-0.5">{formatDistanceToNow(new Date(item.createdAt), { addSuffix: true })}</div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
