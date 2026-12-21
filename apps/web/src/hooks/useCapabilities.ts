"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import { useMe } from "./useWorkspace";
import { type CapabilityScope, type CapabilityValue, capabilityToBool, capabilityToScope, SCOPE_ORDER } from "@axon/shared-types";

type CapabilitiesResponse = {
  capabilities: Record<string, CapabilityValue>;
  personalRole: { id: string; name: string } | null;
  teamRoles: Array<{ teamId: string; teamName: string; roleId: string; roleName: string }>;
};

export const capabilityKeys = {
  mine: (workspaceId: string) => ["myCapabilities", workspaceId] as const,
};

export function useMyCapabilities(workspaceId: string | undefined) {
  const query = useQuery({
    queryKey: capabilityKeys.mine(workspaceId ?? ""),
    queryFn: () =>
      api.get<CapabilitiesResponse>(
        `/workspaces/${workspaceId}/my-capabilities`,
      ),
    enabled: !!workspaceId,
  });

  const capabilities = query.data?.capabilities ?? {};

  const helpers = useMemo(() => {
    const hasCapability = (name: string): boolean => {
      const val = capabilities[name];
      if (val === undefined) return false;
      return capabilityToBool(val);
    };

    const getScope = (name: string): CapabilityScope => {
      const val = capabilities[name];
      if (val === undefined) return "none";
      return capabilityToScope(val);
    };

    const hasScope = (name: string, requiredScope: CapabilityScope): boolean => {
      const userScope = getScope(name);
      return SCOPE_ORDER[userScope] >= SCOPE_ORDER[requiredScope];
    };

    /**
     * May I change this item? The same question the server asks: "workspace"
     * reaches every item, "own" what I made, "none" nothing. "team" depends on
     * teams the screen does not know, so the server decides and its refusal is
     * shown. An item whose maker is unknown is left to the server too.
     */
    const mayChange = (name: string, makerId: string | null | undefined, myId: string | undefined): boolean => {
      const scope = getScope(name);
      if (scope === "none") return false;
      if (scope !== "own" || makerId === undefined) return true;
      return !!myId && makerId === myId;
    };

    return { hasCapability, getScope, hasScope, mayChange };
  }, [capabilities]);

  return {
    ...query,
    capabilities,
    personalRole: query.data?.personalRole ?? null,
    teamRoles: query.data?.teamRoles ?? [],
    ...helpers,
  };
}

/** May I change an item that `makerId` made? Asks with my role's scope; see `mayChange`. */
export function useMayChange(workspaceId: string | undefined, capability: string, makerId: string | null | undefined): boolean {
  const caps = useMyCapabilities(workspaceId);
  const { data: me } = useMe();
  if (caps.isPending) return true;
  return caps.mayChange(capability, makerId, me?.id);
}
