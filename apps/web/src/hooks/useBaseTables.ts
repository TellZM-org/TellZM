"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import type {
  BaseTable,
  BaseField,
  FieldType,
  FieldTypeConfig,
  ProjectedRecord,
  FieldValue,
  FilterTree,
  SortSpec,
} from "@axon/shared-types";
import { api } from "../lib/api-client";
import { apiPath, pathSegment } from "../lib/api-path";

type TableListItem = BaseTable & { recordCount: number };

type RecordsPage = { items: ProjectedRecord[]; nextCursor: string | null };

export const baseKeys = {
  tables: (workspaceId: string) => ["base", "tables", workspaceId] as const,
  table: (tableId: string) => ["base", "table", tableId] as const,
  records: (tableId: string, filterKey: string, sortKey: string) =>
    ["base", "records", tableId, filterKey, sortKey] as const,
};

export function useBaseTables(workspaceId: string | undefined) {
  return useQuery({
    queryKey: baseKeys.tables(workspaceId ?? ""),
    queryFn: () => api.get<TableListItem[]>(apiPath`/workspaces/${workspaceId}/base-tables`),
    enabled: !!workspaceId,
  });
}

export function useBaseTable(tableId: string | undefined) {
  return useQuery({
    queryKey: baseKeys.table(tableId ?? ""),
    queryFn: () => api.get<BaseTable>(apiPath`/base-tables/${tableId}`),
    enabled: !!tableId,
  });
}

export function useCreateBaseTable(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { name: string; icon?: string | null; description?: string | null }) =>
      api.post<BaseTable>(apiPath`/workspaces/${workspaceId}/base-tables`, data),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: baseKeys.tables(workspaceId) });
    },
  });
}

export function useUpdateBaseTable(workspaceId: string, tableId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (patch: Partial<{ name: string; icon: string | null; description: string | null; primaryFieldId: string; assignedToCompanyId: string | null }>) =>
      api.patch<BaseTable>(apiPath`/base-tables/${tableId}`, patch),
    onSuccess: (table) => {
      qc.setQueryData(baseKeys.table(tableId), table);
      void qc.invalidateQueries({ queryKey: baseKeys.tables(workspaceId) });
    },
  });
}

export function useDeleteBaseTable(workspaceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (tableId: string) => api.delete<void>(apiPath`/base-tables/${tableId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: baseKeys.tables(workspaceId) });
    },
  });
}

// ─── Field mutations ───────────────────────────────────────

/** `tableId` in the call is for a table that was made a moment ago. */
export function useCreateBaseField(ownTableId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ tableId = ownTableId, ...data }: { tableId?: string; name: string; type: FieldType; config: FieldTypeConfig }) =>
      api.post<BaseField>(apiPath`/base-tables/${tableId}/fields`, data),
    onSuccess: (_field, { tableId = ownTableId }) => {
      void qc.invalidateQueries({ queryKey: baseKeys.table(tableId) });
      void qc.invalidateQueries({ queryKey: ["base", "table"] });
      void qc.invalidateQueries({ queryKey: ["base", "records", tableId] });
      void qc.invalidateQueries({ queryKey: ["space"] });
      void qc.invalidateQueries({ queryKey: ["spaces"] });
    },
  });
}

export function useUpdateBaseField(tableId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: {
      fieldId: string;
      patch: {
        name?: string;
        position?: number;
        type?: FieldType;
        config?: FieldTypeConfig;
        confirm?: boolean;
      };
    }) =>
      api.patch<
        | { dryRun: true; affectedRecordCount: number; quarantinedRecordCount: number; willCommit: false }
        | { dryRun: false; field: BaseField; affectedRecordCount: number; quarantinedRecordCount: number }
      >(apiPath`/base-fields/${data.fieldId}`, data.patch),
    onSuccess: (result) => {
      if (result.dryRun) return;
      void qc.invalidateQueries({ queryKey: baseKeys.table(tableId) });
      // Field config changes affect dependent surfaces (space fields with
      // resolved options, embedded views, etc.). Invalidate broadly.
      void qc.invalidateQueries({ queryKey: ["space"] });
      void qc.invalidateQueries({ queryKey: ["spaces"] });
      void qc.invalidateQueries({ queryKey: ["spaceEntries"] });
    },
  });
}

export function useDeleteBaseField(tableId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (fieldId: string) => api.delete<void>(apiPath`/base-fields/${fieldId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: baseKeys.table(tableId) });
      void qc.invalidateQueries({ queryKey: ["base", "records", tableId] });
      void qc.invalidateQueries({ queryKey: ["base", "table"] });
      void qc.invalidateQueries({ queryKey: ["space"] });
      void qc.invalidateQueries({ queryKey: ["spaces"] });
    },
  });
}

