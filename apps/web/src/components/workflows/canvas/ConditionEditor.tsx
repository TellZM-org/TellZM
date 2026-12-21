"use client";

import { useEffect, useRef, useState } from "react";
import { workflowV2 } from "@axon/shared-types";
import { Trash2 } from "lucide-react";
import { Combobox } from "../../ui/Combobox";
import type { ComboboxOption } from "../../ui/Combobox";
import { PICKER_ADAPTERS } from "../settings/pickers";
import { ChoiceValuePicker, choiceSourceOf } from "./ChoiceValuePicker";
import { newId } from "./model";

// A group of conditions (spec 080, T050, R7): rows of field, operator and value, an all/any
// toggle, and nested groups up to the catalogue's depth. The operators follow the field's
// kind (conditions.ts), and the value input follows the operator.

type Condition = workflowV2.Condition;
type ConditionGroup = workflowV2.ConditionGroup;
type ConditionOperator = workflowV2.ConditionOperator;
type ConditionFieldKind = workflowV2.ConditionFieldKind;
type ConditionValue = workflowV2.ConditionValue;
type ConditionFieldDescriptor = workflowV2.ConditionFieldDescriptor;

export type ConditionEditorProps = {
  group: ConditionGroup;
  onChange: (group: ConditionGroup) => void;
  /** The fields this trigger offers for conditions. */
  fields: ConditionFieldDescriptor[];
  label: string;
  readOnly?: boolean;
  /**
   * Problems by condition field path (`task.status`): the server reports a condition's refusal
   * under its field, and the canvas passes the node's field problems in this shape.
   */
  problems?: Record<string, string>;
  /** Removes this group from its parent (nested groups only). */
  onRemove?: () => void;
  /** 1 for the top group. Nesting stops at the catalogue's depth. */
  depth?: number;
  /** The workspace whose members a person value picks from. */
  workspaceId?: string;
  /** The project the rule's conditions name (the first `project is` in the tree). Sections and statuses follow it. Set by the top group; nested groups receive it. */
  projectId?: string;
};

const OPERATOR_LABELS: Record<ConditionOperator, string> = {
  equals: "equals",
  not_equals: "does not equal",
  contains: "contains",
  not_contains: "does not contain",
  starts_with: "starts with",
  ends_with: "ends with",
  matches_pattern: "matches pattern",
  greater_than: "is greater than",
  less_than: "is less than",
  between: "is between",
  on: "is on",
  before: "is before",
  after: "is after",
  within_next_days: "is within the next days",
  within_last_days: "is within the last days",
  is: "is",
  is_not: "is not",
  is_one_of: "is one of",
  is_not_one_of: "is not one of",
  contains_any: "contains any of",
  contains_all: "contains all of",
  is_triggering_person: "is the person who triggered it",
  is_true: "is true",
  is_false: "is false",
  includes: "includes",
  is_empty: "is empty",
  is_not_empty: "is not empty",
};

const KIND_LABELS: Record<ConditionFieldKind, string> = {
  text: "Text",
  number: "Number",
  date: "Date",
  datetime: "Date and time",
  choice: "Choice",
  list: "List",
  person: "Person",
  people: "People",
  boolean: "Yes or no",
  changed: "Changed value",
};

/** The shape of the value an operator takes, for one field kind. */
export type ValueShape ="none" | "text" | "pattern" | "number" | "numberRange" | "day" | "dayRange" | "days" | "list";

/** The value shape an operator takes for a field kind. Exported so a test can pin it to the catalogue. */
export function shapeOf(kind: ConditionFieldKind, op: ConditionOperator): ValueShape {
  if (workflowV2.NO_VALUE_OPERATORS.includes(op)) return "none";
  switch (kind) {
    case "text":
      return op === "matches_pattern" ? "pattern" : "text";
    case "number":
      return op === "between" ? "numberRange" : "number";
    case "date":
    case "datetime":
      if (op === "between") return "dayRange";
      return op === "within_next_days" || op === "within_last_days" ? "days" : "day";
    case "choice":
    case "person":
      return op === "is_one_of" || op === "is_not_one_of" ? "list" : "text";
    case "list":
    case "people":
    case "changed":
      return op === "contains_any" || op === "contains_all" ? "list" : "text";
    case "boolean":
      return "none";
  }
}

/** The value an operator starts with, when the value before it had another shape. */
function defaultValue(shape: ValueShape): ConditionValue {
  switch (shape) {
    case "none":
      return null;
    case "number":
    case "days":
      return 0;
    case "numberRange":
      return [0, 0];
    case "dayRange":
      return ["", ""];
    case "list":
      return [];
    case "text":
    case "pattern":
    case "day":
      return "";
  }
}

