"use client";

import { useState, useEffect } from "react";
import { GripVertical, Plus, X, Loader2, Check } from "lucide-react";
import {
  useBoardDefaults,
  useSaveBoardDefaults,
} from "../../hooks/useViewConfig";

type Section = {
  name: string;
  color: string;
  order: number;
};

type BoardDefaultsProps = {
  workspaceId: string;
};

export default function BoardDefaults({ workspaceId }: BoardDefaultsProps) {
  const { data, isLoading } = useBoardDefaults(workspaceId);
  const saveMutation = useSaveBoardDefaults(workspaceId);
  const [sections, setSections] = useState<Section[]>([]);
  const [showSaved, setShowSaved] = useState(false);

  useEffect(() => {
    if (data?.sections) {
      setSections(data.sections);
    }
  }, [data]);

  const handleUpdate = (index: number, patch: Partial<Section>) => {
    setSections((prev) =>
      prev.map((s, i) => (i === index ? { ...s, ...patch } : s)),
    );
  };

  const handleDelete = (index: number) => {
    setSections((prev) =>
      prev
        .filter((_, i) => i !== index)
        .map((s, i) => ({ ...s, order: i })),
    );
  };

  const handleAdd = () => {
    setSections((prev) => [
      ...prev,
      { name: "", color: "#7C6FF7", order: prev.length },
    ]);
  };

  const handleSave = () => {
    saveMutation.mutate(
      { sections },
      {
        onSuccess: () => {
          setShowSaved(true);
          setTimeout(() => setShowSaved(false), 2000);
        },
      },
    );
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 size={24} className="animate-spin text-text-muted" />
      </div>
    );
  }

  return (
    <div className="p-6 max-w-2xl">
      <div className="mb-6">
        <h1 className="text-lg font-semibold text-text mb-1">
          Board Defaults
        </h1>
        <p className="text-sm text-text-muted">
          Configure the default sections for new board views in this workspace.
        </p>
      </div>

      {/* Sections list */}
      <div className="flex flex-col gap-2 mb-4">
        {sections.map((section, i) => (
          <div
            key={i}
            className="flex items-center gap-2 p-2 bg-surface border border-border rounded-lg group"
          >
            {/* Drag handle (static) */}
            <GripVertical
              size={14}
              className="text-text-muted opacity-0 group-hover:opacity-100 transition-opacity flex-shrink-0 cursor-grab"
            />

            {/* Color input */}
            <input
              type="color"
              value={section.color}
              onChange={(e) => handleUpdate(i, { color: e.target.value })}
              className="w-7 h-7 rounded border border-border cursor-pointer bg-transparent p-0 [&::-webkit-color-swatch-wrapper]:p-0.5 [&::-webkit-color-swatch]:rounded [&::-webkit-color-swatch]:border-none"
            />

            {/* Name input */}
            <input
              type="text"
              value={section.name}
              onChange={(e) => handleUpdate(i, { name: e.target.value })}
              placeholder="Section name..."
              className="flex-1 bg-surface-2 border border-border rounded px-3 py-1.5 text-sm text-text placeholder-text-muted outline-none focus:border-accent transition-colors"
            />

            {/* Delete button */}
            <button
              onClick={() => handleDelete(i)}
              className="p-1 text-text-muted hover:text-danger rounded transition-colors opacity-0 group-hover:opacity-100"
            >
              <X size={14} />
            </button>
          </div>
        ))}
      </div>

      {/* Add section button */}
      <button
        onClick={handleAdd}
        className="flex items-center gap-1.5 text-sm text-accent hover:text-accent-hover transition-colors mb-6"
      >
        <Plus size={14} />
        Add Section
      </button>

      {/* Save button */}
      <div className="flex items-center gap-3">
        <button
          onClick={handleSave}
          disabled={saveMutation.isPending}
          className="flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors disabled:opacity-50"
        >
          {saveMutation.isPending && (
            <Loader2 size={14} className="animate-spin" />
          )}
          Save
        </button>

        {showSaved && (
          <span className="flex items-center gap-1 text-xs text-success">
            <Check size={12} />
            Saved
          </span>
        )}

        {saveMutation.isError && (
          <span className="text-xs text-danger">
            Failed to save. Please try again.
          </span>
        )}
      </div>
    </div>
  );
}
