"use client";

/**
 * useFormProcessAction — fire one of the five stage-button actions on a
 * form-process instance. Feature 054.
 *
 * POST /form-process-instances/:instanceId/actions/:actionType
 */

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import type { FormProcessActionType } from "@axon/shared-types";

type Input = {
  actionType: FormProcessActionType;
  nodeRef: string;
  reason?: string;
  comment?: string;
  values?: Record<string, unknown>;
  submissionId?: string;
};

type Output = {
  instanceId: string;
  status: string;
  activeNodeRefs: string[];
  fired: { actionType: FormProcessActionType; firedAt: string; byUserId: string };
};

export function useFormProcessAction(instanceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ actionType, ...body }: Input) =>
      api.post<Output>(`/form-process-instances/${instanceId}/actions/${actionType}`, body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["form-process", "instance", instanceId] });
      void qc.invalidateQueries({ queryKey: ["my-activities"] });
    },
  });
}
