"use client";

import { useState, useRef, useEffect } from "react";
import { Layers, CircleDot, Flag, User, List, ChevronDown } from "lucide-react";

type CustomFieldOption = { id: string; name: string; type: string };

type GroupByOption = {
  value: string;
  label: string;
  icon: React.ReactNode;
};

type GroupBySelectorProps = {
  currentGroupBy: string;
  customFields: CustomFieldOption[];
  hideEmptyColumns: boolean;
  onChange: (field: string) => void;
  onHideEmptyToggle: (hide: boolean) => void;
};

const BUILTIN_OPTIONS: GroupByOption[] = [
  { value: "section", label: "Section", icon: <Layers size={14} /> },
  { value: "status", label: "Status", icon: <CircleDot size={14} /> },
  { value: "priority", label: "Priority", icon: <Flag size={14} /> },
  { value: "assignee", label: "Assignee", icon: <User size={14} /> },
];

export function GroupBySelector({
  currentGroupBy,
  customFields,
  hideEmptyColumns,
  onChange,
  onHideEmptyToggle,
}: GroupBySelectorProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  const selectFields = customFields
    .filter((f) => f.type === "SELECT")
    .map((f) => ({
      value: `cf_${f.id}`,
      label: f.name,
      icon: <List size={14} />,
    }));

  const allOptions = [...BUILTIN_OPTIONS, ...selectFields];
  const current = allOptions.find((o) => o.value === currentGroupBy);

  return (
    <div ref={ref} className="relative">
      <button
        onClick={() => setOpen(!open)}
        className="flex items-center gap-2 px-3 py-1.5 text-sm bg-surface-2 border border-border rounded-lg text-text hover:bg-surface-2/80 transition-colors"
      >
        {current?.icon ?? <Layers size={14} />}
        <span className="whitespace-nowrap">Group by: {current?.label ?? "Section"}</span>
        <ChevronDown size={14} className={`text-text-muted transition-transform ${open ? "rotate-180" : ""}`} />
      </button>

      {open && (
        <div className="absolute top-full left-0 mt-1 w-48 bg-surface border border-border rounded-lg shadow-lg z-50 py-1">
          {allOptions.map((option) => (
            <button
              key={option.value}
              onClick={() => {
                onChange(option.value);
                setOpen(false);
              }}
              className={`flex items-center gap-2 w-full px-3 py-2 text-sm text-left transition-colors ${
                currentGroupBy === option.value
                  ? "text-accent bg-accent/10"
                  : "text-text hover:bg-surface-2"
              }`}
            >
              {option.icon}
              {option.label}
            </button>
          ))}

          {allOptions.length > 1 && (
            <>
              <div className="my-1 border-t border-border" />
              <label className="flex items-center gap-2 px-3 py-2 text-sm text-text-muted hover:bg-surface-2 cursor-pointer transition-colors">
                <input
                  type="checkbox"
                  checked={hideEmptyColumns}
                  onChange={(e) => onHideEmptyToggle(e.target.checked)}
                  className="rounded border-border bg-surface-2 text-accent focus:ring-accent"
                />
                <span>Hide empty columns</span>
              </label>
            </>
          )}
        </div>
      )}
    </div>
  );
}
