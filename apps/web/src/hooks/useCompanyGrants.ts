"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import type {
  CompanyAccessGrantDTO,
  CreateGrantInput,
  UpdateGrantInput,
} from "@axon/shared-types";

export const grantKeys = {
  issued: (companyId: string) => ["company-grants-issued", companyId] as const,
  held:   (companyId: string) => ["company-grants-held", companyId] as const,
};

export function useGrantsIssued(companyId: string | undefined) {
  return useQuery({
    queryKey: grantKeys.issued(companyId ?? ""),
    queryFn: () => api.get<CompanyAccessGrantDTO[]>(`/companies/${companyId}/grants`),
    enabled: !!companyId,
  });
}

export function useGrantsHeld(companyId: string | undefined) {
  return useQuery({
    queryKey: grantKeys.held(companyId ?? ""),
    queryFn: () => api.get<CompanyAccessGrantDTO[]>(`/companies/${companyId}/agency-access`),
    enabled: !!companyId,
  });
}

export function useCreateGrant(companyId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: CreateGrantInput) =>
      api.post<CompanyAccessGrantDTO>(`/companies/${companyId}/grants`, data),
    onSuccess: () => qc.invalidateQueries({ queryKey: grantKeys.issued(companyId) }),
  });
}

export function useUpdateGrant(companyId: string, grantId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: UpdateGrantInput) =>
      api.patch<CompanyAccessGrantDTO>(`/grants/${grantId}`, data),
    onSuccess: () => qc.invalidateQueries({ queryKey: grantKeys.issued(companyId) }),
  });
}

export function useRevokeGrant(companyId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (grantId: string) => api.delete(`/grants/${grantId}`),
    onSuccess: () => qc.invalidateQueries({ queryKey: grantKeys.issued(companyId) }),
  });
}