function kindOf(fields: ConditionFieldDescriptor[], path: string): ConditionFieldKind {
  return fields.find((field) => field.path === path)?.kind ?? "text";
}

function isCondition(item: Condition | ConditionGroup): item is Condition {
  return "op" in item;
}

function firstFieldOf(fields: ConditionFieldDescriptor[]): ConditionFieldDescriptor | undefined {
  return fields[0];
}

/**
 * The project a rule's conditions name: the first `project is <id>` found in the tree. A
 * section or status condition offers the choices of that project (UI-D1).
 */
function projectIdIn(group: ConditionGroup): string | undefined {
  for (const item of group.items) {
    if (isCondition(item)) {
      const value = item.value;
      if (choiceSourceOf(item.field) === "project" && item.op === "is" && typeof value === "string" && value !== "") {
        return value;
      }
    } else {
      const nested = projectIdIn(item);
      if (nested !== undefined) return nested;
    }
  }
  return undefined;
}

function newCondition(fields: ConditionFieldDescriptor[]): Condition {
  const field = firstFieldOf(fields);
  const kind = field?.kind ?? "text";
  const op = operatorsFor(kind)[0] ?? "equals";
  return { id: newId(), field: field?.path ?? "", op, value: defaultValue(shapeOf(kind, op)) };
}

function operatorsFor(kind: ConditionFieldKind): readonly ConditionOperator[] {
  return workflowV2.OPERATORS_BY_KIND[kind];
}

function isOperator(value: string): value is ConditionOperator {
  return (workflowV2.CONDITION_OPERATORS as readonly string[]).includes(value);
}

function asText(value: ConditionValue | undefined): string {
  if (typeof value === "string") return value;
  if (typeof value === "number") return String(value);
  return "";
}

const INPUT_CLASS =
  "w-full rounded-md border border-border bg-bg px-2 py-1 text-sm text-text outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50";

/**
 * A person value: one member (`is`), or several (`is one of`), picked from the workspace's
 * members through the same adapter the settings forms use.
 */
function PersonValue({
  shape,
  value,
  onChange,
  disabled,
  workspaceId,
}: {
  shape: "text" | "list";
  value: ConditionValue;
  onChange: (next: ConditionValue) => void;
  disabled: boolean;
  workspaceId: string | undefined;
}) {
  const members = PICKER_ADAPTERS.member.useOptions({ workspaceId, scope: undefined });
  if (shape === "list") {
    const chosen = Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
    return (
      <Combobox
        label="People"
        multiple
        value={chosen}
        options={members.options}
        disabled={disabled}
        onChange={(next) => onChange(next)}
      />
    );
  }
  return (
    <Combobox
      label="Person"
      value={typeof value === "string" ? value : null}
      options={members.options}
      disabled={disabled}
      clearable
      onChange={(next) => onChange(next)}
    />
  );
}

