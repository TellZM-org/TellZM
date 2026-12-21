"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import type { GtdTableDTO } from "@axon/shared-types";

export const gtdKeys = {
  table: () => ["myGtd"] as const,
  records: (tableId: string) => ["baseRecords", tableId] as const,
};

export function useGtd() {
  return useQuery({
    queryKey: gtdKeys.table(),
    queryFn: () => api.get<GtdTableDTO>("/my-gtd"),
  });
}

export function useQuickAddGtd() {
  const qc = useQueryClient();
  const { data: gtd } = useGtd();

  return useMutation({
    mutationFn: async (title: string) => {
      if (!gtd) throw new Error("GTD table not loaded");
      const table = await api.get<{ fields: Array<{ id: string; name: string }> }>(`/base-tables/${gtd.tableId}`);
      const fieldByName = new Map(table.fields.map((f) => [f.name, f.id]));

      const values: Record<string, unknown> = {};
      if (fieldByName.has("Title")) values[fieldByName.get("Title")!] = title;
      if (fieldByName.has("Status")) values[fieldByName.get("Status")!] = "todo";
      if (fieldByName.has("Priority")) values[fieldByName.get("Priority")!] = "none";

      return api.post(`/base-tables/${gtd.tableId}/records`, { values });
    },
    onSuccess: () => {
      if (gtd) {
        void qc.invalidateQueries({ queryKey: gtdKeys.records(gtd.tableId) });
        void qc.invalidateQueries({ queryKey: gtdKeys.table() });
        void qc.invalidateQueries({ queryKey: ["myWork"] });
      }
    },
  });
}
