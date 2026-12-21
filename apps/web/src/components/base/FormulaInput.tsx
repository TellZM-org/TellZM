"use client";

import { useEffect, useMemo, useRef, useState } from "react";

/**
 * Catalogue of formula functions kept in sync with
 * packages/shared-types/src/base-formula.ts. The label is what the
 * autocomplete dropdown shows; `insert` is what gets typed (always followed by
 * `(` with the caret placed between the parens).
 */
const FUNCTION_CATALOGUE: Array<{ name: string; sig: string; desc: string }> = [
  // Numeric
  { name: "SUM",     sig: "SUM(a, b, …)",        desc: "Sum of all arguments" },
  { name: "AVG",     sig: "AVG(a, b, …)",        desc: "Average of arguments" },
  { name: "AVERAGE", sig: "AVERAGE(a, b, …)",    desc: "Alias for AVG" },
  { name: "MIN",     sig: "MIN(a, b, …)",        desc: "Smallest value" },
  { name: "MAX",     sig: "MAX(a, b, …)",        desc: "Largest value" },
  { name: "ABS",     sig: "ABS(n)",              desc: "Absolute value" },
  { name: "ROUND",   sig: "ROUND(n, digits)",    desc: "Round to N digits" },
  { name: "FLOOR",   sig: "FLOOR(n)",            desc: "Round down" },
  { name: "CEILING", sig: "CEILING(n)",          desc: "Round up" },
  { name: "CEIL",    sig: "CEIL(n)",             desc: "Alias for CEILING" },
  // Logical
  { name: "IF",      sig: "IF(cond, then, else)", desc: "Conditional value" },
  { name: "AND",     sig: "AND(a, b, …)",        desc: "True if all truthy" },
  { name: "OR",      sig: "OR(a, b, …)",         desc: "True if any truthy" },
  { name: "NOT",     sig: "NOT(a)",              desc: "Logical negation" },
  // String
  { name: "CONCAT",  sig: "CONCAT(a, b, …)",     desc: "Join values as text" },
  { name: "UPPER",   sig: "UPPER(s)",            desc: "Uppercase string" },
  { name: "LOWER",   sig: "LOWER(s)",            desc: "Lowercase string" },
  { name: "LEN",     sig: "LEN(s)",              desc: "Character length" },
  { name: "LENGTH",  sig: "LENGTH(s)",           desc: "Alias for LEN" },
  { name: "TRIM",    sig: "TRIM(s)",             desc: "Strip whitespace" },
  { name: "LEFT",    sig: "LEFT(s, n)",          desc: "First n chars" },
  { name: "RIGHT",   sig: "RIGHT(s, n)",         desc: "Last n chars" },
  { name: "REPLACE", sig: "REPLACE(s, find, with)", desc: "Replace substring" },
  // Coercion
  { name: "NUMBER",  sig: "NUMBER(x)",           desc: "Cast to number" },
  { name: "TEXT",    sig: "TEXT(x)",             desc: "Cast to string" },
  { name: "BOOL",    sig: "BOOL(x)",             desc: "Cast to boolean" },
  // Date
  { name: "TODAY",   sig: "TODAY()",             desc: "Today (YYYY-MM-DD)" },
  { name: "NOW",     sig: "NOW()",               desc: "Current ISO timestamp" },
  { name: "YEAR",    sig: "YEAR(date)",          desc: "Year component" },
  { name: "MONTH",   sig: "MONTH(date)",         desc: "Month (1–12)" },
  { name: "DAY",     sig: "DAY(date)",           desc: "Day of month" },
  { name: "DAYS",    sig: "DAYS(later, earlier)", desc: "Days between two dates" },
  // Null-handling
  { name: "ISBLANK",  sig: "ISBLANK(x)",   desc: "True if null/empty" },
  { name: "ISEMPTY",  sig: "ISEMPTY(x)",   desc: "Alias for ISBLANK" },
  { name: "COALESCE", sig: "COALESCE(a, b, …)", desc: "First non-empty value" },
];

type Suggestion =
  | { kind: "fn"; label: string; sig: string; desc: string; insert: string }
  | { kind: "field"; label: string; insert: string };

type Token = { kind: "fn" | "field"; start: number; prefix: string } | null;

/**
 * Inspect the text before the caret to decide whether to show a suggestion
 * popup, and if so what to filter by.
 *
 * Rules:
 *   - If there's an unclosed `{` between caret and the previous `}` (or start),
 *     we're inside a field reference → suggest field names.
 *   - Otherwise, if the trailing run of `[A-Za-z_]` immediately before the
 *     caret has length ≥ 1, suggest functions whose name starts with that
 *     run (case-insensitive). Empty prefix shows everything when the caret is
 *     at a word boundary after `(`, `,`, or whitespace following an operator.
 */
