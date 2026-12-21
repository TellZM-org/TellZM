"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import type { PersonalWorkspaceDTO } from "@axon/shared-types";

export function usePersonalWorkspace() {
  return useQuery({
    queryKey: ["personalWorkspace"],
    queryFn: () => api.get<PersonalWorkspaceDTO>("/my-workspace"),
  });
}
