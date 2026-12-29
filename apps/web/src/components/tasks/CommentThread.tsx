"use client";

import { useState } from "react";
import { MessageSquare, Activity, Edit2, Trash2, Workflow } from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import { personName } from "../../lib/person-name";
import { useTaskActivity, type TaskActivityEntry } from "../../hooks/useTaskActivity";
import { useTaskComments, useTaskCommentMutations, type WrittenComment } from "../../hooks/useTaskComments";
import { NotToldNotice } from "../access/PersonSees";
import { useGuest } from "../access/ViewOnly";
import { isTiptapDoc, richTextToHtml, richTextToPlain } from "../../lib/rich-text";
import { errorText } from "../../lib/api-client";
import { useToast } from "../ui/Toast";
import { taskCommentEditState } from "../../lib/task-comment-body";
import { TaskCommentInput } from "./TaskCommentInput";

type ActivityEntry = TaskActivityEntry;

type CommentThreadProps = {
  taskId: string;
  workspaceId?: string;
  /** Absent when the project is closed to the person, who has only this task. */
  projectId?: string;
  /** Initial activity (passed from the parent task fetch — typically last 20).
   *  When the Activity tab opens we refetch /activity for the full 100 with actor info. */
  activity: ActivityEntry[];
  currentUserId: string;
};

/** Render a primitive (string/null/object) for the change summary. */
function fmtValue(v: unknown): string {
  if (v === null || v === undefined) return "∅";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  // For object payloads, prefer named fields when present.
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if (typeof o["name"] === "string") return o["name"] as string;
    if (typeof o["title"] === "string") return o["title"] as string;
  }
  return JSON.stringify(v);
}

function formatActivity(entry: ActivityEntry): string {
  switch (entry.type) {
    case "created":           return "created this task";
    case "deleted":           return "deleted this task";
    case "status_changed":    return `changed status: ${fmtValue(entry.before)} → ${fmtValue(entry.after)}`;
    case "assigned":          return `changed assignee: ${fmtValue(entry.before)} → ${fmtValue(entry.after)}`;
    case "priority_changed":  return `changed priority: ${fmtValue(entry.before)} → ${fmtValue(entry.after)}`;
    case "due_date_changed":  return `set due date: ${fmtValue(entry.before)} → ${fmtValue(entry.after)}`;
    case "start_date_changed":return `set start date: ${fmtValue(entry.before)} → ${fmtValue(entry.after)}`;
    case "title_changed":     return `renamed: "${fmtValue(entry.before)}" → "${fmtValue(entry.after)}"`;
    case "description_changed":return "edited the description";
    case "moved":             return "moved to a new section";
    case "moved_project":     return "moved to a new project";
    case "checklist_added":   return `added checklist item "${fmtValue(entry.after)}"`;
    case "checklist_removed": return `removed checklist item "${fmtValue(entry.before)}"`;
    case "checklist_completed":   return `completed checklist item "${fmtValue(entry.after)}"`;
    case "checklist_uncompleted": return `unchecked checklist item "${fmtValue(entry.after)}"`;
    case "commented":         return "added a comment";
    case "comment_edited":    return "edited a comment";
    case "comment_deleted":   return "deleted a comment";
    case "tag_added":         return `added tag #${fmtValue(entry.after)}`;
    case "tag_removed":       return `removed tag #${fmtValue(entry.before)}`;
    default:                  return entry.type.replace(/_/g, " ");
  }
}