function detectToken(text: string, caret: number): Token {
  const before = text.slice(0, caret);

  // Field-ref context: scan back for `{` not closed by a `}`.
  for (let i = before.length - 1; i >= 0; i--) {
    const ch = before[i];
    if (ch === "}") break;
    if (ch === "{") {
      return { kind: "field", start: i, prefix: before.slice(i + 1) };
    }
  }

  // Function context: trailing word chars.
  const m = /([A-Za-z_][A-Za-z0-9_]*)$/.exec(before);
  if (m && m[1] !== undefined) {
    return { kind: "fn", start: m.index, prefix: m[1] };
  }

  // After `(`, `,`, operator, or empty input — empty-prefix function list.
  const trailing = /([(,+\-*/=<>!&|]\s*)$|^\s*$/.test(before);
  if (trailing) {
    return { kind: "fn", start: before.length, prefix: "" };
  }

  return null;
}

type Props = {
  value: string;
  onChange: (v: string) => void;
  fields: Array<{ id: string; name: string; type?: string }>;
  placeholder?: string;
  className?: string;
  autoFocus?: boolean;
  /** Fired on Enter when the suggestion popup is NOT open. */
  onSubmit?: () => void;
};

export function FormulaInput({
  value,
  onChange,
  fields,
  placeholder,
  className,
  autoFocus,
  onSubmit,
}: Props) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [caret, setCaret] = useState<number>(value.length);
  const [open, setOpen] = useState(false);
  const [activeIdx, setActiveIdx] = useState(0);

  // Recompute the current token whenever value or caret changes.
  const token = useMemo(() => detectToken(value, caret), [value, caret]);

  const suggestions = useMemo<Suggestion[]>(() => {
    if (!token) return [];
    const prefix = token.prefix.toLowerCase();
    if (token.kind === "fn") {
      return FUNCTION_CATALOGUE.filter((f) => f.name.toLowerCase().startsWith(prefix)).map(
        (f) => ({
          kind: "fn",
          label: f.name,
          sig: f.sig,
          desc: f.desc,
          // Functions get their opening paren; caret lands inside parens after insert.
          insert: `${f.name}(`,
        }),
      );
    }
    return fields
      .filter((f) => f.name.toLowerCase().includes(prefix))
      .slice(0, 50)
      .map((f) => ({ kind: "field", label: f.name, insert: f.name }));
  }, [token, fields]);

  // Keep the popup open whenever we have suggestions; close otherwise.
  useEffect(() => {
    setOpen(suggestions.length > 0);
    setActiveIdx(0);
  }, [suggestions]);

  function applySuggestion(s: Suggestion) {
    if (!token || !inputRef.current) return;
    const before = value.slice(0, token.start);
    const after = value.slice(caret);
    // For field suggestions, the token started at the `{` index — we need to
    // insert AFTER the brace so the result reads `{Field Name}…`.
    let next: string;
    let newCaret: number;
    if (token.kind === "field") {
      // Replace the partial inside the braces with the field name + closing `}`.
      // Find or insert closing `}`.
      const afterStartsWithBrace = after.startsWith("}");
      const closing = afterStartsWithBrace ? "" : "}";
      next = `${before}{${s.insert}${closing}${after}`;
      newCaret = before.length + 1 + s.insert.length + closing.length;
    } else {
      // Function insert ends with `(`; place caret inside the parens.
      next = `${before}${s.insert}${after}`;
      newCaret = before.length + s.insert.length;
    }
    onChange(next);
    setCaret(newCaret);
    // Defer caret restore until after React commits the new value.
    requestAnimationFrame(() => {
      const el = inputRef.current;
      if (el) {
        el.focus();
        el.setSelectionRange(newCaret, newCaret);
      }
    });
  }

  function handleKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (open && suggestions.length > 0) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setActiveIdx((i) => (i + 1) % suggestions.length);
        return;
      }
      if (e.key === "ArrowUp") {
        e.preventDefault();
        setActiveIdx((i) => (i - 1 + suggestions.length) % suggestions.length);
        return;
      }
      if (e.key === "Enter" || e.key === "Tab") {
        const pick = suggestions[activeIdx];
        if (pick) {
          e.preventDefault();
          applySuggestion(pick);
          return;
        }
      }
      if (e.key === "Escape") {
        e.preventDefault();
        setOpen(false);
        return;
      }
    } else if (e.key === "Enter") {
      onSubmit?.();
    }
  }

  function syncCaret() {
    const el = inputRef.current;
    if (el) setCaret(el.selectionStart ?? value.length);
  }

  return (
    <div className="relative">
      <input
        ref={inputRef}
        type="text"
        value={value}
        autoFocus={autoFocus}
        placeholder={placeholder}
        onChange={(e) => {
          onChange(e.target.value);
          syncCaret();
        }}
        onKeyDown={handleKey}
        onKeyUp={syncCaret}
        onClick={syncCaret}
        onBlur={() => {
          // Slight delay so a mouse-click on a suggestion still fires.
          setTimeout(() => setOpen(false), 120);
        }}
        className={className ?? "w-[260px] bg-bg border border-border px-2 py-1 text-xs rounded font-mono"}
      />
      {open && suggestions.length > 0 && (
        <div
          className="absolute left-0 top-full mt-1 z-50 bg-surface border border-border rounded-md shadow-lg w-[280px] max-h-[240px] overflow-auto py-1 text-xs"
          // Keep popup from stealing focus on click — the input handles selection commit.
          onMouseDown={(e) => e.preventDefault()}
        >
          <div className="px-2 py-1 text-[10px] uppercase tracking-wider text-text-muted">
            {token?.kind === "field" ? "Insert field reference" : "Insert function"}
          </div>
          {suggestions.map((s, i) => (
            <button
              key={`${s.kind}-${s.label}-${i}`}
              type="button"
              onClick={() => applySuggestion(s)}
              onMouseEnter={() => setActiveIdx(i)}
              className={`w-full text-left px-2 py-1.5 flex items-baseline gap-2 ${
                i === activeIdx ? "bg-surface-2" : "hover:bg-surface-2/60"
              }`}
            >
              {s.kind === "fn" ? (
                <>
                  <span className="font-mono text-accent text-[11px]">{s.sig}</span>
                  <span className="text-text-muted text-[10px] truncate">{s.desc}</span>
                </>
              ) : (
                <>
                  <span className="font-mono text-[11px] text-text">{`{${s.label}}`}</span>
                  <span className="text-text-muted text-[10px]">field</span>
                </>
              )}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
