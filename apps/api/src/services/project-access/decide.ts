import type { ProjectScope } from "@axon/shared-types";

// The rule of spec 086: which projects a person sees. Pure, so that the daily use, the overview before a change and the
// check before a self-hosted upgrade give the same answer. Facts come from facts.ts.

export type ProjectFacts = {
  /** Owner of the workspace: sees every project, whatever the role says. */
  isWorkspaceOwner: boolean;
  /** The widest value of "View Projects" among the roles of the person. */
  scope: ProjectScope;
  /** Projects in which the person is a member. */
  memberOf: ReadonlySet<string>;
  /** Projects in which an active teammate is a member. Filled only for the setting "team". */
  teammatesMemberOf: ReadonlySet<string>;
  /** Explicit permissions of the person or one of their teams. */
  grants: { all: boolean; projectIds: ReadonlySet<string> };
};

export type ProjectDecision = { all: true } | { all: false; projectIds: string[] };

/** Every project of the workspace, by role or by a grant for all of them. */
export function seesAllProjects(facts: Pick<ProjectFacts, "isWorkspaceOwner" | "scope" | "grants">): boolean {
  return facts.isWorkspaceOwner || facts.scope === "workspace" || facts.grants.all;
}

/** What opens single projects to somebody who does not see all of them. */
function openedBy({ scope, grants, memberOf, teammatesMemberOf }: ProjectFacts): ReadonlySet<string>[] {
  if (scope === "team") return [grants.projectIds, memberOf, teammatesMemberOf];
  return scope === "own" ? [grants.projectIds, memberOf] : [grants.projectIds];
}

export function decideOpenProjects(facts: ProjectFacts): ProjectDecision {
  if (seesAllProjects(facts)) return { all: true };
  const open = new Set<string>();
  for (const ids of openedBy(facts)) for (const id of ids) open.add(id);
  return { all: false, projectIds: [...open].sort() };
}

/** Whether one project is open. */
export function opensProject(facts: ProjectFacts, projectId: string): boolean {
  return seesAllProjects(facts) || openedBy(facts).some((ids) => ids.has(projectId));
}

/** Whether a task in a closed project opens by being assigned. Not for a role that shows no projects (FR-006). */
export function mayHaveAssignedTasks(facts: Pick<ProjectFacts, "isWorkspaceOwner" | "scope">): boolean {
  return facts.isWorkspaceOwner || facts.scope !== "none";
}
