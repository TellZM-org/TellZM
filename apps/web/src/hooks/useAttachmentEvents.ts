"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "../lib/api-client";

export type AttachmentEvent = {
  id: string;
  instanceId: string;
  stageRef: string;
  fieldKey: string;
  action: "added" | "removed" | "replaced";
  fileId: string;
  fileName: string;
  mimeType: string;
  size: number;
  dataUrl?: string | null;
  storageUrl?: string | null;
  byUserId?: string | null;
  byUserName?: string | null;
  createdAt: string;
};

const keys = {
  list: (instanceId: string) => ["attachment-events", instanceId] as const,
};

export function useAttachmentEvents(instanceId: string | undefined) {
  return useQuery({
    queryKey: keys.list(instanceId ?? ""),
    queryFn: () => api.get<AttachmentEvent[]>(`/form-process-instances/${instanceId}/attachments`),
    enabled: !!instanceId,
  });
}

export function useRecordAttachmentEvent(instanceId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: {
      stageRef: string;
      fieldKey: string;
      action: "added" | "removed" | "replaced";
      file: {
        fileId: string;
        fileName: string;
        mimeType: string;
        size: number;
        dataUrl?: string;
        storageUrl?: string;
      };
    }) => api.post<{ id: string }>(`/form-process-instances/${instanceId}/attachments`, body),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: keys.list(instanceId) });
    },
  });
}
