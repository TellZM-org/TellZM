"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";

type PrefResponse = { key: string; value: unknown; updatedAt: string | null };

export function useUserPreference<T = unknown>(key: string | undefined) {
  return useQuery({
    queryKey: ["userPreference", key ?? ""],
    queryFn: () => api.get<PrefResponse>(`/user-preferences/${encodeURIComponent(key!)}`),
    enabled: !!key,
    select: (res) => (res.value as T) ?? null,
  });
}

export function useSetUserPreference() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ key, value }: { key: string; value: unknown }) =>
      api.put<PrefResponse>(`/user-preferences/${encodeURIComponent(key)}`, { value }),
    onMutate: async ({ key, value }) => {
      await qc.cancelQueries({ queryKey: ["userPreference", key] });
      const prev = qc.getQueryData<PrefResponse>(["userPreference", key]);
      qc.setQueryData<PrefResponse>(["userPreference", key], {
        key,
        value,
        updatedAt: new Date().toISOString(),
      });
      return { prev };
    },
    onError: (_err, { key }, ctx) => {
      if (ctx?.prev) qc.setQueryData(["userPreference", key], ctx.prev);
    },
    onSettled: (_data, _err, { key }) => {
      void qc.invalidateQueries({ queryKey: ["userPreference", key] });
    },
  });
}
