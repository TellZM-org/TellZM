"use client";

import { useRef, useState } from "react";
import { workflowV2 } from "@axon/shared-types";
import { FieldShell, INPUT_CLASS, PlaceholderPicker, describedBy, insertPlaceholder } from "./shared";
import type { FieldProps } from "./types";

// The headers of a web request (spec 080, T049, ruling 13a): rows of a name and a
// value, at most 20. A header value is secret, so it is masked until "Show" is pressed.
// The API returns a saved value as SAVED_VALUE; that row shows "(saved — type to
// replace)" and keeps the saved value unless the user types.

export const MAX_HEADERS = 20;
export const SAVED_VALUE = "__unchanged__";
const SAVED_TEXT = "(saved — type to replace)";

type Header = { name: string; value: string };

function headersOf(value: unknown): Header[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown) => {
    if (typeof item !== "object" || item === null) return [];
    const name = "name" in item && typeof item.name === "string" ? item.name : "";
    const text = "value" in item && typeof item.value === "string" ? item.value : "";
    return [{ name, value: text }];
  });
}

/** The stored list: the rows with a name, trimmed. Undefined when there are none. */
function listOf(rows: readonly Header[]): Header[] | undefined {
  const named = rows
    .filter((row) => row.name.trim() !== "")
    .map((row) => ({ name: row.name.trim(), value: row.value }));
  return named.length === 0 ? undefined : named;
}

export function HeaderListField({ id, field, value, problem, onChange, placeholders }: FieldProps) {
  const [rows, setRows] = useState<Header[]>(() => headersOf(value));
  const paths = [...(placeholders ?? []), ...workflowV2.COMMON_PLACEHOLDER_PATHS];
  const full = rows.length >= MAX_HEADERS;
  const hintText = `Up to ${MAX_HEADERS} headers.`;

  const commit = (next: Header[]) => {
    setRows(next);
    onChange(listOf(next));
  };

  return (
    <FieldShell id={id} field={field} problem={problem} hint={hintText} label="none">
      <div
        id={id}
        role="group"
        aria-label={field.label}
        aria-describedby={describedBy(id, { hint: hintText, problem })}
        className="flex flex-col gap-2"
      >
        {rows.length === 0 && <p className="text-xs text-text-muted">No headers yet.</p>}
        {rows.map((row, index) => (
          <HeaderRow
            key={index}
            position={index + 1}
            row={row}
            paths={paths}
            onChange={(next) => commit(rows.map((item, at) => (at === index ? next : item)))}
            onRemove={() => commit(rows.filter((_, at) => at !== index))}
          />
        ))}
        <button
          type="button"
          disabled={full}
          onClick={() => commit([...rows, { name: "", value: "" }])}
          className="self-start rounded border border-border px-2 py-0.5 text-xs text-text-muted hover:text-text focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
        >
          Add header
        </button>
      </div>
    </FieldShell>
  );
}

function HeaderRow({
  position,
  row,
  paths,
  onChange,
  onRemove,
}: {
  position: number;
  row: Header;
  paths: readonly string[];
  onChange: (next: Header) => void;
  onRemove: () => void;
}) {
  const valueRef = useRef<HTMLInputElement>(null);
  const [shown, setShown] = useState(false);
  const saved = row.value === SAVED_VALUE;
  // A saved value is not shown: the field starts empty, and typing replaces the saved value.
  const text = saved ? "" : row.value;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <input
        type="text"
        value={row.name}
        aria-label={`Header name ${position}`}
        placeholder="Name"
        onChange={(event) => onChange({ ...row, name: event.target.value })}
        className={`${INPUT_CLASS} sm:w-40`}
      />
      <div className="flex min-w-[10rem] flex-1 flex-col gap-1">
        <div className="flex items-center gap-2">
          <input
            ref={valueRef}
            type={shown ? "text" : "password"}
            value={text}
            aria-label={`Header value ${position}`}
            placeholder={saved ? SAVED_TEXT : "Value"}
            autoComplete="off"
            onChange={(event) => onChange({ ...row, value: event.target.value })}
            className={`${INPUT_CLASS} flex-1`}
          />
          <button
            type="button"
            aria-label={`${shown ? "Hide" : "Show"} header value ${position}`}
            aria-pressed={shown}
            onClick={() => setShown((current) => !current)}
            className="rounded border border-border px-2 py-0.5 text-xs text-text-muted hover:text-text focus-visible:ring-2 focus-visible:ring-accent"
          >
            {shown ? "Hide" : "Show"}
          </button>
        </div>
        {saved && <span className="text-[11px] text-text-muted">{SAVED_TEXT}</span>}
      </div>
      <PlaceholderPicker
        fieldLabel={`header value ${position}`}
        paths={paths}
        onPick={(path) => insertPlaceholder(valueRef.current, text, path, (next) => onChange({ ...row, value: next }))}
      />
      <button
        type="button"
        aria-label={`Remove header ${position}`}
        onClick={onRemove}
        className="rounded border border-border px-2 py-0.5 text-xs text-text-muted hover:text-text focus-visible:ring-2 focus-visible:ring-accent"
      >
        Remove
      </button>
    </div>
  );
}
