"use client";

/**
 * Comment composer for space posts, with `@` mentions.
 *
 * Typing `@` after whitespace opens a member picker; choosing someone inserts
 * their display name and records the user id. On submit we send the plain text
 * plus the ids — the API re-checks each id against workspace membership and
 * notifies whoever survives, so nothing here is trusted as authorization.
 *
 * Ids are re-derived from the text on submit: if the author deletes a mention's
 * name, that person is no longer notified.
 */

import { useMemo, useRef, useState } from "react";
import { personName } from "../../lib/person-name";
import { useWorkspaceMembers } from "../../hooks/useWorkspace";

type Member = {
  userId: string;
  isActive: boolean;
  user: { id: string; name: string | null; email: string };
};

type Props = {
  workspaceId: string | undefined;
  isPending: boolean;
  onSubmit: (payload: { text: string; mentionedUserIds: string[] }) => void;
};

/** The `@…` fragment directly before the caret, or null when not mentioning. */
function activeMentionQuery(text: string, caret: number): { start: number; query: string } | null {
  const upToCaret = text.slice(0, caret);
  const at = upToCaret.lastIndexOf("@");
  if (at === -1) return null;
  // Must start a word — "user@example.com" shouldn't open the picker.
  const before = at > 0 ? upToCaret[at - 1] : " ";
  if (before && !/\s/.test(before)) return null;
  const query = upToCaret.slice(at + 1);
  // A mention name can contain single spaces, but a newline or a long run
  // means the author has moved on.
  if (query.includes("\n") || query.length > 40) return null;
  return { start: at, query };
}

export function SpaceCommentBox({ workspaceId, isPending, onSubmit }: Props) {
  const [text, setText] = useState("");
  const [caret, setCaret] = useState(0);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [highlight, setHighlight] = useState(0);
  // Everyone picked during this composition, kept so we can map names back to
  // ids at submit time.
  const [picked, setPicked] = useState<Record<string, string>>({});
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  const { data: rawMembers } = useWorkspaceMembers(workspaceId);
  const members = useMemo(
    () => ((rawMembers ?? []) as Member[]).filter((m) => m.isActive),
    [rawMembers],
  );

  const mention = pickerOpen ? activeMentionQuery(text, caret) : null;
  const suggestions = useMemo(() => {
    if (!mention) return [];
    const q = mention.query.trim().toLowerCase();
    const pool = members.filter((m) => {
      if (!q) return true;
      const name = (m.user.name ?? "").toLowerCase();
      return name.includes(q) || m.user.email.toLowerCase().includes(q);
    });
    return pool.slice(0, 6);
  }, [members, mention]);

  const displayName = (m: Member) => personName(m.user);

  const insertMention = (m: Member) => {
    if (!mention) return;
    const name = displayName(m);
    const next = `${text.slice(0, mention.start)}@${name} ${text.slice(caret)}`;
    setText(next);
    setPicked((prev) => ({ ...prev, [name.toLowerCase()]: m.userId }));
    setPickerOpen(false);
    setHighlight(0);
    requestAnimationFrame(() => {
      const pos = mention.start + name.length + 2;
      textareaRef.current?.focus();
      textareaRef.current?.setSelectionRange(pos, pos);
      setCaret(pos);
    });
  };

  const submit = () => {
    const trimmed = text.trim();
    if (!trimmed) return;
    const lower = trimmed.toLowerCase();
    const mentionedUserIds = Array.from(
      new Set(
        Object.entries(picked)
          .filter(([name]) => lower.includes(`@${name}`))
          .map(([, userId]) => userId),
      ),
    );
    onSubmit({ text: trimmed, mentionedUserIds });
    setText("");
    setPicked({});
    setPickerOpen(false);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (pickerOpen && suggestions.length > 0) {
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
        const chosen = suggestions[highlight];
        if (chosen) insertMention(chosen);
        return;
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setPickerOpen(false);
        return;
      }
    }
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) submit();
  };

  return (
    <div className="relative flex items-start gap-2">
      {pickerOpen && suggestions.length > 0 && (
        <ul
          role="listbox"
          aria-label="Mention a member"
          className="absolute bottom-full left-0 mb-1 z-20 w-64 max-h-56 overflow-y-auto bg-surface border border-border rounded-md shadow-xl py-1"
        >
          {suggestions.map((m, i) => (
            <li key={m.userId}>
              <button
                type="button"
                role="option"
                aria-selected={i === highlight}
                onMouseDown={(e) => {
                  e.preventDefault();
                  insertMention(m);
                }}
                onMouseEnter={() => setHighlight(i)}
                className={`w-full text-left px-3 py-1.5 text-xs transition-colors ${
                  i === highlight ? "bg-accent/10 text-accent" : "text-text hover:bg-surface-2"
                }`}
              >
                <span className="font-medium">{displayName(m)}</span>
                {m.user.name && (
                  <span className="text-text-muted ml-1.5">{m.user.email}</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}

      <textarea
        ref={textareaRef}
        value={text}
        onChange={(e) => {
          const next = e.target.value;
          const pos = e.target.selectionStart ?? next.length;
          setText(next);
          setCaret(pos);
          const q = activeMentionQuery(next, pos);
          setPickerOpen(!!q && !!workspaceId);
          setHighlight(0);
        }}
        onSelect={(e) => setCaret((e.target as HTMLTextAreaElement).selectionStart ?? 0)}
        onBlur={() => setPickerOpen(false)}
        onKeyDown={onKeyDown}
        placeholder="Write a comment…  use @ to mention someone"
        rows={2}
        className="flex-1 px-3 py-2 text-sm bg-bg border border-border rounded-md text-text placeholder:text-text-muted outline-none focus:border-accent/50 resize-none transition-colors"
      />
      <button
        type="button"
        onClick={submit}
        disabled={!text.trim() || isPending}
        className="px-3 py-2 text-sm bg-accent hover:bg-accent-hover text-white rounded-md disabled:opacity-50 transition-colors"
      >
        {isPending ? "..." : "Send"}
      </button>
    </div>
  );
}
