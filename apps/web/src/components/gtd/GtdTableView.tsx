"use client";

import { useState, useMemo } from "react";
import { Loader2, Plus, X } from "lucide-react";
import type {
  BaseField,
  BaseView,
  FieldValue,
  ProjectedRecord,
  BaseViewConfig,
  BaseViewType,
} from "@axon/shared-types";
import { useGtd } from "../../hooks/useGtd";
import {
  useBaseTable,
  useBaseRecords,
  useCreateBaseRecord,
  usePatchBaseRecord,
  useDeleteBaseRecord,
} from "../../hooks/useBaseTables";
import {
  useBaseViews,
  useCreateBaseView,
  useDeleteBaseView,
  useDuplicateBaseView,
  useUpdateBaseView,
} from "../../hooks/useBaseViews";
// workspaceId comes from the GTD table itself (always personal workspace)
import { ViewSwitcher } from "../base/ViewSwitcher";
import { ViewRenderer } from "../base/ViewRenderer";
import { RecordDetailDrawer } from "../base/RecordDetailDrawer";
import { GtdRecordForm } from "./GtdRecordForm";
import { ChecklistSummary } from "./ChecklistField";

type Props = {
  workspaceSlug: string;
};

export function GtdTableView({ workspaceSlug }: Props) {
  const { data: gtd, isLoading: gtdLoading } = useGtd();
  const workspaceId = gtd?.workspaceId;

  const tableId = gtd?.tableId;
  const { data: table } = useBaseTable(tableId);
  const { data: recordsPage } = useBaseRecords(tableId);
  const { data: views } = useBaseViews(workspaceId, {
    sourceKind: "custom",
    sourceId: tableId,
  });

  const createRecord = useCreateBaseRecord(tableId ?? "");
  const patchRecord = usePatchBaseRecord(tableId ?? "");
  const deleteRecord = useDeleteBaseRecord(tableId ?? "");
  const createView = useCreateBaseView(workspaceId ?? "");
  const deleteView = useDeleteBaseView(workspaceId ?? "");
  const duplicateView = useDuplicateBaseView(workspaceId ?? "");
  const updateView = useUpdateBaseView(workspaceId ?? "");

  const [activeViewId, setActiveViewId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const [editingRecord, setEditingRecord] = useState<ProjectedRecord | null>(null);
  const [drawerRecord, setDrawerRecord] = useState<ProjectedRecord | null>(null);

  const fields = table?.fields?.filter((f: BaseField) => !f.deletedAt) ?? [];
  const records = recordsPage?.items ?? [];

  // Auto-select first view
  const viewList = views ?? [];
  const activeView = viewList.find((v: BaseView) => v.id === activeViewId) ?? viewList[0] ?? null;

  // Fields usable for group-by (select/multi_select)
  const groupByFields = useMemo(
    () =>
      fields
        .filter((f: BaseField) => f.type === "select" || f.type === "multi_select")
        .map((f: BaseField) => ({ id: f.id, label: f.name })),
    [fields],
  );

  // Fields usable for date views
  const dateFields = useMemo(
    () =>
      fields
        .filter((f: BaseField) => f.type === "date" || f.type === "datetime")
        .map((f: BaseField) => ({ id: f.id, label: f.name })),
    [fields],
  );

  if (gtdLoading) {
    return (
      <div className="flex justify-center py-12">
        <Loader2 className="animate-spin text-text-muted" />
      </div>
    );
  }

  if (!gtd || !tableId) {
    return (
      <div className="p-8 text-center text-sm text-text-muted">
        Could not load GTD table. Please try again.
      </div>
    );
  }

  const handleCreate = async (values: Record<string, FieldValue>) => {
    await createRecord.mutateAsync(values);
    setShowForm(false);
  };

  const handlePatch = (recordId: string, values: Record<string, FieldValue>) => {
    patchRecord.mutate({ recordId, values });
  };

  const handleDelete = (recordId: string) => {
    if (confirm("Delete this record?")) {
      deleteRecord.mutate(recordId);
      if (drawerRecord?.id === recordId) setDrawerRecord(null);
    }
  };

  const handleOpenRecord = (record: ProjectedRecord) => {
    setDrawerRecord(record);
  };

  const handleCreateView = (data: {
    name: string;
    type: BaseViewType;
    config: BaseViewConfig;
  }) => {
    createView.mutate(
      {
        source: { kind: "custom", id: tableId },
        ...data,
      },
      {
        onSuccess: (view) => setActiveViewId(view.id),
      },
    );
  };

  return (
    <div>
      {/* View switcher tabs */}
      {viewList.length > 0 && (
        <ViewSwitcher
          workspaceSlug={workspaceSlug}
          tableId={tableId}
          views={viewList}
          activeViewId={activeView?.id ?? null}
          source={{ kind: "custom", id: tableId }}
          availableGroupByFields={groupByFields}
          availableDateFields={dateFields}
          onCreate={handleCreateView}
          onDelete={(viewId) => deleteView.mutate(viewId)}
          mayDelete={() => true}
          maySetPrivacy={() => true}
          onDuplicate={(viewId) => duplicateView.mutate(viewId)}
          onTogglePrivacy={(view) =>
            updateView.mutate({
              viewId: view.id,
              patch: {
                privacy: view.privacy === "private" ? "workspace" : "private",
              },
            })
          }
        />
      )}

      {/* Actions bar */}
      <div className="flex items-center justify-between mb-3">
        <div className="text-xs text-text-muted tabular-nums">
          {records.length} {records.length === 1 ? "item" : "items"}
        </div>
        <button
          type="button"
          onClick={() => {
            setEditingRecord(null);
            setShowForm(true);
          }}
          className="flex items-center gap-1.5 px-3 py-1.5 text-sm bg-accent hover:bg-accent-hover text-white rounded-md"
        >
          <Plus size={14} /> New Item
        </button>
      </div>

      {/* New/Edit form modal */}
      {showForm && (
        <div className="fixed inset-0 z-40 bg-black/40 flex items-start justify-center pt-20">
          <div
            className="w-full max-w-xl bg-bg border border-border rounded-xl shadow-lg p-6 max-h-[80vh] overflow-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between mb-4">
              <h3 className="text-sm font-semibold text-text">
                {editingRecord ? "Edit Item" : "New Item"}
              </h3>
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="text-text-muted hover:text-text"
              >
                <X size={16} />
              </button>
            </div>
            <GtdRecordForm
              tableId={tableId}
              workspaceId={workspaceId ?? ""}
              fields={fields}
              record={
                editingRecord
                  ? { id: editingRecord.id, values: editingRecord.values }
                  : undefined
              }
              onSave={async (values) => {
                if (editingRecord) {
                  handlePatch(editingRecord.id, values);
                  setShowForm(false);
                } else {
                  await handleCreate(values);
                }
              }}
              onCancel={() => setShowForm(false)}
            />
          </div>
        </div>
      )}

      {/* View renderer */}
      {activeView ? (
        <ViewRenderer
          view={activeView}
          fields={fields}
          records={records}
          onRecordPatch={handlePatch}
          onRecordCreate={(values) => void createRecord.mutateAsync(values)}
          onRecordDelete={handleDelete}
          onRecordOpen={handleOpenRecord}
        />
      ) : records.length === 0 ? (
        <div className="border border-dashed border-border rounded-xl p-12 text-center">
          <p className="text-sm text-text-muted">
            No items yet. Click <strong>New Item</strong> to get started.
          </p>
        </div>
      ) : null}

      {/* Record detail drawer */}
      {drawerRecord && (
        <RecordDetailDrawer
          record={drawerRecord}
          fields={fields}
          workspaceSlug={workspaceSlug}
          workspaceId={workspaceId}
          onClose={() => setDrawerRecord(null)}
          onPatch={(values) => handlePatch(drawerRecord.id, values)}
        />
      )}
    </div>
  );
}
