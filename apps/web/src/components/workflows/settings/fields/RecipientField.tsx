"use client";

import { Combobox } from "../../../ui/Combobox";
import type { ComboboxOption } from "../../../ui/Combobox";
import { PICKER_ADAPTERS } from "../pickers";
import { FieldShell, ReadOnlyText, labelText } from "./shared";
import type { FieldProps } from "./types";

// Assignees and recipients (spec 080, T049, ruling 13a). The schema stores an object
// per choice: `{ kind: "creator" }`, `{ kind: "user", userId }` and so on. The options
// are the fixed kinds the key's schema allows, then the active members. An option's
// value is a string: "kind:<kind>" or "user:<id>"; it is turned back into the object
// on every change, so the stored shape never changes.

const FIXED_OPTIONS: Record<string, ComboboxOption> = {
  assignee: { value: "kind:assignee", label: "Assignee" },
  creator: { value: "kind:creator", label: "Creator" },
  triggering_person: { value: "kind:triggering_person", label: "The person who made the change" },
  unassigned: { value: "kind:unassigned", label: "Unassigned" },
};

const LOAD_FAILED = "Could not load the members.";

export type RecipientFieldProps = FieldProps & {
  workspaceId: string | undefined;
  /** True for a list of targets (a recipient list); false for one target. */
  multiple: boolean;
  /** The `kind` values the schema allows for this key, in the schema's order. */
  kinds: string[];
};

/** A stored target as an option value. Undefined for a value that is not a target. */
function encode(target: unknown): string | undefined {
  if (typeof target !== "object" || target === null || !("kind" in target)) return undefined;
  const kind = target.kind;
  if (typeof kind !== "string") return undefined;
  if (kind !== "user") return `kind:${kind}`;
  if (!("userId" in target) || typeof target.userId !== "string") return undefined;
  return `user:${target.userId}`;
}

/** An option value back as the stored target. */
function decode(option: string): Record<string, string> {
  if (option.startsWith("user:")) return { kind: "user", userId: option.slice("user:".length) };
  return { kind: option.slice("kind:".length) };
}

function encodedList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((item: unknown) => {
    const option = encode(item);
    return option === undefined ? [] : [option];
  });
}

export function RecipientField({ id, field, value, problem, onChange, readOnly, workspaceId, multiple, kinds }: RecipientFieldProps) {
  // Called unconditionally; the members are listed only when the schema allows a user.
  const members = PICKER_ADAPTERS.member.useOptions({ workspaceId, scope: undefined });
  // The member adapter lists plain user ids; this field encodes a member as "user:<id>".
  const memberOptions = kinds.includes("user")
    ? members.options.map((option) => ({ ...option, value: `user:${option.value}` }))
    : [];
  const fixed = kinds.flatMap((kind) => {
    const option = FIXED_OPTIONS[kind];
    return option === undefined ? [] : [option];
  });
  const options = [...fixed, ...memberOptions];
  const label = labelText(field);

  const one = encode(value);
  const selected = multiple ? encodedList(value) : one === undefined ? [] : [one];
  const memberReady = members.status === "ready" && !members.truncated;
  const known = (option: string) =>
    !option.startsWith("user:") || !memberReady || options.some((item) => item.value === option);
  const missing = selected.filter((option) => !known(option)).map((option) => option.slice("user:".length));
  const shown = selected.filter(known);

  if (readOnly) {
    const names = shown.map((option) => options.find((item) => item.value === option)?.label ?? option);
    return <ReadOnlyText field={field} text={names.length === 0 ? "Not set" : names.join(", ")} />;
  }

  const emptyText = members.status === "loading" ? "Loading…" : members.status === "error" ? LOAD_FAILED : "No matches";

  return (
    <FieldShell id={id} field={field} problem={problem} label="none">
      {multiple ? (
        <Combobox
          label={label}
          labelVisible
          multiple
          value={shown}
          options={options}
          emptyText={emptyText}
          placeholder="Choose…"
          onChange={(next: string[]) => {
            // Every selection is written back as the schema's objects; an empty list clears an optional key.
            onChange(next.length === 0 ? undefined : next.map(decode));
          }}
        />
      ) : (
        <Combobox
          label={label}
          labelVisible
          clearable={!field.required}
          value={shown[0] ?? null}
          options={options}
          emptyText={emptyText}
          placeholder="Choose…"
          onChange={(next: string | null) => {
            // A required target cannot be cleared: a null there is ignored. An optional one clears.
            if (next === null) {
              if (!field.required) onChange(undefined);
              return;
            }
            onChange(decode(next));
          }}
        />
      )}
      {members.status === "error" && kinds.includes("user") && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-danger">
          <p>{LOAD_FAILED}</p>
          <button
            type="button"
            onClick={() => members.refetch()}
            className="rounded border border-border px-2 py-0.5 text-text hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent"
          >
            Retry
          </button>
        </div>
      )}
      {missing.length > 0 && <p className="text-xs text-danger">{`missing: ${missing.join(", ")}. Choose again.`}</p>}
    </FieldShell>
  );
}