function ValueInput({
  field,
  kind,
  shape,
  value,
  onChange,
  disabled,
  workspaceId,
  projectId,
}: {
  field: string;
  kind: ConditionFieldKind;
  shape: ValueShape;
  value: ConditionValue;
  onChange: (next: ConditionValue) => void;
  disabled: boolean;
  workspaceId: string | undefined;
  projectId: string | undefined;
}) {
  const pair = Array.isArray(value) ? value : [];
  const [listDraft, setListDraft] = useState(() => (Array.isArray(value) ? value.join(", ") : ""));

  if (kind === "person" && (shape === "text" || shape === "list")) {
    return <PersonValue shape={shape} value={value} onChange={onChange} disabled={disabled} workspaceId={workspaceId} />;
  }

  const source = kind === "choice" ? choiceSourceOf(field) : undefined;
  if (source !== undefined && (shape === "text" || shape === "list")) {
    return (
      <ChoiceValuePicker
        source={source}
        shape={shape}
        value={value}
        onChange={onChange}
        disabled={disabled}
        workspaceId={workspaceId}
        projectId={projectId}
      />
    );
  }

  switch (shape) {
    case "none":
      return <p className="text-xs text-text-muted">No value needed</p>;
    case "text":
    case "pattern":
      return (
        <input
          aria-label="Value"
          type="text"
          value={asText(value)}
          placeholder={shape === "pattern" ? "Use * for any text and ? for one character" : undefined}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
          className={INPUT_CLASS}
        />
      );
    case "number":
    case "days":
      return (
        <input
          aria-label={shape === "days" ? "Days" : "Value"}
          type="number"
          min={shape === "days" ? 0 : undefined}
          value={asText(value)}
          disabled={disabled}
          onChange={(event) => {
            // A cleared box stores null, not 0: the server then reports the missing value.
            const text = event.target.value;
            if (text.trim() === "") {
              onChange(null);
              return;
            }
            const number = Number(text);
            onChange(Number.isFinite(number) ? number : text);
          }}
          className={INPUT_CLASS}
        />
      );
    case "numberRange":
      return (
        <div className="grid grid-cols-2 gap-2">
          {(["From", "To"] as const).map((name, index) => (
            <input
              key={name}
              aria-label={name}
              type="number"
              value={asText(pair[index])}
              disabled={disabled}
              onChange={(event) => {
                // A range slot cannot hold null, so a cleared slot stores "", which the server rejects.
                const next: (string | number)[] = [pair[0] ?? "", pair[1] ?? ""];
                const text = event.target.value;
                const number = Number(text);
                next[index] = text.trim() !== "" && Number.isFinite(number) ? number : text;
                onChange(next);
              }}
              className={INPUT_CLASS}
            />
          ))}
        </div>
      );
    case "day":
      return (
        <input
          aria-label="Value"
          type="date"
          value={asText(value)}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
          className={INPUT_CLASS}
        />
      );
    case "dayRange":
      return (
        <div className="grid grid-cols-2 gap-2">
          {(["From", "To"] as const).map((name, index) => (
            <input
              key={name}
              aria-label={name}
              type="date"
              value={asText(pair[index])}
              disabled={disabled}
              onChange={(event) => {
                const next = [asText(pair[0]), asText(pair[1])];
                next[index] = event.target.value;
                onChange(next);
              }}
              className={INPUT_CLASS}
            />
          ))}
        </div>
      );
    case "list":
      return (
        <input
          aria-label="Values"
          type="text"
          value={listDraft}
          placeholder="Separate values with commas"
          disabled={disabled}
          onChange={(event) => {
            setListDraft(event.target.value);
            onChange(
              event.target.value
                .split(",")
                .map((item) => item.trim())
                .filter((item) => item !== ""),
            );
          }}
          className={INPUT_CLASS}
        />
      );
  }
}

function ConditionRow({
  condition,
  fields,
  index,
  readOnly,
  problem,
  workspaceId,
  projectId,
  autoFocus,
  onChange,
  onRemove,
}: {
  condition: Condition;
  fields: ConditionFieldDescriptor[];
  index: number;
  readOnly: boolean;
  problem: string | undefined;
  workspaceId: string | undefined;
  projectId: string | undefined;
  /** Moves the focus to this row's field when it turns true: a condition just added (UI-D10b). */
  autoFocus: boolean;
  onChange: (next: Condition) => void;
  onRemove: () => void;
}) {
  const kind = kindOf(fields, condition.field);
  const operators = operatorsFor(kind);
  const fieldOptions: ComboboxOption[] = fields.map((field) => ({
    value: field.path,
    label: field.label,
    sub: KIND_LABELS[field.kind],
  }));
  const operatorOptions: ComboboxOption[] = operators.map((op) => ({ value: op, label: OPERATOR_LABELS[op] }));
  const fieldWrap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!autoFocus) return;
    fieldWrap.current?.querySelector("input")?.focus();
  }, [autoFocus]);

  return (
    <div className="flex flex-col gap-2 rounded-md border border-border bg-bg p-2">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1" ref={fieldWrap}>
          <Combobox
            label={`Condition ${index} field`}
            value={condition.field === "" ? null : condition.field}
            options={fieldOptions}
            placeholder="Choose a field"
            disabled={readOnly}
            emptyText="This trigger offers no fields"
            onChange={(path) => {
              if (path === null) return;
              const nextKind = kindOf(fields, path);
              const allowed = operatorsFor(nextKind);
              const op = allowed.includes(condition.op) ? condition.op : (allowed[0] ?? condition.op);
              const keep = shapeOf(kind, condition.op) === shapeOf(nextKind, op);
              onChange({ ...condition, field: path, op, value: keep ? condition.value : defaultValue(shapeOf(nextKind, op)) });
            }}
          />
        </div>
        {!readOnly && (
          <button
            type="button"
            aria-label={`Remove condition ${index}`}
            onClick={onRemove}
            className="rounded p-1 text-text-muted hover:text-danger focus-visible:ring-2 focus-visible:ring-accent"
          >
            <Trash2 size={14} />
          </button>
        )}
      </div>
      <div className="min-w-0">
        <Combobox
          label={`Condition ${index} operator`}
          value={operators.includes(condition.op) ? condition.op : null}
          options={operatorOptions}
          placeholder="Choose an operator"
          disabled={readOnly}
          onChange={(chosen) => {
            if (chosen === null || !isOperator(chosen)) return;
            const nextOp = chosen;
            const keep = shapeOf(kind, condition.op) === shapeOf(kind, nextOp);
            onChange({ ...condition, op: nextOp, value: keep ? condition.value : defaultValue(shapeOf(kind, nextOp)) });
          }}
        />
      </div>
      {/* Keyed by shape: a change of shape starts a fresh input, so a list draft never outlives its list. */}
      <ValueInput
        key={shapeOf(kind, condition.op)}
        field={condition.field}
        kind={kind}
        shape={shapeOf(kind, condition.op)}
        value={condition.value}
        disabled={readOnly}
        workspaceId={workspaceId}
        projectId={projectId}
        onChange={(value) => onChange({ ...condition, value })}
      />
      {problem && <p className="text-xs text-danger">{problem}</p>}
    </div>
  );
}

