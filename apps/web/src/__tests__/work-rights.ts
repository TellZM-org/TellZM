import type { CapabilityValue } from "@axon/shared-types";
import type { CapabilitiesResponse } from "../hooks/useCapabilities";

/** The answer of `/workspaces/:id/my-capabilities` for a person with these rights for tasks, projects and sections. The rest is allowed. */
export const FULL_WORK = {
  create_tasks: true, edit_tasks: "workspace", delete_tasks: "workspace", edit_projects: "workspace", delete_projects: "workspace", manage_sections: "workspace",
} as const;

export function rightsAnswer(rights: Record<string, CapabilityValue> = {}, more: Partial<CapabilitiesResponse> = {}): CapabilitiesResponse {
  return {
    capabilities: { ...FULL_WORK, ...rights }, isGuest: false, personalRole: null, teamRoles: [], hasOpenProjects: true,
    teammateIds: [], myProjectIds: [], teamProjectIds: [], ...more,
  };
}
