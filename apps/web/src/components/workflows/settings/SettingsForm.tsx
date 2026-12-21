"use client";

import { Fragment, useId } from "react";
import { workflowV2 } from "@axon/shared-types";
import { HeaderListField } from "./fields/HeaderListField";
import { KeyValueField } from "./fields/KeyValueField";
import { PickerField } from "./fields/PickerField";
import { RecipientField } from "./fields/RecipientField";
import { ScheduleField } from "./fields/ScheduleField";
import { TextField } from "./fields/TextField";
import { ValueField } from "./fields/ValueField";
import { ReadOnlyText, UnsupportedField } from "./fields/shared";
import type { FieldProps } from "./fields/types";
import { PICKER_ADAPTERS } from "./pickers";
import type { PickerKind } from "./pickers";
import { shapeOfKey, targetKinds } from "./schema";
import { clientProblems } from "./validate";
import { ServiceMissing } from "../../optional-services/ServiceMissing";

// The generic settings form of a trigger or an action (spec 080, T049, R1). It renders
// one input per config field, from the field descriptors, and never from a per-type
// form: a new kind needs one entry in fields.ts and one component under fields/.
//
// Changing a field clears the fields that depend on it (`dependsOn`, transitively). A
// change that leaves the value as it was calls nothing. A problem shown under a field
// is the server's when it has one, otherwise the client's.

export type SettingsFormProps = {
  definition: workflowV2.TriggerDefinition | workflowV2.ActionDefinition;
  value: Record<string, unknown>;
  onChange: (next: Record<string, unknown>) => void;
  workspaceId: string | undefined;
  /** The placeholder paths the trigger offers, plus `steps.<id>.*` of the steps before this one. */
  placeholders?: string[];
  /** Problems the server reported, by field key; a key no field has is shown with the form's problems. */
  serverErrors?: Record<string, string>;
  readOnly?: boolean;
  /** The workflow's own context: its project, which a status or a custom field follows when the definition names none. */
  context?: { projectId?: string | null };
};

function isPickerKind(kind: string): kind is PickerKind {
  return Object.keys(PICKER_ADAPTERS).includes(kind);
}

function textOf(value: unknown): string | undefined {
  return typeof value === "string" && value !== "" ? value : undefined;
}

/** Two stored values are the same: equal, or equal as JSON (an array or an object built again). */
function sameValue(left: unknown, right: unknown): boolean {
  return left === right || JSON.stringify(left) === JSON.stringify(right);
}

/** The keys that depend, directly or through others, on any of `parents`. */
function dependentsOf(fields: readonly workflowV2.FieldDescriptor[], parents: readonly string[]): string[] {
  const found = new Set<string>();
  let frontier = parents;
  while (frontier.length > 0) {
    const next = fields
      .filter((field) => field.dependsOn !== undefined && frontier.includes(field.dependsOn) && !found.has(field.key))
      .map((field) => field.key);
    for (const key of next) found.add(key);
    frontier = next;
  }
  return [...found];
}

/** The value as words, for a read-only form. */
function formatValue(value: unknown): string {
  if (value === undefined || value === null || value === "") return "Not set";
  if (typeof value === "string") return value;
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (Array.isArray(value)) return value.length === 0 ? "Not set" : value.map(formatValue).join(", ");
  if (typeof value === "object") {
    return Object.entries(value)
      .map(([key, item]) => `${key}: ${formatValue(item)}`)
      .join("; ");
  }
  return String(value);
}

