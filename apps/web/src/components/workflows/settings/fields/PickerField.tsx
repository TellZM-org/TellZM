"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCompanySlug } from "../../../../hooks/useCompanySlug";
import { Combobox } from "../../../ui/Combobox";
import type { ComboboxOption } from "../../../ui/Combobox";
import { PICKER_ADAPTERS } from "../pickers";
import type { PickerKind } from "../pickers";
import { FieldShell, ReadOnlyText, UnsupportedField, labelText } from "./shared";
import type { FieldProps } from "./types";

// A field that names a workspace item (spec 080, T049, R15). The options come from
// the picker adapter for its kind, whose status says what the list is: waiting for a
// value it depends on, loading, failed, or ready. A failure is never shown as "No
// matches" (FR-041). A saved item that is no longer listed is "missing" and the user
// is asked to choose again.

/** The statuses a rule offers when it names no project (use-platform-data.ts, R14). */
const STANDARD_STATUSES: ComboboxOption[] = [
  { value: "todo", label: "To do" },
  { value: "in_progress", label: "In progress" },
  { value: "in_review", label: "In review" },
  { value: "done", label: "Done" },
  { value: "cancelled", label: "Cancelled" },
];

const LOAD_FAILED = "Could not load these choices.";
const NOTE_CLASS = "text-xs text-text-muted";

export type PickerFieldProps = FieldProps & {
  kind: PickerKind;
  workspaceId: string | undefined;
  /** The project or the value this field follows: its `dependsOn`, or the workflow's project for a status or custom field. */
  scope: string | undefined;
  /** The label of the field this one depends on, for the "Choose … first" hint. */
  parentLabel: string | undefined;
};

/** The ids a picker holds: one, or a list. A stored value of the wrong type holds nothing. */
function selectedIds(value: unknown, multiple: boolean): string[] {
  if (multiple) {
    return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
  }
  return typeof value === "string" && value !== "" ? [value] : [];
}

/** What a picker waiting for its scope asks for. */
function needsScopeText(kind: PickerKind, dependsOn: string | undefined, parentLabel: string | undefined): string {
  if (dependsOn !== undefined) return `Choose ${parentLabel ?? "the related field"} first`;
  if (kind === "customField") return "Set the workflow's project to choose a custom field";
  return "Choose a value first";
}

export function PickerField({
  kind,
  id,
  field,
  value,
  shape,
  problem,
  onChange,
  readOnly,
  workspaceId,
  scope,
  parentLabel,
}: PickerFieldProps) {
  const params = useParams<{ workspaceSlug?: string }>();
  const workspaceSlug = params?.workspaceSlug;
  const companySlug = useCompanySlug();
  // Called once per field, unconditionally: the form keys each field by its key, so this
  // hook is always the same adapter's.
  const picker = PICKER_ADAPTERS[kind].useOptions({ workspaceId, scope });

  const multiple = shape.type === "stringList";
  const selected = selectedIds(value, multiple);
  // A status with no project (none in the definition, none in the workflow) offers the standard statuses.
  const standardStatuses = kind === "status" && scope === undefined;
  const options = standardStatuses ? STANDARD_STATUSES : picker.options;
  const ready = standardStatuses || picker.status === "ready";
  // A truncated list may hold the saved item past the cap, so a missing reference is not claimed then.
  const missing =
    !standardStatuses && picker.status === "ready" && !picker.truncated
      ? selected.filter((picked) => !options.some((option) => option.value === picked))
      : [];

  if (shape.type === "object" || shape.type === "objectList") {
    return <UnsupportedField field={field} problem={problem} />;
  }

  if (readOnly) {
    const names = selected.map((picked) => options.find((option) => option.value === picked)?.label ?? picked);
    return <ReadOnlyText field={field} text={names.length === 0 ? "Not set" : names.join(", ")} />;
  }

  const label = labelText(field);
  const emptyText =
    picker.status === "needs-scope"
      ? needsScopeText(kind, field.dependsOn, parentLabel)
      : picker.status === "loading"
        ? "Loading…"
        : picker.status === "error"
          ? LOAD_FAILED
          : "No matches";

  return (
    <FieldShell id={id} field={field} problem={problem} label="none">
      {multiple ? (
        <Combobox
          label={label}
          labelVisible
          multiple
          value={selected.filter((picked) => !missing.includes(picked))}
          options={options}
          emptyText={emptyText}
          placeholder="Choose…"
          onChange={(next: string[]) => onChange(next)}
        />
      ) : (
        <Combobox
          label={label}
          labelVisible
          clearable={!field.required}
          value={selected.find((picked) => !missing.includes(picked)) ?? null}
          options={options}
          emptyText={emptyText}
          placeholder="Choose…"
          onChange={(next: string | null) => onChange(next ?? undefined)}
        />
      )}

      {standardStatuses && <p className={NOTE_CLASS}>Standard statuses: this rule does not name a project.</p>}
      {!standardStatuses && picker.status === "needs-scope" && (
        <p role="status" className={NOTE_CLASS}>
          {needsScopeText(kind, field.dependsOn, parentLabel)}
        </p>
      )}
      {!standardStatuses && picker.status === "loading" && (
        <p role="status" className={NOTE_CLASS}>
          Loading…
        </p>
      )}
      {!standardStatuses && picker.status === "error" && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-danger">
          <p>{LOAD_FAILED}</p>
          <button
            type="button"
            onClick={() => picker.refetch()}
            className="rounded border border-border px-2 py-0.5 text-text hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent"
          >
            Retry
          </button>
        </div>
      )}
      {ready && picker.truncated && <p className={NOTE_CLASS}>Only the first 1,000 are listed.</p>}
      {kind === "outboundEndpoint" &&
        ready &&
        options.length === 0 &&
        workspaceSlug && (
          <p className={NOTE_CLASS}>
            No outbound webhooks yet.{" "}
            <Link href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/integrations`} className="text-accent hover:underline">
              Make one under Integrations → Webhooks
            </Link>
            .
          </p>
        )}
      {missing.length > 0 && (
        <p className="text-xs text-danger">{`missing: ${missing.join(", ")}. Choose again.`}</p>
      )}
    </FieldShell>
  );
}
