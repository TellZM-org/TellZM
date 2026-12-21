"use client";

import { useRef, useState } from "react";
import { workflowV2 } from "@axon/shared-types";
import { FieldShell, INPUT_CLASS, PlaceholderPicker, describedBy, insertPlaceholder, labelText } from "./shared";
import type { FieldProps } from "./types";

// A key-value field (spec 080, T049): rows of a key and a value, for a record of text
// values (the starting values of a process, the values of a table row). Values of a
// templated field take placeholders, written at the cursor of the value that has the focus.

type Row = { key: string; value: string };

function rowsOf(value: unknown): Row[] {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return [];
  return Object.entries(value).map(([key, item]) => ({ key, value: typeof item === "string" ? item : String(item) }));
}

/** The record the rows stand for: the rows with a key, the last of a repeated key winning. Undefined when none. */
function recordOf(rows: readonly Row[]): Record<string, string> | undefined {
  const named = rows.filter((row) => row.key.trim() !== "");
  if (named.length === 0) return undefined;
  return Object.fromEntries(named.map((row) => [row.key.trim(), row.value] as const));
}

export function KeyValueField({ id, field, value, problem, onChange, placeholders }: FieldProps) {
  // The rows are kept here, so a row with no key yet can exist without being saved.
  // Rows are keyed by position: they hold only what the inputs show, so that is safe.
  const [rows, setRows] = useState<Row[]>(() => rowsOf(value));
  const templated = workflowV2.isTemplatedField(field);
  const paths = [...(placeholders ?? []), ...workflowV2.COMMON_PLACEHOLDER_PATHS];

  const keys = rows.map((row) => row.key.trim()).filter((key) => key !== "");
  const repeated = keys.find((key, index) => keys.indexOf(key) !== index);
  const shownProblem = problem ?? (repeated === undefined ? undefined : `The key "${repeated}" is used more than once`);

  const commit = (next: Row[]) => {
    setRows(next);
    onChange(recordOf(next));
  };

  const label = labelText(field);

  return (
    <FieldShell id={id} field={field} problem={shownProblem} label="none">
      <div id={id} role="group" aria-label={label} aria-describedby={describedBy(id, { problem: shownProblem })} className="flex flex-col gap-2">
        {rows.length === 0 && <p className="text-xs text-text-muted">No rows yet.</p>}
        {rows.map((row, index) => (
          <KeyValueRow
            key={index}
            label={field.label}
            index={index}
            row={row}
            templated={templated}
            paths={paths}
            onChange={(next) => commit(rows.map((item, position) => (position === index ? next : item)))}
            onRemove={() => commit(rows.filter((_, position) => position !== index))}
          />
        ))}
        <button
          type="button"
          onClick={() => commit([...rows, { key: "", value: "" }])}
          className="self-start rounded border border-border px-2 py-0.5 text-xs text-text-muted hover:text-text focus-visible:ring-2 focus-visible:ring-accent"
        >
          Add row
        </button>
      </div>
    </FieldShell>
  );
}

function KeyValueRow({
  label,
  index,
  row,
  templated,
  paths,
  onChange,
  onRemove,
}: {
  label: string;
  index: number;
  row: Row;
  templated: boolean;
  paths: readonly string[];
  onChange: (next: Row) => void;
  onRemove: () => void;
}) {
  const valueRef = useRef<HTMLInputElement>(null);
  const position = index + 1;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <input
        type="text"
        value={row.key}
        aria-label={`${label} key ${position}`}
        placeholder="Key"
        onChange={(event) => onChange({ ...row, key: event.target.value })}
        className={`${INPUT_CLASS} sm:w-40`}
      />
      <input
        ref={valueRef}
        type="text"
        value={row.value}
        aria-label={`${label} value ${position}`}
        placeholder="Value"
        onChange={(event) => onChange({ ...row, value: event.target.value })}
        className={`${INPUT_CLASS} min-w-[8rem] flex-1`}
      />
      {templated && (
        <PlaceholderPicker
          fieldLabel={`${label} value ${position}`}
          paths={paths}
          onPick={(path) =>
            insertPlaceholder(valueRef.current, row.value, path, (next) => onChange({ ...row, value: next }))
          }
        />
      )}
      <button
        type="button"
        aria-label={`Remove ${label} row ${position}`}
        onClick={onRemove}
        className="rounded border border-border px-2 py-0.5 text-xs text-text-muted hover:text-text focus-visible:ring-2 focus-visible:ring-accent"
      >
        Remove
      </button>
    </div>
  );
}
