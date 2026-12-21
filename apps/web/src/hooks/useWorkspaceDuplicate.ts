"use client";

import { useMutation, useQuery } from "@tanstack/react-query";
import { api } from "../lib/api-client";

export type EntityChoices = {
  roles: "skip" | "include";
  members: "skip" | "overlap_only";
  teams: "skip" | "structure" | "with_members";
  projects: "skip" | "structure_only" | "with_content";
  tables: "skip" | "structure_only" | "with_content";
  processes: "skip" | "structure_only" | "with_content";
  pages: "skip" | "structure_only" | "with_content";
  forms: "skip" | "structure_only" | "with_submissions";
  workflows: "skip" | "include";
  custom_fields: "skip" | "include";
  tags: "skip" | "include";
  calendars: "skip" | "structure_only" | "with_events";
  apps: "skip" | "structure_only" | "with_instances";
  whiteboards: "skip" | "with_content";
};

export const DEFAULT_ENTITY_CHOICES: EntityChoices = {
  roles: "include",
  members: "overlap_only",
  teams: "with_members",
  projects: "with_content",
  tables: "with_content",
  processes: "structure_only",
  pages: "with_content",
  forms: "structure_only",
  workflows: "include",
  custom_fields: "include",
  tags: "include",
  calendars: "structure_only",
  apps: "structure_only",
  whiteboards: "with_content",
};

export type DuplicateInput = {
  targetCompanyId: string;
  newName: string;
  newSlug?: string;
  entities: EntityChoices;
};

type JobStatusEnvelope = {
  status: "queued" | "active" | "completed" | "failed" | "delayed" | "waiting" | "paused" | "waiting-children" | "prioritized";
  progress?: { entitiesTotal: number; entitiesDone: number };
  result?: {
    jobId: string;
    status: "completed" | "partial_rewrites" | "failed";
    result?: {
      newWorkspaceId: string;
      report: {
        skippedMembers: Array<{ userId: string; reason: string }>;
        droppedLinks: Array<{ linkType: string; sourceId: string; reason: string }>;
      };
    };
    error?: { code: string; message: string };
  };
  failedReason?: string;
};

export function useDuplicateWorkspace(workspaceId: string) {
  return useMutation({
    mutationFn: async (input: DuplicateInput) => {
      const idempotencyKey =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `idem_${Math.random().toString(36).slice(2)}${Date.now()}`;
      return api.post<{ jobId: string; statusUrl: string }>(
        `/workspaces/${workspaceId}/duplicate`,
        input,
        { headers: { "Idempotency-Key": idempotencyKey } },
      );
    },
  });
}

export function useDuplicationJob(jobId: string | null) {
  return useQuery({
    queryKey: ["workspace-duplication-job", jobId],
    queryFn: () => api.get<JobStatusEnvelope>(`/jobs/${jobId}`),
    enabled: !!jobId,
    refetchInterval: (query) => {
      const data = query.state.data;
      if (!data) return 2000;
      if (data.status === "completed" || data.status === "failed") return false;
      return 2000;
    },
  });
}
