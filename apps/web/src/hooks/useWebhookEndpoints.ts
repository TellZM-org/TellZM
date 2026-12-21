"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import { apiPath } from "../lib/api-path";
import { qk } from "../lib/queryKeys";

/** A webhook endpoint as the list returns it (the secret is never sent). */
export type WebhookEndpointSummary = {
  id: string;
  name: string;
  url: string | null;
  events: string[];
  isInbound: boolean;
  isActive: boolean;
  requireSignature: boolean;
  createdAt: string;
};

/**
 * The workspace's webhook endpoints (spec 080 T046). The list carries both
 * directions, so `direction` filters it on the client: "in" keeps the inbound
 * endpoints, "out" the outbound ones. Without it, every endpoint is returned.
 * Inactive endpoints are always left out: a workflow cannot use them.
 */
export function useWebhookEndpoints(workspaceId: string | undefined, direction?: "in" | "out") {
  return useQuery({
    queryKey: qk.webhookEndpoints(workspaceId ?? ""),
    queryFn: () => api.get<WebhookEndpointSummary[]>(apiPath`/workspaces/${workspaceId}/webhook-endpoints`),
    enabled: !!workspaceId,
    select: (endpoints) => {
      const active = endpoints.filter((endpoint) => endpoint.isActive);
      if (direction === undefined) return active;
      const wantInbound = direction === "in";
      return active.filter((endpoint) => endpoint.isInbound === wantInbound);
    },
  });
}
