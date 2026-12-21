"use client";

import { useRef, useState } from "react";
import type { ChangeEvent } from "react";
import { workflowV2 } from "@axon/shared-types";
import { FieldShell, INPUT_CLASS, PlaceholderPicker, describedBy, insertPlaceholder } from "./shared";
import type { FieldProps } from "./types";

// Text fields (spec 080, T049, R7). A templated text takes `{{path}}` placeholders; the
// placeholder picker writes them at the cursor. The `record` kind is a text too: a
// record id is either a row's id or a placeholder that resolves to one at run time.

export type TextFieldProps = FieldProps & { multiline: boolean };

const LIST_HINT = "One per line.";

/** The paths the placeholder picker offers: the trigger's, the steps before this one, and the common ones. */
function pickerPaths(placeholders: readonly string[] | undefined): string[] {
  return [...(placeholders ?? []), ...workflowV2.COMMON_PLACEHOLDER_PATHS];
}

export function TextField(props: TextFieldProps) {
  if (props.shape.type === "stringList") return <ListTextField {...props} />;
  return <TextControl {...props} />;
}

function TextControl({ id, field, value, problem, onChange, placeholders, multiline }: TextFieldProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const text = typeof value === "string" ? value : "";
  const templated = workflowV2.isTemplatedField(field);
  const paths = pickerPaths(placeholders);

  const handle = (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange(event.target.value);
  const shared = {
    id,
    value: text,
    onChange: handle,
    "aria-required": field.required,
    "aria-invalid": problem !== undefined,
    "aria-describedby": describedBy(id, { problem }),
    className: INPUT_CLASS,
  };

  return (
    <FieldShell id={id} field={field} problem={problem}>
      {multiline ? <textarea ref={areaRef} rows={4} {...shared} /> : <input ref={inputRef} type="text" {...shared} />}
      {templated && (
        <PlaceholderPicker
          fieldLabel={field.label}
          paths={paths}
          onPick={(path) => insertPlaceholder(multiline ? areaRef.current : inputRef.current, text, path, onChange)}
        />
      )}
    </FieldShell>
  );
}

/** A list of texts, one per line (for example the answer paths of a web request). */
function ListTextField({ id, field, value, problem, onChange }: TextFieldProps) {
  // The draft keeps a blank line the user is typing; the list it stands for is what is saved.
  const [draft, setDraft] = useState(() => (Array.isArray(value) ? value.join("\n") : ""));
  return (
    <FieldShell id={id} field={field} problem={problem} hint={LIST_HINT}>
      <textarea
        id={id}
        rows={3}
        value={draft}
        aria-required={field.required}
        aria-invalid={problem !== undefined}
        aria-describedby={describedBy(id, { hint: LIST_HINT, problem })}
        onChange={(event) => {
          setDraft(event.target.value);
          onChange(linesOf(event.target.value));
        }}
        className={INPUT_CLASS}
      />
    </FieldShell>
  );
}

function linesOf(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}
