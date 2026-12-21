"use client";

// 058 US 2 T019 — context that broadcasts the active Quick Search query so
// individual cell renderers can highlight matched substrings without prop
// drilling through TableGrid/ListView/CalendarView/etc.
import { createContext, useContext } from "react";

export const SearchHighlightContext = createContext<string>("");

export function useSearchQuery(): string {
  return useContext(SearchHighlightContext);
}

/** Render text with case-insensitive `<mark>` highlights for `query`. */
export function HighlightedText({
  text,
  query,
  className,
}: {
  text: string;
  query?: string;
  className?: string;
}) {
  const q = (query ?? useSearchQuery()).trim();
  if (!q || !text) return <span className={className}>{text}</span>;
  const lower = text.toLowerCase();
  const ql = q.toLowerCase();
  const parts: Array<{ text: string; match: boolean }> = [];
  let i = 0;
  while (i < text.length) {
    const idx = lower.indexOf(ql, i);
    if (idx === -1) {
      parts.push({ text: text.slice(i), match: false });
      break;
    }
    if (idx > i) parts.push({ text: text.slice(i, idx), match: false });
    parts.push({ text: text.slice(idx, idx + q.length), match: true });
    i = idx + q.length;
  }
  return (
    <span className={className}>
      {parts.map((p, k) =>
        p.match ? (
          <mark key={k} className="bg-warning/30 text-text rounded-sm px-0.5">
            {p.text}
          </mark>
        ) : (
          <span key={k}>{p.text}</span>
        ),
      )}
    </span>
  );
}
