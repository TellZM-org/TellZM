"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { useDeleteBaseTable } from "../../hooks/useBaseTables";
import { ApiError } from "../../lib/api-client";

type Props = {
  workspaceId: string;
  workspaceSlug: string;
  companySlug: string;
  tableId: string;
  tableName: string;
  recordCount?: number;
  canDelete: boolean;
  onClose: () => void;
};

export function DeleteTableSection({
  workspaceId,
  workspaceSlug,
  companySlug,
  tableId,
  tableName,
  recordCount,
  canDelete,
  onClose,
}: Props) {
  const router = useRouter();
  const deleteTable = useDeleteBaseTable(workspaceId);
  const [error, setError] = useState<string | null>(null);

  if (!canDelete) return null;

  const confirmAndDelete = async () => {
    const rowPart =
      typeof recordCount === "number"
        ? `${recordCount} row${recordCount === 1 ? "" : "s"}`
        : "its rows";
    const message =
      `Delete "${tableName}"?\n\n` +
      `The table, its fields, ${rowPart} and its views are deleted together, and data APIs that show this table stop. ` +
      "Deleted tables are not listed in Trash, so you cannot bring it back from the screen."
    if (!window.confirm(message)) return;
    setError(null);
    try {
      await deleteTable.mutateAsync(tableId);
      onClose();
      const prefix = companySlug ? `/${companySlug}` : "";
      router.push(`${prefix}/${workspaceSlug}/data`);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Could not delete this table.");
    }
  };

  return (
    <section className="mt-6 pt-4 border-t border-border">
      <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted mb-2">
        Delete this table
      </h3>
      <p className="text-[11px] text-text-muted mb-3">
        Deletes the table with its fields, rows and views. It cannot be brought back from the screen.
      </p>
      {error && (
        <p className="text-xs text-danger mb-2" role="alert">
          {error}
        </p>
      )}
      <button
        type="button"
        onClick={() => void confirmAndDelete()}
        disabled={deleteTable.isPending}
        className="text-xs px-3 py-1.5 rounded border border-danger/40 text-danger hover:bg-danger/10 disabled:opacity-50 inline-flex items-center gap-1.5"
      >
        {deleteTable.isPending && <Loader2 size={12} className="animate-spin" />}
        Delete table
      </button>
    </section>
  );
}