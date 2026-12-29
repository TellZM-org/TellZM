"use client";

import { useState, useEffect, useRef, use } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { ArrowLeft, Loader2, Settings } from "lucide-react";
import type { BaseField, FieldValue, ProjectedRecord } from "@axon/shared-types";
import { FieldEditDialog } from "../../../../../../src/components/spaces/FieldEditDialog";
import { QuickSearchBar } from "../../../../../../src/components/base/QuickSearchBar";
import { recordsToCsv, downloadCsv, buildRelationLabelLookup } from "../../../../../../src/components/base/helpers/csvExport";
import { columnsOfView, rowsOfView } from "@axon/shared-types";
import { ImportCsvDialog } from "../../../../../../src/components/base/ImportCsvDialog";
import { ShareViewDialog } from "../../../../../../src/components/base/ShareViewDialog";
import { useMe, useMemberNames, useWorkspaces } from "../../../../../../src/hooks/useWorkspace";
import { useMyCapabilities } from "../../../../../../src/hooks/useCapabilities";
import { DeleteTableSection } from "../../../../../../src/components/base/DeleteTableSection";
import {
  useBaseTable,
  useBaseTables,
  useBaseRecords,
  useCreateBaseField,
  useDeleteBaseField,
  useUpdateBaseField,
  useCreateBaseRecord,
  usePatchBaseRecord,
  useDeleteBaseRecord,
  useBulkBaseRecords,
  useUpdateBaseTable,
} from "../../../../../../src/hooks/useBaseTables";
import { TableBulkToolbar } from "../../../../../../src/components/base/TableBulkToolbar";
import { TableRulesDialog } from "../../../../../../src/components/base/TableRulesDialog";
import {
  useBaseView,
  useBaseViews,
  useCreateBaseView,
  useUpdateBaseView,
  useDeleteBaseView,
  useDuplicateBaseView,
} from "../../../../../../src/hooks/useBaseViews";
import { ViewSwitcher } from "../../../../../../src/components/base/ViewSwitcher";
import { ViewRenderer } from "../../../../../../src/components/base/ViewRenderer";
import { useFormPublishing } from "../../../../../../src/hooks/usePublishedForms";
import { Refused } from "../../../../../../src/components/access/ViewOnly";
import { ViewSettingsPanel } from "../../../../../../src/components/base/ViewSettingsPanel";
import { RecordDetailDrawer } from "../../../../../../src/components/base/RecordDetailDrawer";
import { EntitySettingsDialog } from "../../../../../../src/components/ui/EntitySettingsDialog";
import { AssignedToCard } from "../../../../../../src/components/assignments/AssignedToCard";
import { TableUnavailable } from "../../../../../../src/components/access/TableUnavailable";
import { isClosedAnswer } from "../../../../../../src/lib/closed-answer";
import { useCompanySlug } from "../../../../../../src/hooks/useCompanySlug";

