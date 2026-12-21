"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";

export function useAcceptPrefills(instanceId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (nodeRef: string) =>
      api.post<{
        instanceId: string;
        nodeRef: string;
        accepted: true;
        acceptedAt: string;
        acceptedById: string;
      }>(`/form-process-instances/${instanceId}/nodes/${nodeRef}/accept-prefills`),
    onSuccess: () => {
      // Refresh the instance detail so the banner disappears + form unlocks.
      void qc.invalidateQueries({ queryKey: ["form-process", "instance", instanceId ?? ""] });
      // Also invalidate review-document so the new "prefill_accepted" event shows up.
      void qc.invalidateQueries({ queryKey: ["review-document", "instance", instanceId ?? ""] });
    },
  });
}
