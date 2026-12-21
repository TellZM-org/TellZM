"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import { qk } from "../lib/queryKeys";

export type OptionalServices = {
  mail: string | null;
  googleSheets: string | null;
};

/** How long a signed-in tab keeps the last answer before refetching. */
const STALE_MS = 30 * 60 * 1000;

export function useOptionalServices() {
  return useQuery({
    queryKey: qk.optionalServices(),
    queryFn: () => api.get<OptionalServices>("/optional-services"),
    staleTime: STALE_MS,
  });
}
