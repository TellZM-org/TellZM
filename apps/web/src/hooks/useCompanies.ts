"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import type { CompanyDTO, CreateCompanyInput, UpdateCompanyInput } from "@axon/shared-types";

export const companyKeys = {
  list: () => ["companies"] as const,
  detail: (id: string) => ["companies", id] as const,
};

export function useMyCompanies() {
  return useQuery({
    queryKey: companyKeys.list(),
    queryFn: () => api.get<CompanyDTO[]>("/companies"),
  });
}

export function useCompany(companyId: string | undefined) {
  return useQuery({
    queryKey: companyKeys.detail(companyId ?? ""),
    queryFn: () => api.get<CompanyDTO>(`/companies/${companyId}`),
    enabled: !!companyId,
  });
}

export function useCreateCompany() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateCompanyInput) => api.post<CompanyDTO>("/companies", data),
    onSuccess: () => qc.invalidateQueries({ queryKey: companyKeys.list() }),
  });
}

export function useUpdateCompany(companyId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: UpdateCompanyInput) => api.patch<CompanyDTO>(`/companies/${companyId}`, data),
    onSuccess: (data) => {
      qc.setQueryData(companyKeys.detail(companyId), data);
      qc.invalidateQueries({ queryKey: companyKeys.list() });
    },
  });
}
