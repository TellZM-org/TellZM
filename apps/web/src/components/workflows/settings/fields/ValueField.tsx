"use client";

import { useRef } from "react";
import { workflowV2 } from "@axon/shared-types";
import { Combobox } from "../../../ui/Combobox";
import {
  FieldShell,
  INPUT_CLASS,
  PlaceholderPicker,
  describedBy,
  humanize,
  insertPlaceholder,
  labelText,
  problemId,
} from "./shared";
import type { FieldProps } from "./types";

// Value fields (spec 080, T049): a number, a switch, a choice, a date expression and a
// duration. A date expression is checked live with the shared parser (a placeholder
// is checked by the placeholder check in validate.ts).

const DATE_HINT = "Examples: today, today + 7d, today - 2w, today + 1m, or a placeholder such as {{task.dueDate}}";
const DURATION_UNITS = workflowV2.WaitDurationSchema.shape.unit.options.map((unit) => ({
  value: unit,
  label: humanize(unit),
}));

export function ValueField(props: FieldProps) {
  switch (props.field.kind) {
    case "number":
      return <NumberField {...props} />;
    case "boolean":
      return <BooleanField {...props} />;
    case "choice":
      return <ChoiceField {...props} />;
    case "dateExpression":
      return <DateField {...props} />;
    case "duration":
      return <DurationField {...props} />;
    default:
      return null;
  }
}

function NumberField({ id, field, value, problem, onChange }: FieldProps) {
  return (
    <FieldShell id={id} field={field} problem={problem}>
      <input
        id={id}
        type="number"
        value={typeof value === "number" ? value : ""}
        onChange={(event) => onChange(event.target.value === "" ? undefined : Number(event.target.value))}
        aria-required={field.required}
        aria-invalid={problem !== undefined}
        aria-describedby={describedBy(id, { problem })}
        className={INPUT_CLASS}
      />
    </FieldShell>
  );
}

function BooleanField({ id, field, value, problem, onChange }: FieldProps) {
  return (
    <div className="flex flex-col gap-1" data-field={field.key}>
      <label className="flex items-center gap-2 text-sm text-text">
        <input
          id={id}
          type="checkbox"
          role="switch"
          checked={value === true}
          aria-describedby={describedBy(id, { problem })}
          onChange={(event) => onChange(event.target.checked)}
          className="h-4 w-4 accent-accent focus-visible:ring-2 focus-visible:ring-accent"
        />
        {labelText(field)}
      </label>
      {problem !== undefined && (
        <p id={problemId(id)} className="text-xs text-danger">
          {problem}
        </p>
      )}
    </div>
  );
}

function ChoiceField({ id, field, shape, value, problem, onChange }: FieldProps) {
  const text = typeof value === "string" ? value : "";

  // A choice the schema does not list (a status typed by the user, for example) is free text.
  if (shape.type !== "enum") {
    return (
      <FieldShell id={id} field={field} problem={problem}>
        <input
          id={id}
          type="text"
          value={text}
          onChange={(event) => onChange(event.target.value === "" ? undefined : event.target.value)}
          aria-required={field.required}
          aria-invalid={problem !== undefined}
          aria-describedby={describedBy(id, { problem })}
          className={INPUT_CLASS}
        />
      </FieldShell>
    );
  }

  const choices = shape.options.map((option) => ({ value: option, label: humanize(option) }));

  return (
    <FieldShell id={id} field={field} problem={problem} label="none">
      <Combobox
        label={labelText(field)}
        labelVisible
        clearable={!field.required}
        value={text === "" ? null : text}
        options={choices}
        emptyText="No choices"
        placeholder="Choose…"
        onChange={(next: string | null) => onChange(next ?? undefined)}
      />
    </FieldShell>
  );
}

function DateField({ id, field, value, problem, onChange, placeholders }: FieldProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const text = typeof value === "string" ? value : "";
  const paths = [...(placeholders ?? []), ...workflowV2.COMMON_PLACEHOLDER_PATHS];
  return (
    <FieldShell id={id} field={field} problem={problem} hint={DATE_HINT}>
      <input
        ref={inputRef}
        id={id}
        type="text"
        value={text}
        onChange={(event) => onChange(event.target.value === "" ? undefined : event.target.value)}
        aria-required={field.required}
        aria-invalid={problem !== undefined}
        aria-describedby={describedBy(id, { hint: DATE_HINT, problem })}
        className={INPUT_CLASS}
      />
      <PlaceholderPicker
        fieldLabel={field.label}
        paths={paths}
        onPick={(path) => insertPlaceholder(inputRef.current, text, path, onChange)}
      />
    </FieldShell>
  );
}

/** A duration as stored: an amount and a unit. Either may be unset until the user fills it in. */
function readDuration(value: unknown): { amount: number | undefined; unit: string | undefined } {
  if (typeof value !== "object" || value === null) return { amount: undefined, unit: undefined };
  const amount = "amount" in value && typeof value.amount === "number" ? value.amount : undefined;
  const unit = "unit" in value && typeof value.unit === "string" ? value.unit : undefined;
  return { amount, unit };
}

function DurationField({ id, field, value, problem, onChange }: FieldProps) {
  const { amount, unit } = readDuration(value);
  return (
    <FieldShell id={`${id}-amount`} field={field} problem={problem} label="none">
      <div className="flex items-center gap-2">
        <input
          id={`${id}-amount`}
          type="number"
          min={0}
          value={amount ?? ""}
          aria-label={`${labelText(field)}, amount`}
          aria-required={field.required}
          aria-invalid={problem !== undefined}
          aria-describedby={describedBy(`${id}-amount`, { problem })}
          onChange={(event) =>
            onChange({ amount: event.target.value === "" ? undefined : Number(event.target.value), unit })
          }
          className={`${INPUT_CLASS} w-28`}
        />
        <div className="min-w-[9rem] flex-1">
          <Combobox
            label={`${field.label}, unit`}
            value={unit ?? null}
            options={DURATION_UNITS}
            emptyText="No units"
            placeholder="Unit"
            onChange={(next: string | null) => {
              if (next !== null) onChange({ amount, unit: next });
            }}
          />
        </div>
      </div>
    </FieldShell>
  );
}
