"use client";

import { useMemo, useRef, useState } from "react";
import { personName } from "../../lib/person-name";
import { useProjectPeople } from "../../hooks/useProjectPeople";
import { useWorkspaceMembers } from "../../hooks/useWorkspace";
import { personNote } from "../access/PersonSees";
import { useToast } from "../ui/Toast";
import { buildTaskCommentBody } from "../../lib/task-comment-body";

type Member = {
  userId: string;
  isActive: boolean;
  user: { id: string; name: string | null; email: string };
};

function activeMentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const upToCaret = text.slice(0, caret);
  const at = upToCaret.lastIndexOf("@");
  if (at === -1) return null;
  const before = at > 0 ? upToCaret[at - 1] : " ";
  if (before && !/\s/.test(before)) return null;
  const query = upToCaret.slice(at + 1);
  if (query.includes("\n") || query.length > 40) return null;
  return { start: at, query };
}

type Props = {
  workspaceId: string | undefined;
  /** Absent when the project is closed to the person, who has only this task. */
  projectId?: string;
  disabled?: boolean;
  initialText?: string;
  initialPicked?: Record<string, string>;
  submitLabel?: string;
  onCancel?: () => void;
  onSubmit: (body: string | Record<string, unknown>) => Promise<void>;
};

export function TaskCommentInput({
  workspaceId,
  projectId,
  disabled,
  initialText = "",
  initialPicked = {},
  submitLabel = "Comment",
  onCancel,
  onSubmit,
}: Props) {
  const [text, setText] = useState(initialText);
  const [caret, setCaret] = useState(0);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  const [picked, setPicked] = useState<Record<string, string>>(initialPicked);
  const [sending, setSending] = useState(false);
  const { toast } = useToast();
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const { data: rawMembers } = useWorkspaceMembers(workspaceId);
  const members = useMemo(
    () => ((rawMembers ?? []) as Member[]).filter((m) => m.isActive),
    [rawMembers],
  );

  const sees = useProjectPeople(pickerOpen ? projectId : undefined);
  const mention = pickerOpen ? activeMentionQuery(text, caret) : null;
  const suggestions = useMemo(() => {
    if (!mention) return [];
    const q = mention.query.trim().toLowerCase();
    return members
      .filter((m) => {
        if (!q) return true;
        const name = (m.user.name ?? "").toLowerCase();
        return name.includes(q) || m.user.email.toLowerCase().includes(q);
      })
      .slice(0, 6);
  }, [members, mention]);

  const displayName = (m: Member) => personName(m.user);

  const insertMention = (m: Member) => {
    if (!mention) return;
    const name = displayName(m);
    const next = `${text.slice(0, mention.start)}@${name} ${text.slice(caret)}`;
    setText(next);
    setPicked((prev) => ({ ...prev, [name.toLowerCase()]: m.user.id }));
    setPickerOpen(false);
    setHighlight(0);
    requestAnimationFrame(() => {
      const pos = mention.start + name.length + 2;
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(pos, pos);
      setCaret(pos);
    });
  };

  const submit = async () => {
    const trimmed = text.trim();
    if (!trimmed || sending) return;
    setSending(true);
    try {
      await onSubmit(buildTaskCommentBody(trimmed, picked));
      setText("");
      setPicked({});
      setPickerOpen(false);
    } catch (err) {
      toast("error", err instanceof Error ? err.message : "The comment was not sent. Try again.");
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="flex-1 relative">
      {mention && suggestions.length > 0 && (
        <ul
          role="listbox"
          className="absolute bottom-full left-0 right-0 mb-1 max-h-40 overflow-y-auto rounded-md border border-border bg-surface shadow-lg z-10 text-sm"
        >
          {suggestions.map((m, idx) => (
            <li key={m.userId}>
              <button
                type="button"
                role="option"
                aria-selected={idx === highlight}
                className={`w-full text-left px-3 py-2 hover:bg-surface-2 ${idx === highlight ? "bg-surface-2" : ""}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  insertMention(m);
                }}
              >
                {displayName(m)}
                {personNote(sees.get(m.userId), "mention") && (
                  <span className="block text-xs text-text-muted">{personNote(sees.get(m.userId), "mention")}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
      <textarea
        ref={textareaRef}
        value={text}
        disabled={disabled || sending}
        onChange={(e) => {
          setText(e.target.value);
          setCaret(e.target.selectionStart);
          setPickerOpen(activeMentionQuery(e.target.value, e.target.selectionStart) !== null);
          setHighlight(0);
        }}
        onSelect={(e) => {
          const target = e.target as HTMLTextAreaElement;
          setCaret(target.selectionStart);
          setPickerOpen(activeMentionQuery(target.value, target.selectionStart) !== null);
        }}
        onKeyDown={(e) => {
          if (mention && suggestions.length > 0) {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setHighlight((h) => (h + 1) % suggestions.length);
              return;
            }
            if (e.key === "ArrowUp") {
              e.preventDefault();
              setHighlight((h) => (h - 1 + suggestions.length) % suggestions.length);
              return;
            }
            if (e.key === "Enter" || e.key === "Tab") {
              e.preventDefault();
              const pick = suggestions[highlight];
              if (pick) insertMention(pick);
              return;
            }
            if (e.key === "Escape") {
              e.preventDefault();
              setPickerOpen(false);
              return;
            }
          }
          if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) void submit();
        }}
        placeholder="Write a comment… (Ctrl+Enter to send, @ to mention)"
        rows={2}
        className="w-full px-3 py-2 text-sm bg-surface border border-border rounded-lg text-text placeholder:text-text-muted focus:outline-none focus:border-accent resize-none"
      />
      {text.trim() !== "" && (
        <button
          type="button"
          onClick={() => void submit()}
          disabled={sending}
          className="mt-1 px-2.5 py-1 text-xs rounded bg-accent text-white hover:bg-accent-hover disabled:opacity-50"
        >
          {sending ? "Saving…" : submitLabel}
        </button>
      )}
      {onCancel && (
        <button
          type="button"
          onClick={onCancel}
          className="mt-1 ml-2 px-2.5 py-1 text-xs rounded text-text-muted hover:text-text"
        >
          Cancel
        </button>
      )}
    </div>
  );
}
