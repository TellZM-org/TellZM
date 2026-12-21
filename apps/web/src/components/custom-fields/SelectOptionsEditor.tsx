"use client";

import { Plus, X } from "lucide-react";

type SelectOption = {
  label: string;
  color: string;
};

type SelectOptionsEditorProps = {
  options: SelectOption[];
  onChange: (options: SelectOption[]) => void;
};

export default function SelectOptionsEditor({
  options,
  onChange,
}: SelectOptionsEditorProps) {
  const handleUpdate = (index: number, patch: Partial<SelectOption>) => {
    onChange(options.map((opt, i) => (i === index ? { ...opt, ...patch } : opt)));
  };

  const handleDelete = (index: number) => {
    onChange(options.filter((_, i) => i !== index));
  };

  const handleAdd = () => {
    onChange([...options, { label: "", color: "#7C6FF7" }]);
  };

  return (
    <div className="flex flex-col gap-2">
      <label className="text-xs font-medium text-text-muted">Options</label>
      {options.map((opt, i) => (
        <div key={i} className="flex items-center gap-2">
          {/* Color swatch */}
          <input
            type="color"
            value={opt.color}
            onChange={(e) => handleUpdate(i, { color: e.target.value })}
            className="w-6 h-6 rounded-full border border-border cursor-pointer bg-transparent p-0 [&::-webkit-color-swatch-wrapper]:p-0.5 [&::-webkit-color-swatch]:rounded-full [&::-webkit-color-swatch]:border-none"
          />

          {/* Name input */}
          <input
            type="text"
            value={opt.label}
            onChange={(e) => handleUpdate(i, { label: e.target.value })}
            placeholder="Option name..."
            className="flex-1 bg-surface-2 border border-border rounded px-2 py-1 text-sm text-text placeholder-text-muted outline-none focus:border-accent transition-colors"
          />

          {/* Delete button */}
          <button
            onClick={() => handleDelete(i)}
            className="p-1 text-text-muted hover:text-danger rounded transition-colors"
          >
            <X size={14} />
          </button>
        </div>
      ))}

      <button
        onClick={handleAdd}
        className="flex items-center gap-1.5 text-xs text-accent hover:text-accent-hover transition-colors mt-1"
      >
        <Plus size={12} />
        Add option
      </button>
    </div>
  );
}
