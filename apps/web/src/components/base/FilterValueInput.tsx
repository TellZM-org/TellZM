"use client";

import { selectOptions, type BaseField, type FilterOp, type FilterValue } from "@axon/shared-types";
import { personName } from "../../lib/person-name";
import { useWorkspaceMembers } from "../../hooks/useWorkspace";
import { inputToMoment, momentToInput } from "./helpers/moment-input";

const BOX = "flex-1 min-w-0 w-full px-1.5 py-1 text-xs bg-bg border border-border rounded text-text";

export function hasFilterValue(value: FilterValue): boolean {
  return value !== null && value !== "" && !(Array.isArray(value) && value.length === 0);
}

/** The value of one condition: what fits the column and the comparison. */
export function FilterValueInput({
  field,
  op,
  value,
  workspaceId,
  onChange,
}: {
  field: BaseField;
  op: FilterOp;
  value: FilterValue;
  workspaceId?: string;
  onChange: (value: FilterValue) => void;
}) {
  const { data: members } = useWorkspaceMembers(field.type === "user" ? workspaceId : undefined);

  if (field.type === "select" || field.type === "multi_select" || field.type === "user") {
    const choices =
      field.type === "user"
        ? (members ?? []).filter((m) => m.isActive).map((m) => ({ id: m.userId, label: personName(m.user) }))
        : selectOptions(field);
    if (op === "is" || op === "is_not") {
      return (
        <select value={typeof value === "string" ? value : ""} onChange={(e) => onChange(e.target.value || null)} aria-label="Value" className={BOX}>
          <option value="">(pick…)</option>
          {choices.map((choice) => (
            <option key={choice.id} value={choice.id}>
              {choice.label}
            </option>
          ))}
        </select>
      );
    }
    const picked: string[] = Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : typeof value === "string" && value ? [value] : [];
    return (
      <div className={`${BOX} max-h-32 overflow-auto space-y-0.5`}>
        {choices.map((choice) => (
          <label key={choice.id} className="flex items-center gap-1.5">
            <input
              type="checkbox"
              checked={picked.includes(choice.id)}
              onChange={(e) => onChange(e.target.checked ? [...picked, choice.id] : picked.filter((id) => id !== choice.id))}
              className="accent-accent"
            />
            {choice.label}
          </label>
        ))}
      </div>
    );
  }

  if (field.type === "number") {
    return (
      <input
        type="number"
        value={typeof value === "number" ? value : ""}
        onChange={(e) => onChange(e.target.value === "" ? null : Number(e.target.value))}
        aria-label="Value"
        className={BOX}
      />
    );
  }
  if (field.type === "date" || field.type === "datetime") {
    const moment = field.type === "datetime";
    return (
      <input
        type={moment ? "datetime-local" : "date"}
        value={moment ? momentToInput(value) : typeof value === "string" ? value.slice(0, 10) : ""}
        onChange={(e) => onChange(moment ? inputToMoment(e.target.value) : e.target.value || null)}
        aria-label="Value"
        className={BOX}
      />
    );
  }
  return (
    <input
      type="text"
      value={typeof value === "string" ? value : ""}
      onChange={(e) => onChange(e.target.value)}
      placeholder="value"
      aria-label="Value"
      className={BOX}
    />
  );
}
