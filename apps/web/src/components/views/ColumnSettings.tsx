"use client";

import { GripVertical, Eye, EyeOff } from "lucide-react";

type Column = {
  key: string;
  visible: boolean;
  width?: number;
  label: string;
  type: "builtin" | "custom";
};

type ColumnSettingsProps = {
  columns: Column[];
  onChange: (columns: Column[]) => void;
};

export default function ColumnSettings({ columns, onChange }: ColumnSettingsProps) {
  const handleToggle = (key: string) => {
    onChange(
      columns.map((col) =>
        col.key === key ? { ...col, visible: !col.visible } : col,
      ),
    );
  };

  return (
    <div className="flex flex-col gap-1">
      {columns.map((col) => {
        const isTitleColumn = col.key === "title";
        return (
          <div
            key={col.key}
            className="flex items-center gap-2 px-2 py-1.5 rounded-md hover:bg-surface-2 transition-colors group"
          >
            {/* Drag handle (static) */}
            <GripVertical
              size={14}
              className="text-text-muted opacity-0 group-hover:opacity-100 transition-opacity flex-shrink-0 cursor-grab"
            />

            {/* Column label */}
            <span className="flex-1 text-sm text-text truncate">
              {col.label}
            </span>

            {/* Type badge */}
            <span
              className={`text-[10px] font-medium px-1.5 py-0.5 rounded ${
                col.type === "custom"
                  ? "bg-accent/15 text-accent"
                  : "bg-surface-2 text-text-muted"
              }`}
            >
              {col.type}
            </span>

            {/* Visibility toggle */}
            <button
              onClick={() => handleToggle(col.key)}
              disabled={isTitleColumn}
              className={`p-1 rounded transition-colors ${
                isTitleColumn
                  ? "text-text-muted/40 cursor-not-allowed"
                  : col.visible
                    ? "text-text hover:text-accent"
                    : "text-text-muted hover:text-text"
              }`}
              title={isTitleColumn ? "Title column is always visible" : col.visible ? "Hide column" : "Show column"}
            >
              {col.visible ? <Eye size={14} /> : <EyeOff size={14} />}
            </button>
          </div>
        );
      })}
    </div>
  );
}
