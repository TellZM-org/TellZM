"use client";

import { useState, useCallback, useMemo } from "react";
import { MessageSquare, Check, Send, Reply } from "lucide-react";
import {
  usePageComments,
  useAddPageComment,
  useResolveComment,
  useUnresolveComment,
} from "../../../hooks/usePages";
import type { PageCommentDTO } from "@axon/shared-types";

type Props = {
  pageId: string;
  blockId: string;
};

function timeAgo(dateStr: string): string {
  try {
    const diff = Date.now() - new Date(dateStr).getTime();
    const mins = Math.floor(diff / 60000);
    if (mins < 1) return "just now";
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    return `${days}d ago`;
  } catch {
    return "";
  }
}

export function BlockCommentThread({ pageId, blockId }: Props) {
  const [isOpen, setIsOpen] = useState(false);
  const [newComment, setNewComment] = useState("");
  const [replyToId, setReplyToId] = useState<string | null>(null);
  const [mentionSearch, setMentionSearch] = useState("");

  const { data: allComments } = usePageComments(pageId);
  const addComment = useAddPageComment(pageId);
  const resolveComment = useResolveComment(pageId);
  const unresolveComment = useUnresolveComment(pageId);

  const blockComments = useMemo(
    () => (allComments ?? []).filter((c) => c.blockId === blockId && !c.parentCommentId),
    [allComments, blockId],
  );

  const commentCount = blockComments.length;

  const handleSubmit = useCallback(() => {
    const trimmed = newComment.trim();
    if (!trimmed) return;

    addComment.mutate({
      blockId,
      content: trimmed,
      parentCommentId: replyToId ?? undefined,
    });

    setNewComment("");
    setReplyToId(null);
    setMentionSearch("");
  }, [newComment, addComment, blockId, replyToId]);

  const handleInputChange = useCallback(
    (e: React.ChangeEvent<HTMLTextAreaElement>) => {
      const val = e.target.value;
      setNewComment(val);

      // Simple @mention detection
      const atIdx = val.lastIndexOf("@");
      if (atIdx >= 0 && atIdx === val.length - 1) {
        setMentionSearch("");
      } else if (atIdx >= 0) {
        const after = val.slice(atIdx + 1);
        if (!after.includes(" ")) {
          setMentionSearch(after);
        } else {
          setMentionSearch("");
        }
      } else {
        setMentionSearch("");
      }
    },
    [],
  );

  const handleResolve = useCallback(
    (commentId: string, isResolved: boolean) => {
      if (isResolved) {
        unresolveComment.mutate(commentId);
      } else {
        resolveComment.mutate(commentId);
      }
    },
    [resolveComment, unresolveComment],
  );

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        handleSubmit();
      }
    },
    [handleSubmit],
  );

  // Badge (always visible on the block)
  if (!isOpen) {
    return (
      <button
        type="button"
        onClick={() => setIsOpen(true)}
        className={`flex items-center gap-1 px-1.5 py-0.5 rounded text-xs transition-colors ${
          commentCount > 0
            ? "text-accent bg-accent/10 hover:bg-accent/20"
            : "text-text-muted opacity-0 group-hover:opacity-100 hover:bg-surface-2"
        }`}
        title={`${commentCount} comment${commentCount !== 1 ? "s" : ""}`}
      >
        <MessageSquare size={12} />
        {commentCount > 0 && <span>{commentCount}</span>}
      </button>
    );
  }

  return (
    <div className="mt-2 border border-border rounded-lg bg-surface overflow-hidden">
      {/* Header */}
      <div className="flex items-center justify-between px-3 py-2 border-b border-border bg-surface-2">
        <span className="text-xs font-medium text-text">
          Comments ({commentCount})
        </span>
        <button
          type="button"
          onClick={() => setIsOpen(false)}
          className="text-xs text-text-muted hover:text-text"
        >
          Close
        </button>
      </div>

      {/* Comment list */}
      <div className="max-h-[300px] overflow-y-auto">
        {blockComments.length === 0 ? (
          <p className="text-xs text-text-muted text-center py-4">No comments yet</p>
        ) : (
          <div className="divide-y divide-border">
            {blockComments.map((comment) => (
              <CommentItem
                key={comment.id}
                comment={comment}
                onReply={(id) => setReplyToId(id)}
                onResolve={handleResolve}
              />
            ))}
          </div>
        )}
      </div>

      {/* Compose */}
      <div className="border-t border-border p-2">
        {replyToId && (
          <div className="flex items-center gap-1 text-xs text-text-muted mb-1">
            <Reply size={10} />
            <span>Replying...</span>
            <button
              type="button"
              onClick={() => setReplyToId(null)}
              className="text-accent hover:underline ml-1"
            >
              Cancel
            </button>
          </div>
        )}
        {mentionSearch && (
          <div className="text-xs text-text-muted mb-1 px-1">
            Searching for &quot;@{mentionSearch}&quot;...
          </div>
        )}
        <div className="flex items-end gap-2">
          <textarea
            value={newComment}
            onChange={handleInputChange}
            onKeyDown={handleKeyDown}
            placeholder="Add a comment..."
            rows={1}
            className="flex-1 text-sm bg-surface-2 text-text outline-none px-2.5 py-1.5 rounded border border-border resize-none"
          />
          <button
            type="button"
            onClick={handleSubmit}
            disabled={!newComment.trim() || addComment.isPending}
            className="p-1.5 rounded bg-accent text-white hover:bg-accent-hover disabled:opacity-40 disabled:cursor-not-allowed transition-colors"
          >
            <Send size={14} />
          </button>
        </div>
      </div>
    </div>
  );
}

