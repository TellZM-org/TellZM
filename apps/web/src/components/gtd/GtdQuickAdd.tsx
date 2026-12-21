"use client";

import { useState } from "react";
import { Plus, X, ListChecks, Loader2 } from "lucide-react";
import { useGtd } from "../../hooks/useGtd";
import { GtdRecordForm } from "./GtdRecordForm";
import { api } from "../../lib/api-client";
import { useQueryClient } from "@tanstack/react-query";
import type { BaseField, FieldValue } from "@axon/shared-types";

type Props = {
  variant?: "inline" | "button";
  onAdded?: () => void;
};

export function GtdQuickAdd({ variant = "inline", onAdded }: Props) {
  const [isOpen, setIsOpen] = useState(false);
  const [fields, setFields] = useState<BaseField[] | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { data: gtd } = useGtd();
  const qc = useQueryClient();

  const openModal = async () => {
    if (!gtd) return;
    setIsOpen(true);
    setError(null);
    try {
      const table = await api.get<{ fields: BaseField[] }>(`/base-tables/${gtd.tableId}`);
      setFields(table.fields);
    } catch {
      setError("Failed to load GTD fields");
    }
  };

  const handleSave = async (values: Record<string, FieldValue>) => {
    if (!gtd) return;
    setSaving(true);
    setError(null);
    try {
      await api.post(`/base-tables/${gtd.tableId}/records`, { values });
      void qc.invalidateQueries({ queryKey: ["myGtd"] });
      void qc.invalidateQueries({ queryKey: ["myWork"] });
      void qc.invalidateQueries({ queryKey: ["baseRecords", gtd.tableId] });
      setIsOpen(false);
      setFields(null);
      onAdded?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create GTD item");
    } finally {
      setSaving(false);
    }
  };

  const handleClose = () => {
    setIsOpen(false);
    setFields(null);
    setError(null);
  };

  const trigger =
    variant === "button" ? (
      <button
        onClick={openModal}
        className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-accent hover:bg-accent/10 rounded-md transition-colors"
      >
        <Plus size={14} />
        <span>Quick GTD</span>
      </button>
    ) : (
      <button
        onClick={openModal}
        className="w-full flex items-center gap-2 px-3 py-1.5 text-sm text-text-muted hover:text-text hover:bg-surface-2 border border-dashed border-border rounded-md transition-colors"
      >
        <Plus size={14} />
        <span>Add GTD item...</span>
      </button>
    );

  return (
    <>
      {trigger}

      {isOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center">
          {/* Backdrop */}
          <div
            className="absolute inset-0 bg-black/60"
            onClick={handleClose}
          />

          {/* Modal */}
          <div className="relative w-full max-w-2xl max-h-[85vh] overflow-y-auto bg-bg border border-border rounded-xl shadow-2xl mx-4">
            {/* Header */}
            <div className="flex items-center justify-between px-5 py-4 border-b border-border">
              <div className="flex items-center gap-2">
                <ListChecks size={18} className="text-accent" />
                <h2 className="text-base font-semibold text-text">New GTD Item</h2>
              </div>
              <button
                onClick={handleClose}
                className="p-1 text-text-muted hover:text-text rounded-md hover:bg-surface-2 transition-colors"
              >
                <X size={18} />
              </button>
            </div>

            {/* Body */}
            <div className="px-5 py-4">
              {error && (
                <div className="mb-4 px-3 py-2 text-sm text-danger bg-danger/10 border border-danger/20 rounded-md">
                  {error}
                </div>
              )}

              {saving && (
                <div className="flex items-center justify-center py-8">
                  <Loader2 size={24} className="animate-spin text-accent" />
                </div>
              )}

              {!fields && !error && !saving && (
                <div className="flex items-center justify-center py-8">
                  <Loader2 size={24} className="animate-spin text-text-muted" />
                </div>
              )}

              {fields && !saving && (
                <GtdRecordForm
                  tableId={gtd?.tableId ?? ""}
                  workspaceId={gtd?.workspaceId ?? ""}
                  fields={fields}
                  onSave={handleSave}
                  onCancel={handleClose}
                />
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
