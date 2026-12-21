"use client";

import { useEffect, useRef, useState } from "react";
import type { KeyboardEvent, ReactNode } from "react";
import { workflowV2 } from "@axon/shared-types";
import { Combobox } from "../../../ui/Combobox";

// Parts every field kind shares: the label and problem text, the placeholder
// picker, and the notes for fields this form cannot edit (spec 080, T049).

export const INPUT_CLASS =
  "w-full rounded-md border border-border bg-bg px-2 py-1.5 text-sm text-text placeholder:text-text-muted outline-none focus:ring-2 focus:ring-accent disabled:opacity-50";

const LABEL_CLASS = "text-xs font-medium text-text-muted";
const HINT_CLASS = "text-[11px] text-text-muted";
const PROBLEM_CLASS = "text-xs text-danger";

/** The visible and accessible label. A required field says so in its name, so a screen reader announces it. */
export function labelText(field: workflowV2.FieldDescriptor): string {
  return field.required ? `${field.label} (required)` : field.label;
}

export function problemId(id: string): string {
  return `${id}-problem`;
}

/** The ids a control is described by: its hint and its problem text, when either is shown. */
export function describedBy(id: string, parts: { hint?: string; problem?: string }): string | undefined {
  const ids = [parts.hint !== undefined ? `${id}-hint` : null, parts.problem !== undefined ? problemId(id) : null];
  const joined = ids.filter((item): item is string => item !== null).join(" ");
  return joined === "" ? undefined : joined;
}

/** Turns a snake_case or upper-case stored value into words for a choice list. */
export function humanize(value: string): string {
  const spaced = value.replace(/_/g, " ").toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/**
 * The frame of one field: its label (tied to the control by `htmlFor` when `label`
 * is "for"; left to the control when "none"), a hint, and the problem text.
 */
export function FieldShell({
  id,
  field,
  problem,
  hint,
  label = "for",
  children,
}: {
  id: string;
  field: workflowV2.FieldDescriptor;
  problem: string | undefined;
  hint?: string;
  label?: "for" | "none";
  children: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1" data-field={field.key}>
      {label === "for" && (
        <label htmlFor={id} className={LABEL_CLASS}>
          {labelText(field)}
        </label>
      )}
      {children}
      {hint !== undefined && (
        <p id={`${id}-hint`} className={HINT_CLASS}>
          {hint}
        </p>
      )}
      {problem !== undefined && (
        <p id={problemId(id)} className={PROBLEM_CLASS}>
          {problem}
        </p>
      )}
    </div>
  );
}

/** A field in read-only mode: its label and its value as text. */
export function ReadOnlyText({ field, text }: { field: workflowV2.FieldDescriptor; text: string }) {
  return (
    <div className="flex flex-col gap-1" data-field={field.key}>
      <span className={LABEL_CLASS}>{labelText(field)}</span>
      <p className="text-sm text-text">{text}</p>
    </div>
  );
}

/** A field this form cannot edit yet. The stored value is left alone; the note says so. */
export function UnsupportedField({ field, problem }: { field: workflowV2.FieldDescriptor; problem: string | undefined }) {
  return (
    <div className="flex flex-col gap-1" data-field={field.key}>
      <span className={LABEL_CLASS}>{labelText(field)}</span>
      <p role="note" className={HINT_CLASS}>
        This setting cannot be edited in this form yet. Its saved value is kept.
      </p>
      {problem !== undefined && <p className={PROBLEM_CLASS}>{problem}</p>}
    </div>
  );
}

/**
 * Writes `{{path}}` into a text at the cursor. The text is what the field holds;
 * the caret goes straight after the inserted placeholder once the value is written.
 */
export function insertPlaceholder(
  element: HTMLInputElement | HTMLTextAreaElement | null,
  current: string,
  path: string,
  onChange: (next: string) => void,
): void {
  const token = `{{${path}}}`;
  const start = element?.selectionStart ?? current.length;
  const end = element?.selectionEnd ?? start;
  onChange(`${current.slice(0, start)}${token}${current.slice(end)}`);
  const caret = start + token.length;
  // After the new value is rendered, so the caret lands after the token.
  setTimeout(() => {
    element?.focus();
    element?.setSelectionRange(caret, caret);
  }, 0);
}

/** Moves the focus to the first input in its children when it mounts; the picker opens with the search box focused. */
function FocusOnMount({
  children,
  onKeyDown,
}: {
  children: ReactNode;
  onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    ref.current?.querySelector("input")?.focus();
  }, []);
  return (
    <div ref={ref} onKeyDown={onKeyDown}>
      {children}
    </div>
  );
}

/**
 * A button that opens a searchable list of placeholders. Choosing one calls
 * `onPick` with the path; Escape closes the list and returns to the button.
 */
export function PlaceholderPicker({
  fieldLabel,
  paths,
  onPick,
}: {
  fieldLabel: string;
  paths: readonly string[];
  onPick: (path: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);

  if (!open) {
    return (
      <button
        ref={buttonRef}
        type="button"
        aria-label={`Insert placeholder into ${fieldLabel}`}
        aria-expanded={false}
        onClick={() => setOpen(true)}
        className="self-start rounded border border-border px-2 py-0.5 text-xs text-text-muted hover:text-text focus-visible:ring-2 focus-visible:ring-accent"
      >
        Insert placeholder
      </button>
    );
  }

  return (
    <FocusOnMount
      onKeyDown={(event) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        setOpen(false);
        setTimeout(() => buttonRef.current?.focus(), 0);
      }}
    >
      <Combobox
        label={`Placeholder for ${fieldLabel}`}
        options={paths.map((path) => ({ value: path, label: `{{${path}}}` }))}
        value={null}
        placeholder="Search placeholders"
        emptyText="No placeholders"
        onChange={(path: string | null) => {
          setOpen(false);
          if (path !== null) onPick(path);
        }}
      />
    </FocusOnMount>
  );
}
