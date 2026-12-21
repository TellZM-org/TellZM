"use client";

import { useMemo } from "react";
import { selectOptions, type BaseField, type RowFilter } from "@axon/shared-types";

/** A filter the API takes, made of the table's own fields. */
export function exampleRowFilter(fields: BaseField[]): RowFilter {
  const choice = fields.find((f) => f.type === "select" && selectOptions(f).length > 0);
  if (choice) return { op: "and", children: [{ fieldId: choice.id, op: "is", value: selectOptions(choice)[0]!.id }] };
  const text = fields.find((f) => f.type === "text" || f.type === "long_text");
  return { op: "and", children: [{ fieldId: text?.id ?? "<field id>", op: "equals", value: "example" }] };
}

export function RowFilterField({
  id,
  value,
  onChange,
  fields,
}: {
  id: string;
  value: string;
  onChange: (text: string) => void;
  fields: BaseField[];
}) {
  const example = useMemo(() => JSON.stringify(exampleRowFilter(fields), null, 2), [fields]);
  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
      <div>
        <label htmlFor={id} className="block text-sm font-medium text-text mb-1.5">
          Row filter (optional, JSON)
        </label>
        <textarea
          id={id}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          rows={8}
          placeholder={example}
          className="w-full px-3 py-2 text-xs bg-bg border border-border rounded-md text-text placeholder:text-text-muted font-mono focus:outline-none focus:ring-2 focus:ring-accent/50 focus:border-accent transition-colors resize-none"
        />
        {!value.trim() && (
          <button type="button" onClick={() => onChange(example)} className="text-xs text-accent hover:underline">
            Start from this example
          </button>
        )}
      </div>
      <div className="text-xs text-text-muted border border-border rounded-md p-2 max-h-52 overflow-auto">
        <p className="font-medium text-text mb-1">Ids of the fields and choices</p>
        <ul className="space-y-1.5">
          {fields.map((field) => (
            <li key={field.id}>
              <span className="text-text">{field.name}</span> <code className="break-all">{field.id}</code>
              <ul className="ml-3">
                {selectOptions(field).map((option) => (
                  <li key={option.id}>
                    {option.label}: <code className="break-all">{option.id}</code>
                  </li>
                ))}
              </ul>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
