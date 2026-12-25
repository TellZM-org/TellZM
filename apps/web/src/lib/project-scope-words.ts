import type { ProjectScope } from "@axon/shared-types";

/** What each choice of the role setting "View Projects" opens (spec 086, FR-018). The same words as the help page. */
export const PROJECT_SCOPE_WORDS: Record<ProjectScope, string> = {
  none: "None: no projects",
  own: "Own only: projects they were added to",
  team: "Team: also projects of their teammates",
  workspace: "Workspace: every project",
};

/** What the choice means for tasks that are assigned to the person in a project that stays closed. */
export function assignedTasksNote(scope: ProjectScope): string | null {
  if (scope === "workspace") return null;
  return scope === "none"
    ? "Projects they were added to are hidden too, and nobody can assign a task to them."
    : "In other projects, they see only the tasks assigned to them.";
}

export const PROJECT_ACCESS_HELP = "/docs/help/who-can-see-a-project";
