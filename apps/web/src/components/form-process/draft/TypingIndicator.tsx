"use client";

/**
 * TypingIndicator — small badge "X is typing…" shown next to a co-edited field.
 *
 * Phase 8 (US4). Pure presentational; the parent decides when to render based
 * on its `typingByField` map keyed by `${stageRef}:${fieldKey}`.
 */

type Props = {
  name: string | null;
};

export function TypingIndicator({ name }: Props) {
  return (
    <span className="typing-indicator">
      <span className="typing-indicator-dots">
        <span className="typing-indicator-dot" />
        <span className="typing-indicator-dot" />
        <span className="typing-indicator-dot" />
      </span>
      {name ?? "Someone"} is typing
    </span>
  );
}
