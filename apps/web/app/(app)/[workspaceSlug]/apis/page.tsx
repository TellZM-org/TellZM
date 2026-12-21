"use client";

import { useState } from "react";
import { useParams } from "next/navigation";
import { Plus, Share2 } from "lucide-react";
import { useWorkspaceBySlug } from "../../../../src/hooks/useWorkspace";
import { useBaseTables } from "../../../../src/hooks/useBaseTables";
import { CreateApiModal } from "../../../../src/components/data-table-api/CreateApiModal";
import { ApiList } from "../../../../src/components/data-table-api/ApiList";
import { ManageApiDialog } from "../../../../src/components/data-table-api/ManageApiDialog";

/**
 * Feature 069 — manager surface. US1 shipped create/configure. US3 adds
 * discovery: pick a table you can access and see every endpoint exposing
 * it, including ones other members created (FR-008).
 */
export default function DataTableApisPage() {
  const params = useParams<{ workspaceSlug: string }>();
  const { data: workspace } = useWorkspaceBySlug(params.workspaceSlug);
  const { data: tables } = useBaseTables(workspace?.id);
  const [modalOpen, setModalOpen] = useState(false);
  const [selectedTableId, setSelectedTableId] = useState<string>("");
  const [manageApiId, setManageApiId] = useState<string | null>(null);

  return (
    <div className="p-6 max-w-2xl mx-auto">
      <div className="flex items-center justify-between mb-6">
        <div className="flex items-center gap-2">
          <Share2 size={20} className="text-text-muted" />
          <h1 className="text-lg font-semibold text-text">Data Table APIs</h1>
        </div>
        <button
          type="button"
          onClick={() => setModalOpen(true)}
          disabled={!workspace?.id}
          className="flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors disabled:opacity-50"
        >
          <Plus size={16} />
          New Data API
        </button>
      </div>

      <p className="text-sm text-text-muted mb-6">
        Turn a table you can access into a configured, published read
        endpoint. Endpoints are attributed to whoever created them and can be
        found by anyone with access to the underlying table.
      </p>

      <div className="mb-3">
        <label htmlFor="dta-view-table" className="block text-sm font-medium text-text mb-1.5">
          View endpoints for table
        </label>
        <select
          id="dta-view-table"
          value={selectedTableId}
          onChange={(e) => setSelectedTableId(e.target.value)}
          className="w-full px-3 py-2 text-sm bg-bg border border-border rounded-md text-text focus:outline-none focus:ring-2 focus:ring-accent/50 focus:border-accent transition-colors"
        >
          <option value="">Select a table…</option>
          {(tables ?? []).map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      </div>

      <ApiList tableId={selectedTableId || undefined} onManage={setManageApiId} />

      {workspace?.id && (
        <CreateApiModal open={modalOpen} onOpenChange={setModalOpen} workspaceId={workspace.id} />
      )}

      <ManageApiDialog
        apiId={manageApiId}
        onOpenChange={(open) => {
          if (!open) setManageApiId(null);
        }}
      />
    </div>
  );
}