export function ConditionEditor({
  group,
  onChange,
  fields,
  label,
  readOnly = false,
  problems = {},
  onRemove,
  depth = 1,
  workspaceId,
  projectId,
}: ConditionEditorProps) {
  const setItems = (items: ConditionGroup["items"]) => onChange({ ...group, items });
  const canNest = depth < workflowV2.MAX_GROUP_DEPTH;
  // The top group reads the whole tree; a nested group keeps the project the top group found.
  const scope = projectId ?? projectIdIn(group);
  // The condition an "Add condition" just made: its row takes the focus (UI-D10b).
  const [focusId, setFocusId] = useState<string | null>(null);

  const addCondition = () => {
    const added = newCondition(fields);
    setFocusId(added.id);
    setItems([...group.items, added]);
  };

  return (
    <fieldset className="flex flex-col gap-2 rounded-md border border-border p-2">
      <legend className="px-1 text-xs font-medium text-text-muted">{label}</legend>
      <div className="flex flex-wrap items-center gap-2">
        {(["all", "any"] as const).map((match) => (
          <button
            key={match}
            type="button"
            aria-pressed={group.match === match}
            disabled={readOnly}
            onClick={() => onChange({ ...group, match })}
            className={`rounded-md px-2 py-0.5 text-xs font-medium focus-visible:ring-2 focus-visible:ring-accent ${
              group.match === match ? "bg-accent/10 text-accent" : "bg-surface-2 text-text-muted hover:text-text"
            }`}
          >
            {match === "all" ? "All" : "Any"}
          </button>
        ))}
        <span className="text-xs text-text-muted">of these must pass</span>
        {onRemove && !readOnly && (
          <button
            type="button"
            aria-label={`Remove ${label}`}
            onClick={onRemove}
            className="ml-auto rounded p-1 text-text-muted hover:text-danger focus-visible:ring-2 focus-visible:ring-accent"
          >
            <Trash2 size={14} />
          </button>
        )}
      </div>

      {group.items.length === 0 && <p className="text-xs text-text-muted">No conditions yet.</p>}

      {group.items.map((item, position) =>
        isCondition(item) ? (
          <ConditionRow
            key={item.id}
            condition={item}
            fields={fields}
            index={position + 1}
            readOnly={readOnly}
            problem={problems[item.field]}
            workspaceId={workspaceId}
            projectId={scope}
            autoFocus={item.id === focusId}
            onChange={(next) => setItems(group.items.map((other, at) => (at === position ? next : other)))}
            onRemove={() => setItems(group.items.filter((_, at) => at !== position))}
          />
        ) : (
          <ConditionEditor
            key={`group-${position}`}
            group={item}
            fields={fields}
            label={`Group ${position + 1}`}
            readOnly={readOnly}
            problems={problems}
            depth={depth + 1}
            workspaceId={workspaceId}
            projectId={scope}
            onChange={(next) => setItems(group.items.map((other, at) => (at === position ? next : other)))}
            onRemove={() => setItems(group.items.filter((_, at) => at !== position))}
          />
        ),
      )}

      {!readOnly && (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={addCondition}
            className="rounded-md border border-border px-2 py-1 text-xs text-text hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent"
          >
            Add condition
          </button>
          {canNest && (
            <button
              type="button"
              onClick={() => setItems([...group.items, { match: "all", items: [] }])}
              className="rounded-md border border-border px-2 py-1 text-xs text-text hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent"
            >
              Add group
            </button>
          )}
        </div>
      )}
    </fieldset>
  );
}
