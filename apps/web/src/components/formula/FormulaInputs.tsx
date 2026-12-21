"use client";

import { useState } from "react";
import type { InputVariableDecl } from "@axon/shared-types";
import { useFormula } from "../../hooks/useFormulas";

const INPUT_CLASS =
  "mt-1 w-full text-xs px-2 py-1.5 rounded border border-border bg-surface text-text focus:outline-none focus:border-accent";

type Values = Record<string, unknown>;

/** The values a page gives to the inputs its formula declares; saved when a field is left. */
export function FormulaInputs({
  formulaId,
  values,
  onChange,
}: {
  formulaId: string;
  values: Values;
  onChange: (values: Values) => void;
}) {
  const { data: formula } = useFormula(formulaId);
  const inputs = formula?.declaredInputs ?? [];
  if (inputs.length === 0) return null;

  const set = (key: string, value: unknown) => {
    const next = { ...values };
    if (value === undefined) delete next[key];
    else next[key] = value;
    if (JSON.stringify(next) !== JSON.stringify(values)) onChange(next);
  };

  return (
    <div className="grid gap-2 sm:grid-cols-2 p-2 border border-border rounded-lg">
      {inputs.map((input) => (
        <InputField key={input.key} input={input} value={values[input.key]} onCommit={(value) => set(input.key, value)} />
      ))}
    </div>
  );
}

function InputField({
  input,
  value,
  onCommit,
}: {
  input: InputVariableDecl;
  value: unknown;
  onCommit: (value: unknown) => void;
}) {
  const isJson = input.type === "object" || input.type === "array";
  const shown = value === undefined ? "" : isJson ? JSON.stringify(value, null, 2) : String(value);
  const [problem, setProblem] = useState<string | null>(null);
  const name = input.label ?? input.key;
  const label = input.required ? `${name} *` : name;

  if (input.type === "boolean") {
    return (
      <label className="flex items-center gap-2 text-xs text-text-muted">
        <input type="checkbox" checked={value === true} onChange={(e) => onCommit(e.target.checked)} />
        {label}
      </label>
    );
  }

  const commit = (text: string) => {
    setProblem(null);
    if (text.trim() === "") return onCommit(undefined);
    if (input.type === "number") return onCommit(Number(text));
    if (!isJson) return onCommit(text);
    try {
      const parsed: unknown = JSON.parse(text);
      const fits = Array.isArray(parsed) === (input.type === "array") && typeof parsed === "object" && parsed !== null;
      if (fits) return onCommit(parsed);
    } catch {
      // falls through to the message below
    }
    setProblem(input.type === "array" ? 'Write a list, for example ["a", "b"].' : 'Write an object, for example {"city": "Riyadh"}.');
  };

  // Keyed by the stored value, so a change made by a colleague shows.
  return (
    <label className="block text-xs text-text-muted">
      {label}
      {isJson ? (
        <textarea
          key={shown}
          rows={3}
          className={`${INPUT_CLASS} font-mono`}
          defaultValue={shown}
          aria-invalid={problem !== null}
          onBlur={(e) => commit(e.target.value)}
        />
      ) : (
        <input
          key={shown}
          type={input.type === "number" ? "number" : input.type === "date" ? "date" : "text"}
          className={INPUT_CLASS}
          defaultValue={shown}
          onBlur={(e) => commit(e.target.value)}
        />
      )}
      {problem && <span role="alert" className="block mt-1 text-danger">{problem}</span>}
    </label>
  );
}
