"use client";

/**
 * TransferToTemplateModal — copy current draft's values into another template's
 * draft, intersecting on stageRef. Phase 10 (US8).
 */
import { useState } from "react";
import { Loader2, X } from "lucide-react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../../../lib/api-client";
import { useFormProcessTemplates } from "../../../hooks/useFormProcess";

type Template = {
  id: string;
  name: string;
  nameAr?: string | null;
  status: "DRAFT" | "PUBLISHED" | "ARCHIVED";
};

type TransferResult = {
  targetDraftId: string;
  copiedFieldCount: number;
  droppedFields: Array<{ stageRef: string; fieldKey: string }>;
};

type Props = {
  workspaceId: string;
  sourceTemplateId: string;
  sourceDraftId: string;
  open: boolean;
  onClose: () => void;
};

export function TransferToTemplateModal({ workspaceId, sourceTemplateId, sourceDraftId, open, onClose }: Props) {
  const qc = useQueryClient();
  const { data: templatesRaw } = useFormProcessTemplates(open ? workspaceId : undefined);
  const templates = (Array.isArray(templatesRaw) ? templatesRaw : []) as Template[];
  const candidates = templates.filter((t) => t.status === "PUBLISHED" && t.id !== sourceTemplateId);

  const [targetId, setTargetId] = useState<string>("");
  const [result, setResult] = useState<TransferResult | null>(null);

  const transferMutation = useMutation({
    mutationFn: async (target: string) =>
      api.post<TransferResult>(
        `/drafts/${sourceDraftId}/transfer-to/${target}`,
      ),
    onSuccess: (data) => {
      setResult(data);
      void qc.invalidateQueries({ queryKey: ["draft"] });
    },
  });

  if (!open) return null;

  const onSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!targetId) return;
    setResult(null);
    await transferMutation.mutateAsync(targetId);
  };

  const onCloseReset = () => {
    setTargetId("");
    setResult(null);
    transferMutation.reset();
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center" onClick={onCloseReset}>
      <div
        className="w-full max-w-md mx-4 bg-surface border border-border rounded-lg shadow-xl"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="px-4 py-3 border-b border-border flex items-center gap-2">
          <h2 className="text-sm font-semibold text-text flex-1">Apply to another template</h2>
          <button type="button" onClick={onCloseReset} className="text-text-muted hover:text-text">
            <X size={16} />
          </button>
        </header>

        {result ? (
          <div className="p-4 space-y-3">
            <div className="text-sm text-text">
              Copied <strong>{result.copiedFieldCount}</strong> field
              {result.copiedFieldCount === 1 ? "" : "s"} into the target draft.
            </div>
            {result.droppedFields.length > 0 && (
              <div>
                <div className="text-xs text-text-muted mb-1">
                  {result.droppedFields.length} field
                  {result.droppedFields.length === 1 ? "" : "s"} dropped (no matching stage in target):
                </div>
                <ul className="text-[11px] text-text-muted max-h-40 overflow-y-auto border border-border rounded bg-bg p-2 space-y-0.5">
                  {result.droppedFields.map((d) => (
                    <li key={`${d.stageRef}:${d.fieldKey}`}>
                      <code>{d.stageRef}</code> · <code>{d.fieldKey}</code>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="flex justify-end pt-1">
              <button
                type="button"
                onClick={onCloseReset}
                className="px-3 py-1.5 text-xs bg-accent text-white rounded hover:bg-accent-hover"
              >
                Done
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={onSubmit} className="p-4 space-y-3">
            <div>
              <label className="block text-xs font-medium text-text mb-1">Target template</label>
              <select
                value={targetId}
                onChange={(e) => setTargetId(e.target.value)}
                className="w-full px-2.5 py-1.5 text-sm bg-bg border border-border rounded focus:outline-none focus:border-accent"
              >
                <option value="">— pick a published template —</option>
                {candidates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                    {t.nameAr ? ` — ${t.nameAr}` : ""}
                  </option>
                ))}
              </select>
              {candidates.length === 0 && (
                <p className="text-[11px] text-text-muted mt-1">
                  No other published templates available.
                </p>
              )}
            </div>
            <p className="text-[11px] text-text-muted">
              Values are matched by stage ref and copied verbatim. Stages not present in the target
              are skipped and listed afterwards. The source draft is unchanged.
            </p>
            {transferMutation.isError && (
              <div className="text-xs text-danger border border-danger/30 bg-danger/5 rounded p-2">
                {(transferMutation.error as Error)?.message ?? "Transfer failed."}
              </div>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onCloseReset}
                className="px-3 py-1.5 text-xs border border-border rounded text-text-muted hover:text-text"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!targetId || transferMutation.isPending}
                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs bg-accent text-white rounded hover:bg-accent-hover disabled:opacity-50"
              >
                {transferMutation.isPending && <Loader2 size={12} className="animate-spin" />} Transfer
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
