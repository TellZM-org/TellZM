"use client";

import { useState, useRef, useEffect } from "react";

type Field = { id: string; name: string; type: string; options?: string[] };

type Props = {
  field: Field;
  value: unknown;
  onCommit: (value: unknown) => void;
  onCancel: () => void;
};

export function InlineCellEditor({ field, value, onCommit, onCancel }: Props) {
  const [local, setLocal] = useState<unknown>(value);
  const ref = useRef<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>(null);

  useEffect(() => {
    ref.current?.focus();
  }, []);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !(e.target instanceof HTMLTextAreaElement)) {
      onCommit(local);
    } else if (e.key === "Escape") {
      onCancel();
    }
  };

  const base =
    "w-full bg-transparent text-sm text-text px-2 py-1 outline-none border border-transparent focus:border-accent focus:bg-surface-2 rounded";

  switch (field.type) {
    case "text":
    case "url":
    case "email":
      return (
        <input
          ref={ref as React.RefObject<HTMLInputElement>}
          type="text"
          value={(local as string) ?? ""}
          onChange={(e) => setLocal(e.target.value)}
          onBlur={() => onCommit(local)}
          onKeyDown={handleKeyDown}
          className={base}
        />
      );

    case "number":
    case "currency":
      return (
        <input
          ref={ref as React.RefObject<HTMLInputElement>}
          type="number"
          value={(local as number) ?? ""}
          onChange={(e) => setLocal(e.target.value === "" ? null : Number(e.target.value))}
          onBlur={() => onCommit(local)}
          onKeyDown={handleKeyDown}
          className={base}
        />
      );

    case "select":
    case "single_select":
    case "status":
      return (
        <select
          ref={ref as React.RefObject<HTMLSelectElement>}
          value={(local as string) ?? ""}
          onChange={(e) => {
            const v = e.target.value || null;
            setLocal(v);
            onCommit(v);
          }}
          onBlur={() => onCommit(local)}
          onKeyDown={handleKeyDown}
          className={`${base} bg-surface`}
        >
          <option value="">--</option>
          {(field.options ?? []).map((opt) => (
            <option key={opt} value={opt}>
              {opt}
            </option>
          ))}
        </select>
      );

    case "date":
    case "datetime":
      return (
        <input
          ref={ref as React.RefObject<HTMLInputElement>}
          type="date"
          value={(local as string) ?? ""}
          onChange={(e) => setLocal(e.target.value || null)}
          onBlur={() => onCommit(local)}
          onKeyDown={handleKeyDown}
          className={base}
        />
      );

    case "boolean":
    case "checkbox":
      return (
        <input
          ref={ref as React.RefObject<HTMLInputElement>}
          type="checkbox"
          checked={!!local}
          onChange={(e) => {
            const v = e.target.checked;
            setLocal(v);
            onCommit(v);
          }}
          className="accent-accent w-4 h-4 cursor-pointer"
        />
      );

    case "rich_text":
    case "long_text":
      return (
        <textarea
          ref={ref as React.RefObject<HTMLTextAreaElement>}
          rows={2}
          value={(local as string) ?? ""}
          onChange={(e) => setLocal(e.target.value)}
          onBlur={() => onCommit(local)}
          onKeyDown={handleKeyDown}
          className={`${base} resize-none`}
        />
      );

    default:
      return (
        <input
          ref={ref as React.RefObject<HTMLInputElement>}
          type="text"
          value={(local as string) ?? ""}
          onChange={(e) => setLocal(e.target.value)}
          onBlur={() => onCommit(local)}
          onKeyDown={handleKeyDown}
          className={base}
        />
      );
  }
}
