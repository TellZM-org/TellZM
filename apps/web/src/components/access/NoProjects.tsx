"use client";

import { Plus } from "lucide-react";
import { useMyCapabilities } from "../../hooks/useCapabilities";
import { useMe, useWorkspaceMembers } from "../../hooks/useWorkspace";
import { EmptyState } from "../ui/EmptyState";

const MAX_NAMES = 3;

function useHelpers(workspaceId: string | undefined): string {
  const { data: me } = useMe();
  const { data: members = [] } = useWorkspaceMembers(workspaceId);
  const names = members
    .filter((m) => m.status === "active" && (m.role === "OWNER" || m.role === "ADMIN") && m.userId !== me?.id)
    .flatMap((m) => (m.user?.name ? [m.user.name] : []))
    .slice(0, MAX_NAMES);
  const last = names.pop();
  if (last === undefined) return "an admin of this workspace";
  return names.length === 0 ? last : `${names.join(", ")} or ${last}`;
}

/** Why the person sees no project and who can help (FR-017). Null while that is unknown, and when a project is open to them. */
export function useNoProjectsText(workspaceId: string | undefined): { title: string; text: string; mayCreate: boolean } | null {
  const caps = useMyCapabilities(workspaceId);
  const helpers = useHelpers(caps.hasOpenProjects === false ? workspaceId : undefined);
  if (caps.hasOpenProjects !== false) return null;

  const scope = caps.getScope("view_projects");
  const mayCreate = caps.mayCreateProjects;
  if (scope === "none") {
    return { title: "Your role does not show projects", text: `If you need to see projects, ask ${helpers}.`, mayCreate };
  }
  if (scope === "workspace") {
    return {
      title: "No projects yet",
      text: mayCreate ? "Create the first project of this workspace to organize work." : `Nobody has created a project yet. Ask ${helpers}.`,
      mayCreate,
    };
  }
  const when = scope === "team" ? "you or somebody of your team is added to it" : "you are added to it";
  return {
    title: "No project is open to you yet",
    text: `You see a project when ${when}. Ask ${helpers}${mayCreate ? ", or create your own" : ""}.`,
    mayCreate,
  };
}

/** In place of an empty list of projects or tasks. Renders nothing when a project is open to the person. */
export function NoProjects({ workspaceId, onCreate }: { workspaceId: string | undefined; onCreate?: () => void }) {
  const why = useNoProjectsText(workspaceId);
  if (why === null) return null;
  return (
    <EmptyState
      title={why.title}
      description={why.text}
      action={
        why.mayCreate && onCreate ? (
          <button
            type="button"
            onClick={onCreate}
            className="inline-flex items-center gap-1.5 rounded-lg bg-accent px-3 py-1.5 text-sm text-white hover:bg-accent-hover"
          >
            <Plus size={14} aria-hidden /> New project
          </button>
        ) : undefined
      }
    />
  );
}
