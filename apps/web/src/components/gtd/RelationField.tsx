"use client";

import { useState, useRef, useEffect } from "react";
import { ChevronDown, X, Loader2 } from "lucide-react";
import { useBuckets } from "../../hooks/useBuckets";
import { useWorkspaces } from "../../hooks/useWorkspace";
import { useProjects } from "../../hooks/useProjects";

type TargetType = "bucket" | "workspace" | "project";

type Props = {
  targetType: TargetType;
  value: string | null;
  onChange: (id: string | null) => void;
  readOnly?: boolean;
};

type PickerOption = {
  id: string;
  label: string;
  color?: string | null;
  badge?: string;
};

export function RelationField({ targetType, value, onChange, readOnly }: Props) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  // Close on outside click
  useEffect(() => {
    if (!open) return;
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [open]);

  // Close on Escape
  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [open]);

  const { options, isLoading, selectedLabel, selectedColor } = useRelationOptions(
    targetType,
    value,
  );

  const handleSelect = (id: string | null) => {
    onChange(id);
    setOpen(false);
  };

  if (readOnly) {
    if (!value) return <span className="text-text-muted text-sm italic px-2 py-1">none</span>;
    return (
      <span className="inline-flex items-center gap-1.5 px-2 py-1 text-sm text-text">
        {selectedColor && (
          <span
            className="w-2 h-2 rounded-full flex-shrink-0"
            style={{ backgroundColor: selectedColor }}
          />
        )}
        {selectedLabel ?? value.slice(0, 8)}
      </span>
    );
  }

  return (
    <div className="relative inline-block w-full" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="w-full flex items-center gap-2 px-2 py-1 text-sm text-left hover:bg-surface-2 transition-colors rounded"
      >
        {isLoading ? (
          <Loader2 size={12} className="animate-spin text-text-muted" />
        ) : value ? (
          <>
            {selectedColor && (
              <span
                className="w-2 h-2 rounded-full flex-shrink-0"
                style={{ backgroundColor: selectedColor }}
              />
            )}
            <span className="flex-1 truncate text-text">
              {selectedLabel ?? value.slice(0, 8)}
            </span>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                handleSelect(null);
              }}
              className="text-text-muted hover:text-danger flex-shrink-0"
            >
              <X size={12} />
            </button>
          </>
        ) : (
          <span className="flex-1 text-text-muted italic">None</span>
        )}
        <ChevronDown size={12} className="text-text-muted flex-shrink-0" />
      </button>

      {open && (
        <div className="absolute z-50 mt-1 left-0 w-full min-w-[200px] max-h-[240px] overflow-auto rounded-lg border border-border bg-surface shadow-lg">
          <button
            type="button"
            onClick={() => handleSelect(null)}
            className="w-full flex items-center gap-2 px-3 py-2 text-sm text-text-muted hover:bg-surface-2 text-left"
          >
            None
          </button>
          {options.map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => handleSelect(opt.id)}
              className={`w-full flex items-center gap-2 px-3 py-2 text-sm text-left transition-colors ${
                opt.id === value
                  ? "bg-accent/10 text-accent"
                  : "text-text hover:bg-surface-2"
              }`}
            >
              {opt.color && (
                <span
                  className="w-2.5 h-2.5 rounded-full flex-shrink-0"
                  style={{ backgroundColor: opt.color }}
                />
              )}
              <span className="truncate">{opt.label}</span>
              {opt.badge && (
                <span className="ml-auto text-[10px] text-text-muted">{opt.badge}</span>
              )}
            </button>
          ))}
          {options.length === 0 && !isLoading && (
            <div className="px-3 py-4 text-xs text-text-muted text-center">
              No options available.
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function useRelationOptions(
  targetType: TargetType,
  selectedId: string | null,
): {
  options: PickerOption[];
  isLoading: boolean;
  selectedLabel: string | null;
  selectedColor: string | null;
} {
  const { data: buckets, isLoading: bucketsLoading } = useBuckets();
  const { data: workspaces, isLoading: wsLoading } = useWorkspaces();
  // For projects, we use the first workspace's project list.
  // In a full implementation this would aggregate across all workspaces.
  const firstWsId = workspaces?.[0]?.id;
  const { data: projects, isLoading: projLoading } = useProjects(
    targetType === "project" ? firstWsId : undefined,
  );

  let options: PickerOption[] = [];
  let isLoading = false;

  switch (targetType) {
    case "bucket": {
      isLoading = bucketsLoading;
      options = (buckets ?? []).map((b) => ({
        id: b.id,
        label: b.name,
        color: b.color,
      }));
      break;
    }
    case "workspace": {
      isLoading = wsLoading;
      options = (workspaces ?? []).map((w) => ({
        id: w.id,
        label: w.name,
      }));
      break;
    }
    case "project": {
      isLoading = wsLoading || projLoading;
      options = (projects ?? []).map((p) => ({
        id: p.id,
        label: p.name,
        color: p.color,
        badge: undefined,
      }));
      break;
    }
  }

  const selected = selectedId ? options.find((o) => o.id === selectedId) : null;
  return {
    options,
    isLoading,
    selectedLabel: selected?.label ?? null,
    selectedColor: selected?.color ?? null,
  };
}
