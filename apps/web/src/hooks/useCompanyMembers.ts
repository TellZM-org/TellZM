"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { withConfirmation } from "../lib/access-loss";
import { api } from "../lib/api-client";
import type { InviteDelivery } from "../lib/invite-delivery-message";
import type {
  AddCompanyMemberInput,
  CompanyMemberDTO,
  ConfirmLeavingInput,
  UpdateCompanyMemberInput,
} from "@axon/shared-types";

export const memberKeys = {
  list: (companyId: string) => ["companyMembers", companyId] as const,
};

export function useCompanyMembers(companyId: string | undefined) {
  return useQuery({
    queryKey: memberKeys.list(companyId ?? ""),
    queryFn: () => api.get<CompanyMemberDTO[]>(`/companies/${companyId}/members`),
    enabled: !!companyId,
  });
}

/**
 * Invite an existing account to the company by user id (spec 078 T238: the
 * direct add is gone — the person accepts before joining). The API answers
 * `{ member, pending }` where `pending` is always true, and 409
 * SEAT_CHARGE_CONFIRMATION_REQUIRED (T229) when the invite adds a billed
 * seat; re-send with `confirmSeatCharge: true` after showing the cost.
 */
export function useAddCompanyMember(companyId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: AddCompanyMemberInput) =>
      api.post<{ member: CompanyMemberDTO; pending: boolean }>(
        `/companies/${companyId}/members`,
        data,
      ),
    onSuccess: () => qc.invalidateQueries({ queryKey: memberKeys.list(companyId) }),
  });
}

export function useUpdateCompanyMember(companyId: string, userId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: UpdateCompanyMemberInput) =>
      api.patch<CompanyMemberDTO>(`/companies/${companyId}/members/${userId}`, data),
    onSuccess: () => qc.invalidateQueries({ queryKey: memberKeys.list(companyId) }),
  });
}

export function useRemoveCompanyMember(companyId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ userId, ...confirmation }: ConfirmLeavingInput & { userId: string }) =>
      api.delete(withConfirmation(`/companies/${companyId}/members/${userId}`, confirmation)),
    onSuccess: () => qc.invalidateQueries({ queryKey: memberKeys.list(companyId) }),
  });
}

/**
 * Resend a pending (or expired) company invite (spec 078 T145): a resend
 * issues a NEW token — the previous link dies — and moves the expiry 14 days
 * out. The API allows at most 3 resends a day per target (429
 * RATE_LIMIT_EXCEEDED).
 */
export function useResendCompanyInvite(companyId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (userId: string) =>
      api.post<{ ok: boolean; email: string } & InviteDelivery>(
        `/companies/${companyId}/members/${userId}/resend-invite`,
      ),
    onSuccess: () => {
      if (companyId) void qc.invalidateQueries({ queryKey: memberKeys.list(companyId) });
    },
  });
}
