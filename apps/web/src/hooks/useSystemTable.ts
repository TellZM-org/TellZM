"use client";

import { useQuery } from "@tanstack/react-query";
import type { BaseField, ProjectedRecord, SystemTableKey } from "@axon/shared-types";
import { api } from "../lib/api-client";

type SystemPage = {
  items: ProjectedRecord[];
  nextCursor: string | null;
  fields: BaseField[];
};

export function useSystemRecords(
  systemKey: SystemTableKey,
  workspaceId: string | undefined,
) {
  return useQuery({
    queryKey: ["base", "system", systemKey, workspaceId],
    queryFn: () =>
      api.get<SystemPage>(
        `/system-tables/${systemKey}/records?workspaceId=${workspaceId}&limit=200`,
      ),
    enabled: !!workspaceId,
  });
}