export default function TableViewPage(props: { params: Promise<{ workspaceSlug: string; tableId: string; viewId: string }> }) {
  const params = use(props.params);
  const companySlug = useCompanySlug();
  const router = useRouter();
  const { data: workspaces } = useWorkspaces();
  const workspace = workspaces?.find((w: { slug: string }) => w.slug === params.workspaceSlug);
  const workspaceId = workspace?.id as string | undefined;
  const memberNames = useMemberNames(workspaceId);
  // Our own user id (useUser gives the sign-in provider's id on the cloud).
  const { data: me } = useMe();
  const { administrator } = useMyCapabilities(workspaceId);

  const { data: table, isLoading: tableLoading, error: tableError } = useBaseTable(params.tableId);
  const { data: recordsPage } = useBaseRecords(params.tableId);
  const { data: allTables } = useBaseTables(workspaceId);
  const { data: view, isLoading: viewLoading, isError: viewError } = useBaseView(params.viewId);
  const { data: views } = useBaseViews(workspaceId, {
    sourceKind: "custom",
    sourceId: params.tableId,
  });

  const availableTablesForRelation = (allTables ?? [])
    .filter((t) => t.id !== params.tableId)
    .map((t) => ({ id: t.id, name: t.name }));

  const updateTable = useUpdateBaseTable(workspaceId ?? "", params.tableId);
  const createField = useCreateBaseField(params.tableId);
  const updateField = useUpdateBaseField(params.tableId);
  const deleteField = useDeleteBaseField(params.tableId);
  const createRecord = useCreateBaseRecord(params.tableId);
  const patchRecord = usePatchBaseRecord(params.tableId);
  const deleteRecord = useDeleteBaseRecord(params.tableId);
  const bulkRecords = useBulkBaseRecords(params.tableId);

  const createView = useCreateBaseView(workspaceId ?? "");
  const updateView = useUpdateBaseView(workspaceId ?? "");
  const deleteView = useDeleteBaseView(workspaceId ?? "");
  const duplicateView = useDuplicateBaseView(workspaceId ?? "");
  const publishing = useFormPublishing(workspaceId, params.viewId);

  const [openRecord, setOpenRecord] = useState<ProjectedRecord | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [rulesOpen, setRulesOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [editField, setEditField] = useState<BaseField | null>(null);
  const [tableSettingsOpen, setTableSettingsOpen] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const shareButtonRef = useRef<HTMLButtonElement>(null);
  const viewSettingsButtonRef = useRef<HTMLButtonElement>(null);
  const tableSettingsButtonRef = useRef<HTMLButtonElement>(null);
  // 058 US 2 — quick search lifted to page level so view-switch reset is automatic.
  const [searchQuery, setSearchQuery] = useState("");
  // Reset on view-id change.
  useEffect(() => {
    setSearchQuery("");
  }, [params.viewId]);

  // 058 US 5 — per-user group open/closed state (localStorage so it persists
  // per browser without an extra round-trip to UserPreference).
  const groupsKey = `view:groups:${params.viewId}`;
  const [collapsedGroupKeys, setCollapsedGroupKeys] = useState<Set<string>>(() => {
    if (typeof window === "undefined") return new Set();
    try {
      const raw = window.localStorage.getItem(groupsKey);
      if (raw) return new Set(JSON.parse(raw) as string[]);
    } catch {
      /* ignore */
    }
    return new Set();
  });
  const toggleGroup = (key: string) => {
    setCollapsedGroupKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      try {
        window.localStorage.setItem(groupsKey, JSON.stringify([...next]));
      } catch {
        /* ignore */
      }
      return next;
    });
  };
  const currentRecord =
    openRecord && recordsPage?.items.find((r) => r.id === openRecord.id);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const toggleSelectAll = (allIds: string[], checked: boolean) => {
    setSelectedIds(checked ? new Set(allIds) : new Set());
  };
  const clearSelection = () => setSelectedIds(new Set());

  const handleBulkDelete = async () => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    if (!confirm(`Delete ${ids.length} record${ids.length === 1 ? "" : "s"}?`)) return;
    await bulkRecords.mutateAsync({
      operations: ids.map((id) => ({ op: "delete" as const, id })),
    });
    clearSelection();
  };

  const handleBulkSet = async (fieldId: string, value: FieldValue) => {
    const ids = Array.from(selectedIds);
    if (ids.length === 0) return;
    await bulkRecords.mutateAsync({
      operations: ids.map((id) => ({ op: "update" as const, id, values: { [fieldId]: value } })),
    });
    clearSelection();
  };

  if (tableLoading || viewLoading) {
    return (
      <div className="flex justify-center p-12">
        <Loader2 className="animate-spin text-text-muted" />
      </div>
    );
  }

  if (isClosedAnswer(tableError)) return <TableUnavailable />;

  if (viewError || !view) {
    const tableHref = `${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/data/${params.tableId}`;
    return (
      <div className="p-8 max-w-7xl">
        <p className="text-sm text-text">This view is not available to you.</p>
        <Link href={tableHref} className="text-sm text-accent hover:underline mt-2 inline-block">
          Back to table
        </Link>
      </div>
    );
  }

  if (!table) {
    return (
      <div className="flex justify-center p-12">
        <Loader2 className="animate-spin text-text-muted" />
      </div>
    );
  }

  const groupByOptions = table.fields
    .filter((f) => f.type === "select" || f.type === "text")
    .map((f) => ({ id: f.id, label: f.name }));
  const dateFieldOptions = table.fields
    .filter((f) => f.type === "date" || f.type === "datetime")
    .map((f) => ({ id: f.id, label: f.name }));

  return (
    <div className="p-8 max-w-7xl">
      <div className="mb-4">
        <Link
          href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/data`}
          className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-text no-underline"
        >
          <ArrowLeft size={12} /> All tables
        </Link>
        <h1 className="text-xl font-semibold text-text mt-2">{table.name}</h1>
      </div>

      <ViewSwitcher
        workspaceSlug={params.workspaceSlug}
        tableId={params.tableId}
        views={views ?? []}
        activeViewId={params.viewId}
        source={{ kind: "custom", id: params.tableId }}
        availableGroupByFields={groupByOptions}
        availableDateFields={dateFieldOptions}
        onCreate={async (data) => {
          const created = await createView.mutateAsync({
            source: { kind: "custom", id: params.tableId },
            name: data.name,
            type: data.type,
            config: data.config,
          });
          router.push(`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/data/${params.tableId}/${created.id}`);
        }}
        onDelete={(viewId) => {
          deleteView.mutate(viewId);
          if (viewId === params.viewId) {
            router.push(`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/data/${params.tableId}`);
          }
        }}
        mayDelete={(v) => administrator || v.createdById === me?.id}
        maySetPrivacy={(v) => v.createdById === me?.id}
        onDuplicate={(viewId) => duplicateView.mutate(viewId)}
        onTogglePrivacy={(v) =>
          updateView.mutate({
            viewId: v.id,
            patch: { privacy: v.privacy === "private" ? "workspace" : "private" },
          })
        }
      />

      <div className="mb-3 flex items-center justify-end gap-2">
        <QuickSearchBar value={searchQuery} onChange={setSearchQuery} />
        <button
          type="button"
          onClick={async () => {
            // 058 US 4 — export visible + filtered + sorted records as CSV.
            // Relation cells are resolved to the target row's primary-field
            // value via a one-shot fetch per linked table — falls back to raw
            // ids for any target the fetch can't reach.
            const fields = columnsOfView(view.config, table.fields);
            const records = rowsOfView(view.config, recordsPage?.items ?? [], table.fields);
            const relationLabels = await buildRelationLabelLookup(fields, records);
            const csv = recordsToCsv(fields, records, relationLabels, memberNames);
            const today = new Date().toISOString().slice(0, 10);
            downloadCsv(`${table.name} – ${view.name} – ${today}.csv`, csv);
          }}
          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-border text-text-muted hover:text-text hover:bg-surface-2 text-xs font-medium"
          title="Export the visible rows + columns as CSV"
        >
          Export CSV
        </button>
        <button
          type="button"
          onClick={() => setImportOpen(true)}
          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-border text-text-muted hover:text-text hover:bg-surface-2 text-xs font-medium"
          title="Import a CSV file as records"
        >
          Import CSV
        </button>
        <Refused reason={administrator ? undefined : "Only an owner or an admin can share a view."}><button
          ref={shareButtonRef}
          type="button"
          disabled={!administrator}
          onClick={() => setShareOpen(true)}
          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-border text-text-muted hover:text-text hover:bg-surface-2 text-xs font-medium disabled:opacity-50"
          title={administrator ? "Share this view via a public read-only link" : undefined}
        >
          Share
        </button></Refused>
        <button
          ref={viewSettingsButtonRef}
          type="button"
          onClick={() => setSettingsOpen(true)}
          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-border text-text-muted hover:text-text hover:bg-surface-2 text-xs font-medium"
          title="Edit filters, visible columns, and display options"
        >
          View settings
        </button>
        <button
          type="button"
          onClick={() => setRulesOpen(true)}
          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-md border border-border text-text-muted hover:text-text hover:bg-surface-2 text-xs font-medium"
        >
          Rules
        </button>
        <button
          ref={tableSettingsButtonRef}
          type="button"
          onClick={() => setTableSettingsOpen(true)}
          className="inline-flex items-center gap-1 px-2 py-1.5 rounded-md border border-border text-text-muted hover:text-text hover:bg-surface-2"
          title="Table settings (assignment, etc.)"
          aria-label="Table settings"
        >
          <Settings size={14} />
        </button>
      </div>

      <TableBulkToolbar
        fields={table.fields}
        selectedCount={selectedIds.size}
        onClear={clearSelection}
        onDelete={() => void handleBulkDelete()}
        onSet={(fieldId, value) => void handleBulkSet(fieldId, value)}
        workspaceId={workspaceId}
      />

      <ViewRenderer
        view={view}
        fields={table.fields}
        records={recordsPage?.items ?? []}
        searchQuery={searchQuery}
        collapsedGroupKeys={collapsedGroupKeys}
        onToggleGroup={toggleGroup}
        onColumnResize={(fieldId, widthPx) => {
          // 058 US 8 — persist drag-resize. View renderer fires once on pointerup
          // so this isn't spammed; we still write through directly.
          if (view.config.typeConfig.type !== "table") return;
          const next = {
            ...view.config,
            typeConfig: {
              ...view.config.typeConfig,
              columnWidths: { ...(view.config.typeConfig.columnWidths ?? {}), [fieldId]: widthPx },
            },
          };
          updateView.mutate({ viewId: view.id, patch: { config: next } });
        }}
        onAddFilter={(leaf) => {
          // 058 US 3 — append a FilterLeaf to the saved view filter.
          const next = {
            ...view.config,
            filter: {
              op: "and" as const,
              children: [...(view.config.filter?.children ?? []), leaf],
            },
          };
          updateView.mutate({ viewId: view.id, patch: { config: next } });
        }}
        onClearFieldFilter={(fieldId) => {
          // Strip every leaf for this fieldId, leaving others intact.
          const next = {
            ...view.config,
            filter: {
              op: "and" as const,
              children: (view.config.filter?.children ?? []).filter((l) => l.fieldId !== fieldId),
            },
          };
          updateView.mutate({ viewId: view.id, patch: { config: next } });
        }}
        workspaceId={workspaceId}
        availableTablesForRelation={availableTablesForRelation}
        onFieldCreate={(data) => createField.mutate(data)}
        onFieldRename={(fieldId, name) => updateField.mutate({ fieldId, patch: { name } })}
        onFieldDelete={(fieldId) => deleteField.mutate(fieldId)}
        onFieldEdit={(field) => setEditField(field)}
        onRecordCreate={(values) => createRecord.mutate(values as Record<string, FieldValue>)}
        onRecordPatch={(recordId, values) =>
          patchRecord.mutate({ recordId, values: values as Record<string, FieldValue> })
        }
        onRecordDelete={(recordId) => deleteRecord.mutate(recordId)}
        onRecordOpen={(record) => setOpenRecord(record)}
        selectedIds={selectedIds}
        onToggleSelect={toggleSelect}
        onToggleSelectAll={toggleSelectAll}
      />

      {currentRecord && (
        <RecordDetailDrawer
          record={currentRecord}
          fields={table.fields}
          workspaceSlug={params.workspaceSlug}
          {...(workspaceId ? { workspaceId } : {})}
          onClose={() => setOpenRecord(null)}
          onPatch={(values) =>
            patchRecord.mutate({ recordId: currentRecord.id, values })
          }
        />
      )}

      {editField && workspaceId && (
        <FieldEditDialog
          workspaceId={workspaceId}
          tableId={params.tableId}
          field={editField}
          open
          onClose={() => setEditField(null)}
        />
      )}

      {rulesOpen && (
        <TableRulesDialog
          tableId={params.tableId}
          fields={table.fields}
          onClose={() => setRulesOpen(false)}
        />
      )}

      {importOpen && (
        <ImportCsvDialog
          fields={table.fields}
          onClose={() => setImportOpen(false)}
          onCreateField={async ({ name, type }) => {
            const created = await createField.mutateAsync({
              name,
              type,
              config: { type } as never,
            });
            return created;
          }}
          onCommit={async (rows, importOptions) => {
            const ops = rows.map((values) => ({ op: "create" as const, values }));
            // Chunk to 200 per spec.
            let created = 0;
            let failed = 0;
            for (let i = 0; i < ops.length; i += 200) {
              const slice = ops.slice(i, i + 200);
              try {
                const result = await bulkRecords.mutateAsync({
                  operations: slice,
                  source: "csv_import",
                  autoCreateSelectOptions: importOptions.autoCreateSelectOptions,
                });
                const arr = result?.results ?? [];
                for (const r of arr) {
                  if (r.status === "ok") created++;
                  else failed++;
                }
                if (arr.length === 0) created += slice.length;
              } catch {
                failed += slice.length;
              }
            }
            return { created, failed };
          }}
        />
      )}

      <ShareViewDialog
        viewId={view.id}
        viewName={view.name}
        publicBaseUrl={typeof window !== "undefined" ? window.location.origin : ""}
        open={shareOpen}
        onOpenChange={setShareOpen}
        restoreFocusFallbackRef={shareButtonRef}
      />

      <ViewSettingsPanel
        view={view}
        fields={table.fields}
        {...(workspaceId ? { workspaceId } : {})}
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        restoreFocusFallbackRef={viewSettingsButtonRef}
        onSave={async ({ config }) => {
          await updateView.mutateAsync({ viewId: view.id, patch: { config } });
        }}
        publishing={publishing}
      />

      <EntitySettingsDialog
        title={`Table settings — ${table.name}`}
        open={tableSettingsOpen}
        onOpenChange={setTableSettingsOpen}
        restoreFocusFallbackRef={tableSettingsButtonRef}
      >
          <AssignedToCard
            workspaceCompanyId={workspace?.companyId ?? null}
            value={table.assignedToCompanyId}
            onSave={async (next) => {
              await updateTable.mutateAsync({ assignedToCompanyId: next });
            }}
          />
          <DeleteTableSection
            workspaceId={workspaceId ?? ""}
            workspaceSlug={params.workspaceSlug}
            companySlug={companySlug}
            tableId={params.tableId}
            tableName={table.name}
            recordCount={recordsPage && !recordsPage.nextCursor ? recordsPage.items.length : undefined}
            canDelete={administrator}
            onClose={() => setTableSettingsOpen(false)}
          />
      </EntitySettingsDialog>
    </div>
  );
}
