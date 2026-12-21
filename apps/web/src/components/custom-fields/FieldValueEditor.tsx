"use client";

import { ExternalLink, Check } from "lucide-react";
import { StoredLink } from "../ui/StoredLink";

type FieldConfig = {
  options?: Array<{ label: string; color: string }>;
  [key: string]: unknown;
};

type FieldValueEditorProps = {
  field: {
    id: string;
    name: string;
    type: string;
    config: FieldConfig | null;
  };
  value: unknown;
  onChange: (value: unknown) => void;
};

export default function FieldValueEditor({
  field,
  value,
  onChange,
}: FieldValueEditorProps) {
  const inputClass =
    "bg-surface-2 border border-border rounded px-2 py-1 text-sm text-text outline-none focus:border-accent transition-colors w-full";

  switch (field.type) {
    case "TEXT":
      return (
        <input
          type="text"
          value={(value as string) ?? ""}
          onChange={(e) => onChange(e.target.value)}
          placeholder={field.name}
          className={inputClass}
        />
      );

    case "NUMBER":
      return (
        <input
          type="number"
          value={(value as number) ?? ""}
          onChange={(e) =>
            onChange(e.target.value === "" ? null : Number(e.target.value))
          }
          placeholder={field.name}
          className={inputClass}
        />
      );

    case "DATE":
      return (
        <input
          type="date"
          value={(value as string) ?? ""}
          onChange={(e) => onChange(e.target.value || null)}
          className={`${inputClass} [color-scheme:dark]`}
        />
      );

    case "CHECKBOX":
      return (
        <button
          onClick={() => onChange(!value)}
          className={`w-5 h-5 rounded border flex items-center justify-center transition-colors ${
            value
              ? "bg-accent border-accent"
              : "bg-transparent border-border hover:border-text-muted"
          }`}
        >
          {Boolean(value) && <Check size={12} className="text-white" />}
        </button>
      );

    case "URL": {
      const urlValue = (value as string) ?? "";
      return (
        <div className="flex items-center gap-1">
          <input
            type="text"
            value={urlValue}
            onChange={(e) => onChange(e.target.value)}
            placeholder="https://..."
            className={`${inputClass} flex-1`}
          />
          {urlValue && (
            <StoredLink
              href={urlValue}
              unsafe="none"
              className="p-1 text-text-muted hover:text-accent transition-colors flex-shrink-0"
            >
              <ExternalLink size={14} />
            </StoredLink>
          )}
        </div>
      );
    }

    case "SELECT": {
      const options = field.config?.options ?? [];
      return (
        <select
          value={(value as string) ?? ""}
          onChange={(e) => onChange(e.target.value || null)}
          className={`${inputClass} appearance-none cursor-pointer`}
        >
          <option value="">Select...</option>
          {options.map((opt) => (
            <option key={opt.label} value={opt.label}>
              {opt.label}
            </option>
          ))}
        </select>
      );
    }

    case "MULTI_SELECT": {
      const options = field.config?.options ?? [];
      const selected = Array.isArray(value) ? (value as string[]) : [];
      return (
        <div className="flex flex-col gap-1">
          {options.map((opt) => {
            const isChecked = selected.includes(opt.label);
            return (
              <label
                key={opt.label}
                className="flex items-center gap-2 text-sm text-text cursor-pointer hover:bg-surface-2 rounded px-1 py-0.5 transition-colors"
              >
                <input
                  type="checkbox"
                  checked={isChecked}
                  onChange={() => {
                    const next = isChecked
                      ? selected.filter((s) => s !== opt.label)
                      : [...selected, opt.label];
                    onChange(next);
                  }}
                  className="accent-accent"
                />
                <span
                  className="w-2.5 h-2.5 rounded-full flex-shrink-0"
                  style={{ backgroundColor: opt.color }}
                />
                {opt.label}
              </label>
            );
          })}
        </div>
      );
    }

    case "PERSON":
      return (
        <input
          type="text"
          value={(value as string) ?? ""}
          onChange={(e) => onChange(e.target.value)}
          placeholder="Assign person..."
          className={inputClass}
        />
      );

    case "FILE":
      return (
        <input
          type="text"
          value={(value as string) ?? ""}
          onChange={(e) => onChange(e.target.value)}
          placeholder="File reference..."
          className={inputClass}
          readOnly
        />
      );

    default:
      return (
        <span className="text-xs text-text-muted">
          Unsupported field type: {field.type}
        </span>
      );
  }
}