export function CommentThread({ taskId, workspaceId, projectId, activity, currentUserId }: CommentThreadProps) {
  const [tab, setTab] = useState<"comments" | "activity">("comments");
  const [editingId, setEditingId] = useState<string | null>(null);
  const [notTold, setNotTold] = useState<NonNullable<WrittenComment["notTold"]>>([]);

  // Everybody who sees the task takes part, also without the right to edit it (spec 088, FR-018).
  const isGuest = useGuest();
  const { toast } = useToast();
  const commentsQuery = useTaskComments(taskId);
  const comments = commentsQuery.data ?? [];
  // The full activity (with actor info) is read the first time the tab is open. Until it lands,
  // and if it fails, the short list from the task fetch is shown.
  const activityQuery = useTaskActivity(taskId, tab === "activity");
  const displayActivity = activityQuery.data ?? activity;

  // Each successful write refreshes the comments and the activity log (see useTaskCommentMutations).
  const writes = useTaskCommentMutations(taskId);

  const handleEdit = async (commentId: string, body: string | Record<string, unknown>) => {
    try {
      const written = await writes.edit.mutateAsync({ commentId, body });
      setNotTold(written.notTold ?? []);
      setEditingId(null);
    } catch (err) {
      toast("error", errorText(err, "The comment could not be saved. Try again."));
    }
  };

  const handleDelete = async (commentId: string) => {
    try {
      await writes.remove.mutateAsync(commentId);
    } catch (err) {
      toast("error", errorText(err, "The comment could not be deleted. Try again."));
    }
  };

  return (
    <div className="px-4 py-3">
      {/* Tab selector */}
      <div className="flex items-center gap-4 mb-3 border-b border-border pb-2">
        <button
          onClick={() => setTab("comments")}
          className={`flex items-center gap-1 text-sm pb-1 border-b-2 transition-colors ${
            tab === "comments" ? "border-accent text-text" : "border-transparent text-text-muted"
          }`}
        >
          <MessageSquare size={14} /> Comments ({comments.length})
        </button>
        <button
          onClick={() => setTab("activity")}
          className={`flex items-center gap-1 text-sm pb-1 border-b-2 transition-colors ${
            tab === "activity" ? "border-accent text-text" : "border-transparent text-text-muted"
          }`}
        >
          <Activity size={14} /> Activity
        </button>
      </div>

      {tab === "comments" ? (
        <div className="space-y-3">
          {comments.map((comment) => (
            <div key={comment.id} className="flex gap-2 group">
              <div className="w-7 h-7 rounded-full bg-accent flex items-center justify-center text-white text-[10px] font-bold shrink-0 mt-0.5">
                {personName(comment.author)[0]?.toUpperCase()}
              </div>
              <div className="flex-1 min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-medium text-text">{personName(comment.author)}</span>
                  <span className="text-xs text-text-muted">
                    {formatDistanceToNow(new Date(comment.createdAt), { addSuffix: true })}
                  </span>
                  {comment.isEdited && <span className="text-xs text-text-muted">(edited)</span>}
                </div>
                {editingId === comment.id ? (
                  <div className="mt-1">
                    <TaskCommentInput
                      workspaceId={workspaceId}
                      projectId={projectId}
                      key={comment.id}
                      initialText={taskCommentEditState(comment.body)?.text}
                      initialPicked={taskCommentEditState(comment.body)?.picked}
                      submitLabel="Save"
                      onCancel={() => setEditingId(null)}
                      onSubmit={async (body) => handleEdit(comment.id, body)}
                    />
                  </div>
                ) : isTiptapDoc(comment.body) ? (
                  <div
                    className="text-sm text-text mt-0.5 break-words [&_.mention]:text-accent"
                    dangerouslySetInnerHTML={{ __html: richTextToHtml(comment.body) }}
                  />
                ) : (
                  <p className="text-sm text-text mt-0.5">{typeof comment.body === "string" ? comment.body : richTextToPlain(comment.body)}</p>
                )}
                {!isGuest && comment.author.id === currentUserId && editingId !== comment.id && (
                  <div className="flex gap-2 mt-1 opacity-0 group-hover:opacity-100 focus-within:opacity-100">
                    {taskCommentEditState(comment.body) && (
                      <button
                        onClick={() => setEditingId(comment.id)}
                        className="text-xs text-text-muted hover:text-text flex items-center gap-0.5"
                      >
                        <Edit2 size={10} /> Edit
                      </button>
                    )}
                    <button onClick={() => void handleDelete(comment.id)} className="text-xs text-text-muted hover:text-danger flex items-center gap-0.5">
                      <Trash2 size={10} /> Delete
                    </button>
                  </div>
                )}
              </div>
            </div>
          ))}

          <NotToldNotice people={notTold} projectId={projectId} workspaceId={workspaceId} />

          {/* Comment input */}
          {isGuest ? (
            comments.length === 0 && <p className="text-xs text-text-muted">No comments yet</p>
          ) : (
            <div className="flex gap-2 mt-4">
              <div className="w-7 h-7 rounded-full bg-accent flex items-center justify-center text-white text-[10px] font-bold shrink-0">
                U
              </div>
              <TaskCommentInput
                workspaceId={workspaceId}
                projectId={projectId}
                onSubmit={async (body) => {
                  const written = await writes.create.mutateAsync(body);
                  setNotTold(written.notTold ?? []);
                }}
              />
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-2.5">
          {displayActivity.map((entry) => {
            const when = (
              <span className="text-text-muted" title={new Date(entry.createdAt).toLocaleString()}>
                {formatDistanceToNow(new Date(entry.createdAt), { addSuffix: true })}
              </span>
            );

            // A change a workflow made: the workflow stands where the person would. A deleted
            // workflow (name null) is named as such, not by a blank.
            if (entry.workflow !== null && entry.workflow !== undefined) {
              const name = entry.workflow.name;
              const named = name !== null && name.trim() !== "";
              return (
                <div key={entry.id} className="flex items-start gap-2 text-xs">
                  <div
                    aria-hidden="true"
                    className="w-5 h-5 rounded-full bg-surface-2 border border-border flex items-center justify-center text-accent shrink-0 mt-0.5"
                  >
                    <Workflow size={11} />
                  </div>
                  <div className="flex-1 min-w-0 leading-relaxed">
                    <span className="text-text-muted">
                      {formatActivity(entry)}{" "}
                      {named ? (
                        <>
                          by workflow <span className="text-text">{name}</span>
                        </>
                      ) : (
                        "by a deleted workflow"
                      )}
                    </span>{" "}
                    <span className="text-text-muted">·</span>{" "}
                    {when}
                  </div>
                </div>
              );
            }

            const actorName = personName(entry.actor);
            const initial = actorName[0]?.toUpperCase();
            return (
              <div key={entry.id} className="flex items-start gap-2 text-xs">
                <div className="w-5 h-5 rounded-full bg-surface-2 border border-border flex items-center justify-center text-[10px] text-text-muted shrink-0 mt-0.5">
                  {initial}
                </div>
                <div className="flex-1 min-w-0 leading-relaxed">
                  <span className="text-text">{actorName}</span>{" "}
                  <span className="text-text-muted">{formatActivity(entry)}</span>{" "}
                  <span className="text-text-muted">·</span>{" "}
                  {when}
                </div>
              </div>
            );
          })}
          {displayActivity.length === 0 && (
            <p className="text-xs text-text-muted">No activity yet</p>
          )}
        </div>
      )}
    </div>
  );
}
