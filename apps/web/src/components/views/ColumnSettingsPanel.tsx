"use client";

import { useState, useEffect } from "react";
import { X, Loader2 } from "lucide-react";
import { useViewColumns, useSaveColumns } from "../../hooks/useViewConfig";
import ColumnSettings from "./ColumnSettings";

type Column = {
  key: string;
  visible: boolean;
  width?: number;
  label: string;
  type: "builtin" | "custom";
};

type ColumnSettingsPanelProps = {
  isOpen: boolean;
  onClose: () => void;
  viewId: string;
};

export default function ColumnSettingsPanel({
  isOpen,
  onClose,
  viewId,
}: ColumnSettingsPanelProps) {
  const { data, isLoading } = useViewColumns(viewId);
  const saveMutation = useSaveColumns(viewId);
  const [localColumns, setLocalColumns] = useState<Column[]>([]);

  useEffect(() => {
    if (data?.columns) {
      setLocalColumns(data.columns);
    }
  }, [data]);

  const visibleCount = localColumns.filter((c) => c.visible).length;

  const handleSave = () => {
    saveMutation.mutate(
      {
        columns: localColumns.map((c) => ({
          key: c.key,
          visible: c.visible,
          width: c.width,
        })),
      },
      { onSuccess: () => onClose() },
    );
  };

  const handleReset = () => {
    if (data?.columns) {
      setLocalColumns(data.columns.map((c) => ({ ...c, visible: true })));
    }
  };

  if (!isOpen) return null;

  return (
    <>
      {/* Backdrop */}
      <div
        className="fixed inset-0 bg-black/40 z-40"
        onClick={onClose}
      />

      {/* Panel */}
      <div className="fixed top-0 right-0 h-full w-80 bg-surface border-l border-border z-50 flex flex-col shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-border">
          <div className="flex items-center gap-2">
            <h2 className="text-sm font-semibold text-text">Columns</h2>
            <span className="text-[10px] text-text-muted bg-surface-2 px-1.5 py-0.5 rounded-full">
              {visibleCount} visible
            </span>
          </div>
          <button
            onClick={onClose}
            className="p-1 text-text-muted hover:text-text rounded transition-colors"
          >
            <X size={16} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-3">
          {isLoading ? (
            <div className="flex items-center justify-center h-32">
              <Loader2 size={20} className="animate-spin text-text-muted" />
            </div>
          ) : (
            <ColumnSettings columns={localColumns} onChange={setLocalColumns} />
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between px-4 py-3 border-t border-border">
          <button
            onClick={handleReset}
            className="text-xs text-text-muted hover:text-text transition-colors"
          >
            Reset to Default
          </button>
          <button
            onClick={handleSave}
            disabled={saveMutation.isPending}
            className="flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors disabled:opacity-50"
          >
            {saveMutation.isPending && (
              <Loader2 size={12} className="animate-spin" />
            )}
            Save
          </button>
        </div>
      </div>
    </>
  );
}
