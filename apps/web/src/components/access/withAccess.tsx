"use client";

import type { ComponentType } from "react";
import { useParams } from "next/navigation";
import { Lock } from "lucide-react";
import { capabilityName, type Capability } from "@axon/shared-types";
import { useMyCapabilities } from "../../hooks/useCapabilities";
import { useWorkspaceBySlug } from "../../hooks/useWorkspace";
import { isShownTo } from "../../lib/nav-items";
import { EmptyState } from "../ui/EmptyState";

type Needs = { capability: Capability; notForGuests?: never } | { notForGuests: true; capability?: never };

/**
 * Around a list that the menu does not offer without a right, for whoever comes by an address (spec 088): the server
 * refuses the list, and "nothing here yet" with buttons to make something would be wrong. The page shows until the
 * rights are known.
 */
export function withAccess<P extends object>(needs: Needs, Page: ComponentType<P>): ComponentType<P> {
  return function PageWithAccess(props: P) {
    const params = useParams<{ workspaceSlug?: string }>();
    const { data: workspace } = useWorkspaceBySlug(params?.workspaceSlug);
    const { data } = useMyCapabilities(workspace?.id);
    if (!data || isShownTo(needs, { capabilities: data.capabilities, isGuest: data.isGuest === true })) return <Page {...props} />;
    return (
      <div role="alert" className="flex h-full items-center justify-center px-6">
        <EmptyState
          icon={<Lock size={40} strokeWidth={1.5} aria-hidden />}
          title={needs.capability ? `Your role does not include "${capabilityName(needs.capability)}"` : "Guests cannot open this"}
          description="If you need it, ask an admin of the workspace."
        />
      </div>
    );
  };
}
