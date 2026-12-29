"use client";

import { useCallback, useMemo } from "react";
import { outOfReach } from "../lib/right-reasons";
import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import { useMe } from "./useWorkspace";
import { type CapabilityScope, type CapabilityValue, capabilityToBool, capabilityToScope, SCOPE_ORDER } from "@axon/shared-types";

export type CapabilitiesResponse = {
  capabilities: Record<string, CapabilityValue>;
  personalRole: { id: string; name: string } | null;
  teamRoles: Array<{ teamId: string; teamName: string; roleId: string; roleName: string }>;
  /** Is there a project the person can open (spec 086)? */
  hasOpenProjects: boolean;
  isGuest?: boolean;
  /** Filled where a right reaches "own" or "team" (spec 088): people of a common team, and the open projects that I or they own. */
  teammateIds?: string[];
  myProjectIds?: string[];
  teamProjectIds?: string[];
  /** The owner and whoever holds the built-in role Admin: for what has no right of its own (spec 088). */
  administrator?: boolean;
  /** An administrator from whose role nothing was taken away: export and copy of the whole workspace. */
  fullRights?: boolean;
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

  const teammateIds = query.data?.teammateIds;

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
     * reaches every item, "team" what I or a teammate made, "own" what I made,
     * "none" nothing. Whatever the screen does not know yet (the maker, who I am,
     * my teammates) is left to the server, and its refusal is shown.
     */
    const mayChange = (name: string, makerId: string | null | undefined, myId: string | undefined): boolean => {
      const scope = getScope(name);
      if (scope === "none") return false;
      if (scope === "workspace" || makerId === undefined || myId === undefined) return true;
      if (makerId === myId) return true;
      if (scope === "own") return false;
      return teammateIds === undefined || (makerId !== null && teammateIds.includes(makerId));
    };

    /** Creating needs a role that shows projects too: with "None", the new project would be closed to its maker (spec 086). */
    const mayCreateProjects = hasCapability("create_projects") && getScope("view_projects") !== "none";

    return { hasCapability, getScope, hasScope, mayChange, mayCreateProjects };
  }, [capabilities, teammateIds]);

  return {
    ...query,
    capabilities,
    personalRole: query.data?.personalRole ?? null,
    teamRoles: query.data?.teamRoles ?? [],
    /** Undefined until the answer is there. */
    hasOpenProjects: query.data?.hasOpenProjects,
    administrator: query.data?.administrator === true,
    fullRights: query.data?.fullRights === true,
    ...helpers,
  };
}

/**
 * For a list: why my role does not reach the item that somebody made, or undefined when it does (spec 088). `things` says
 * what they are, as in "routines".
 */
export function useReach(workspaceId: string | undefined, capability: string, things: string): (makerId: string | null | undefined) => string | undefined {
  const { isPending, mayChange, getScope } = useMyCapabilities(workspaceId);
  const { data: me } = useMe();
  const myId = me?.id;
  return useCallback(
    (makerId) => (isPending || mayChange(capability, makerId, myId) ? undefined : outOfReach(getScope(capability), things)),
    [isPending, mayChange, getScope, capability, things, myId],
  );
}

/** May I change an item that `makerId` made? Asks with my role's scope; see `mayChange`. */
export function useMayChange(workspaceId: string | undefined, capability: string, makerId: string | null | undefined): boolean {
  const caps = useMyCapabilities(workspaceId);
  const { data: me } = useMe();
  if (caps.isPending) return true;
  return caps.mayChange(capability, makerId, me?.id);
}