// ─── Record mutations ──────────────────────────────────────

function filterKey(filter: FilterTree | undefined): string {
  return filter ? JSON.stringify(filter) : "all";
}
function sortKey(sort: SortSpec | undefined): string {
  return sort ? JSON.stringify(sort) : "default";
}

export function useBaseRecords(
  tableId: string | undefined,
  opts: { filter?: FilterTree; sort?: SortSpec } = {},
) {
  const fk = filterKey(opts.filter);
  const sk = sortKey(opts.sort);
  return useQuery({
    queryKey: baseKeys.records(tableId ?? "", fk, sk),
    queryFn: () => {
      const params = new URLSearchParams();
      params.set("limit", "200");
      if (opts.filter) params.set("filter", encodeURIComponent(JSON.stringify(opts.filter)));
      if (opts.sort) params.set("sort", encodeURIComponent(JSON.stringify(opts.sort)));
      return api.get<RecordsPage>(`/base-tables/${pathSegment(tableId)}/records?${params.toString()}`);
    },
    enabled: !!tableId,
  });
}

export function useCreateBaseRecord(tableId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (values: Record<string, FieldValue>) =>
      api.post<ProjectedRecord>(apiPath`/base-tables/${tableId}/records`, { values }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["base", "records", tableId] });
    },
  });
}

export function usePatchBaseRecord(tableId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: { recordId: string; values: Record<string, FieldValue> }) =>
      api.patch<ProjectedRecord>(apiPath`/base-records/${data.recordId}`, { values: data.values }),
    onMutate: async (data) => {
      await qc.cancelQueries({ queryKey: ["base", "records", tableId] });
      const queries = qc.getQueriesData<RecordsPage>({ queryKey: ["base", "records", tableId] });
      for (const [key, page] of queries) {
        if (!page) continue;
        qc.setQueryData(key, {
          ...page,
          items: page.items.map((r) =>
            r.id === data.recordId ? { ...r, values: { ...r.values, ...data.values } } : r,
          ),
        });
      }
      return { queries };
    },
    onError: (_err, _data, ctx) => {
      if (ctx?.queries) {
        for (const [key, page] of ctx.queries) qc.setQueryData(key, page);
      }
    },
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["base", "records", tableId] });
    },
  });
}

export function useDeleteBaseRecord(tableId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (recordId: string) => api.delete<void>(apiPath`/base-records/${recordId}`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["base", "records", tableId] });
    },
  });
}

type BulkOp =
  | { op: "create"; values: Record<string, FieldValue> }
  | { op: "update"; id: string; values: Record<string, FieldValue> }
  | { op: "delete"; id: string };

export function useBulkBaseRecords(tableId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({
      operations,
      source,
      autoCreateSelectOptions,
    }: {
      operations: BulkOp[];
      source?: "csv_import";
      autoCreateSelectOptions?: boolean;
    }) =>
      api.post<{ results: Array<{ op: string; id: string | null; status: string; error?: string }> }>(
        `/base-records/bulk`,
        {
          sourceKind: "custom",
          sourceId: tableId,
          operations,
          ...(autoCreateSelectOptions ? { meta: { autoCreateSelectOptions: true } } : {}),
        },
        source ? { headers: { "X-Source": source } } : undefined,
      ),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["base", "records", tableId] });
      void qc.invalidateQueries({ queryKey: baseKeys.tables("") });
    },
  });
}

