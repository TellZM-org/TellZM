"use client";

import { workflowV2 } from "@axon/shared-types";
import { Combobox } from "../../ui/Combobox";
import type { ComboboxOption } from "../../ui/Combobox";
import { PICKER_ADAPTERS } from "../settings/pickers";
import type { PickerResult, PickerStatus } from "../settings/pickers";

// The value of a choice condition whose field names a workspace item (spec 080, UI-D1):
// a project, a section, a status or a priority. The picker offers the real choices and
// shows their labels, while the stored value stays the id or the enum (`HIGH`). A stored
// value the source no longer lists still shows, marked "not found".

type ConditionValue = workflowV2.ConditionValue;

export type ChoiceSource = "project" | "section" | "status" | "priority";

/**
 * The choice source of a condition field: `task.projectId`, `task.sectionId`, `task.status`
 * or `task.priority`, and their `before.` and `after.` forms. Any other choice field is typed.
 */
export function choiceSourceOf(path: string): ChoiceSource | undefined {
  const match = /^(?:task|before|after)\.(projectId|sectionId|status|priority)$/.exec(path);
  const key = match?.[1];
  if (key === "projectId") return "project";
  if (key === "sectionId") return "section";
  if (key === "status") return "status";
  if (key === "priority") return "priority";
  return undefined;
}

const PRIORITY_OPTIONS: ComboboxOption[] = [
  { value: "URGENT", label: "Urgent" },
  { value: "HIGH", label: "High" },
  { value: "MEDIUM", label: "Medium" },
  { value: "LOW", label: "Low" },
  { value: "NONE", label: "None" },
];

type SharedProps = {
  shape: "text" | "list";
  value: ConditionValue;
  onChange: (next: ConditionValue) => void;
  disabled: boolean;
  workspaceId: string | undefined;
  /** The project a rule's condition names. Sections and statuses follow it. */
  projectId: string | undefined;
};

/** The stored values as text: one for `is`, several for `is one of`. */
function storedValuesOf(value: ConditionValue): string[] {
  if (Array.isArray(value)) return value.map((item) => String(item));
  if (typeof value === "string") return value === "" ? [] : [value];
  if (typeof value === "number") return [String(value)];
  return [];
}

/** Adds a "not found" option for each stored value the loaded list does not hold. Nothing is added while the list loads. */
function withNotFound(options: ComboboxOption[], status: PickerStatus, stored: string[]): ComboboxOption[] {
  if (status !== "ready") return options;
  const listed = new Set(options.map((option) => option.value));
  const missing = stored
    .filter((value) => !listed.has(value))
    .map((value): ComboboxOption => ({ value, label: `${value} (not found)` }));
  return [...options, ...missing];
}

function ChoiceCombobox({
  options,
  shape,
  value,
  onChange,
  disabled,
  placeholder,
  emptyText,
}: {
  options: ComboboxOption[];
  shape: "text" | "list";
  value: ConditionValue;
  onChange: (next: ConditionValue) => void;
  disabled: boolean;
  placeholder: string | undefined;
  emptyText: string | undefined;
}) {
  const stored = storedValuesOf(value);
  if (shape === "list") {
    return (
      <Combobox
        label="Values"
        multiple
        value={stored}
        options={options}
        disabled={disabled}
        placeholder={placeholder}
        emptyText={emptyText}
        onChange={(next) => onChange(next)}
      />
    );
  }
  return (
    <Combobox
      label="Value"
      value={stored[0] ?? null}
      options={options}
      disabled={disabled}
      clearable
      placeholder={placeholder}
      emptyText={emptyText}
      onChange={(next) => onChange(next)}
    />
  );
}

/** A source that loads from the workspace: its options, its loading and error states. */
function ResultChoice({ result, ...shared }: SharedProps & { result: PickerResult }) {
  const options = withNotFound(result.options, result.status, storedValuesOf(shared.value));
  return (
    <div className="flex flex-col gap-1">
      <ChoiceCombobox
        options={options}
        shape={shared.shape}
        value={shared.value}
        onChange={shared.onChange}
        disabled={shared.disabled}
        placeholder={result.status === "needs-scope" ? "Choose a project in this rule first" : undefined}
        emptyText={result.status === "loading" ? "Loading…" : undefined}
      />
      {result.status === "error" && (
        <p className="text-xs text-danger">
          Could not load the choices.{" "}
          <button
            type="button"
            onClick={result.refetch}
            className="rounded border border-border px-2 py-0.5 text-text hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent"
          >
            Retry
          </button>
        </p>
      )}
    </div>
  );
}

// One component per source, so each calls its own adapter hook on every render.

function ProjectChoice(props: SharedProps) {
  const result = PICKER_ADAPTERS.project.useOptions({ workspaceId: props.workspaceId, scope: undefined });
  return <ResultChoice result={result} {...props} />;
}

function SectionChoice(props: SharedProps) {
  const result = PICKER_ADAPTERS.section.useOptions({ workspaceId: props.workspaceId, scope: props.projectId });
  return <ResultChoice result={result} {...props} />;
}

function StatusChoice(props: SharedProps) {
  const result = PICKER_ADAPTERS.status.useOptions({ workspaceId: props.workspaceId, scope: props.projectId });
  return <ResultChoice result={result} {...props} />;
}

function PriorityChoice({ shape, value, onChange, disabled }: SharedProps) {
  const options = withNotFound(PRIORITY_OPTIONS, "ready", storedValuesOf(value));
  return (
    <ChoiceCombobox
      options={options}
      shape={shape}
      value={value}
      onChange={onChange}
      disabled={disabled}
      placeholder={undefined}
      emptyText={undefined}
    />
  );
}

export function ChoiceValuePicker({ source, ...shared }: SharedProps & { source: ChoiceSource }) {
  switch (source) {
    case "project":
      return <ProjectChoice {...shared} />;
    case "section":
      return <SectionChoice {...shared} />;
    case "status":
      return <StatusChoice {...shared} />;
    case "priority":
      return <PriorityChoice {...shared} />;
  }
}
