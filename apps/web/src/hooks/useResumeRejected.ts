"use client";

/**
 * useResumeRejected — flip a REJECTED instance back to ACTIVE. Feature 054.
 * Authorization: caller must equal `instance.triggeredById` (server-enforced).
 */

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";

type Output = {
  instanceId: string;
  status: "ACTIVE";
  activeNodeRefs: string[];
  resumedAt: string;
};

export function useResumeRejected(instanceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.post<Output>(`/form-process-instances/${instanceId}/resume`),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["form-process", "instance", instanceId] });
      void qc.invalidateQueries({ queryKey: ["my-activities"] });
    },
  });
}