// ─── Single Comment ──────────────────────────────────

function CommentItem({
  comment,
  onReply,
  onResolve,
}: {
  comment: PageCommentDTO;
  onReply: (id: string) => void;
  onResolve: (id: string, isResolved: boolean) => void;
}) {
  const isResolved = !!comment.deletedAt; // using deletedAt as resolved marker per DTO
  const contentStr = typeof comment.content === "string" ? comment.content : JSON.stringify(comment.content);

  return (
    <div className="px-3 py-2">
      {/* Author line */}
      <div className="flex items-center gap-2 mb-1">
        {comment.authorAvatarUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={comment.authorAvatarUrl}
            alt=""
            className="w-5 h-5 rounded-full"
          />
        ) : (
          <div className="w-5 h-5 rounded-full bg-accent/20 flex items-center justify-center text-[10px] text-accent font-medium">
            {(comment.authorName ?? "?")[0]?.toUpperCase() ?? "?"}
          </div>
        )}
        <span className="text-xs font-medium text-text">
          {comment.authorName ?? "Unknown"}
        </span>
        <span className="text-[10px] text-text-muted">{timeAgo(comment.createdAt)}</span>
      </div>

      {/* Content */}
      <p className={`text-sm text-text ml-7 ${isResolved ? "line-through opacity-60" : ""}`}>
        {contentStr}
      </p>

      {/* Actions */}
      <div className="flex items-center gap-3 ml-7 mt-1">
        <button
          type="button"
          onClick={() => onReply(comment.id)}
          className="text-[10px] text-text-muted hover:text-text flex items-center gap-0.5"
        >
          <Reply size={10} />
          Reply
        </button>
        <button
          type="button"
          onClick={() => onResolve(comment.id, isResolved)}
          className={`text-[10px] flex items-center gap-0.5 ${
            isResolved ? "text-success" : "text-text-muted hover:text-success"
          }`}
        >
          <Check size={10} />
          {isResolved ? "Resolved" : "Resolve"}
        </button>
      </div>

      {/* Replies */}
      {comment.replies && comment.replies.length > 0 && (
        <div className="ml-7 mt-2 pl-3 border-l border-border space-y-2">
          {comment.replies.map((reply) => (
            <CommentItem
              key={reply.id}
              comment={reply}
              onReply={onReply}
              onResolve={onResolve}
            />
          ))}
        </div>
      )}
    </div>
  );
}