export function SettingsForm({
  definition,
  value,
  onChange,
  workspaceId,
  placeholders,
  serverErrors = {},
  readOnly = false,
  context,
}: SettingsFormProps) {
  const baseId = useId();
  const fields = definition.configFields;
  const keys = new Set(fields.map((field) => field.key));
  const problems = clientProblems(definition, value, placeholders);
  const problemOf = (key: string): string | undefined => serverErrors[key] ?? problems.byKey[key];

  const setFields = (patch: Record<string, unknown>) => {
    const changed = Object.keys(patch).filter((key) => !sameValue(value[key], patch[key]));
    if (changed.length === 0) return;
    const next: Record<string, unknown> = { ...value };
    for (const key of dependentsOf(fields, changed)) delete next[key];
    Object.assign(next, patch);
    for (const key of Object.keys(next)) {
      if (next[key] === undefined) delete next[key];
    }
    onChange(next);
  };

  /** The value a picker follows: the field it depends on, or for a status or a custom field the workflow's project. */
  const scopeOf = (field: workflowV2.FieldDescriptor): string | undefined => {
    if (field.dependsOn !== undefined) return textOf(value[field.dependsOn]);
    if (field.kind === "status" || field.kind === "customField") return textOf(context?.projectId);
    return undefined;
  };

  const labelOfKey = (key: string | undefined): string | undefined =>
    key === undefined ? undefined : fields.find((item) => item.key === key)?.label;

  const scheduleFields = fields.filter((field) => field.kind === "schedule");
  const firstSchedule = scheduleFields[0];
  const formProblems = [
    ...problems.form,
    ...Object.entries(serverErrors)
      .filter(([key]) => !keys.has(key))
      .map(([, message]) => message),
  ];

  if (fields.length === 0) {
    return <p className="text-xs text-text-muted">This step has no settings.</p>;
  }

  return (
    <div className="flex flex-col gap-4">
      {definition.type === "email.send" && (
        <ServiceMissing service="mail">
          This installation sends no email yet, so this step will fail.
        </ServiceMissing>
      )}
      {fields.map((field) => {
        const rowKey = `${definition.type}.${field.key}`;

        if (field.kind === "schedule") {
          // The group renders once, at its first field.
          if (firstSchedule === undefined || field.key !== firstSchedule.key) return null;
          return (
            <Fragment key={rowKey}>
              <ScheduleField
                id={`${baseId}-schedule`}
                field={field}
                fields={scheduleFields}
                value={value}
                problem={problemOf}
                readOnly={readOnly}
                onPatch={setFields}
              />
            </Fragment>
          );
        }

        const props: FieldProps = {
          id: `${baseId}-${field.key}`,
          field,
          value: value[field.key],
          shape: shapeOfKey(definition.configSchema, field.key),
          problem: problemOf(field.key),
          onChange: (next) => setFields({ [field.key]: next }),
          readOnly,
          placeholders,
        };

        // A person or a list of people, as the schema's `{ kind }` objects: a recipient field.
        const targets =
          field.kind === "member" || field.kind === "members" ? targetKinds(definition.configSchema, field.key) : null;
        if (targets !== null) {
          return (
            <Fragment key={rowKey}>
              <RecipientField {...props} workspaceId={workspaceId} multiple={targets.multiple} kinds={targets.kinds} />
            </Fragment>
          );
        }

        // A reference field is a picker. A record id is text, since it may be a placeholder.
        if (isPickerKind(field.kind) && field.kind !== "record") {
          return (
            <Fragment key={rowKey}>
              <PickerField
                kind={field.kind}
                {...props}
                workspaceId={workspaceId}
                scope={scopeOf(field)}
                parentLabel={labelOfKey(field.dependsOn)}
              />
            </Fragment>
          );
        }

        if (readOnly) {
          return (
            <Fragment key={rowKey}>
              <ReadOnlyText field={field} text={formatValue(value[field.key])} />
            </Fragment>
          );
        }

        return <Fragment key={rowKey}>{editable(field, props)}</Fragment>;
      })}

      {formProblems.length > 0 && (
        <ul role="alert" className="flex flex-col gap-1 text-xs text-danger">
          {formProblems.map((message, index) => (
            <li key={index}>{message}</li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** The editable control of a non-picker, non-schedule field. */
function editable(field: workflowV2.FieldDescriptor, props: FieldProps) {
  switch (field.kind) {
    case "text":
    case "templateText":
    case "longTemplateText":
    case "record":
      return <TextField {...props} multiline={field.kind === "longTemplateText"} />;
    case "number":
    case "boolean":
    case "choice":
    case "dateExpression":
    case "duration":
      return <ValueField {...props} />;
    case "keyValue":
      // A list of `{ name, value }` objects is the HTTP headers; a record is a key-value field.
      if (props.shape.type === "objectList") return <HeaderListField {...props} />;
      return <KeyValueField {...props} />;
    default:
      return <UnsupportedField field={field} problem={props.problem} />;
  }
}
