import { SCOPE_ORDER, capabilityToScope, type CapabilityScope, type CapabilityValue } from "./permissions.js";

// Who may change tasks, projects and sections (spec 088, contracts/task-rights.md). One rule for the server and the
// screens: the server asks it in services/project-access, the web in useWorkRights. Whether something is open at all is
// decided before, by "View Projects" (spec 086).

export const WORK_RIGHTS = [
  "create_tasks", "edit_tasks", "delete_tasks", "edit_projects", "delete_projects", "manage_sections",
] as const;

export type WorkRight = (typeof WORK_RIGHTS)[number];

/** How far each right of a person reaches. "Create Tasks" is yes or no: "workspace" or "none". */
export type WorkScopes = Record<WorkRight, CapabilityScope>;

export type WorkPerson = {
  userId: string;
  /** The owner of the workspace has every right, whatever role is stored. */
  isWorkspaceOwner: boolean;
  scopes: WorkScopes;
  /** Active members who share a team of this workspace with the person. */
  teammates: ReadonlySet<string>;
};

/** The six rights of a stored role. A missing or unknown value is no right. */
export function workScopesOf(capabilities: unknown): WorkScopes {
  const stored = (capabilities !== null && typeof capabilities === "object" ? capabilities : {}) as Record<string, unknown>;
  const scopes = {} as WorkScopes;
  for (const right of WORK_RIGHTS) {
    const value = stored[right];
    const known = typeof value === "boolean" || (typeof value === "string" && value in SCOPE_ORDER);
    scopes[right] = known ? capabilityToScope(value as CapabilityValue) : "none";
  }
  return scopes;
}

/** Roles add up: the widest value counts. */
export function widestScopes(a: WorkScopes, b: WorkScopes): WorkScopes {
  const scopes = {} as WorkScopes;
  for (const right of WORK_RIGHTS) scopes[right] = SCOPE_ORDER[a[right]] >= SCOPE_ORDER[b[right]] ? a[right] : b[right];
  return scopes;
}

/** Whether the right counts for everything that is open, so that nobody has to look whose it is. */
export function reachesAll(person: WorkPerson, right: WorkRight): boolean {
  return person.isWorkspaceOwner || person.scopes[right] === "workspace";
}

/**
 * May the person do this with something that belongs to these people? One of them is enough.
 *   editing a task: its creator, its assignee and the assignees of the tasks above it
 *   deleting a task: its creator
 *   projects and sections: the owners of the project
 *   creating a task: nobody has to be named
 */
export function mayWork(person: WorkPerson, right: WorkRight, belongsTo: Iterable<string | null | undefined>): boolean {
  if (reachesAll(person, right)) return true;
  const scope = person.scopes[right];
  if (scope === "none") return false;
  for (const id of belongsTo) {
    if (!id) continue;
    if (id === person.userId || (scope === "team" && person.teammates.has(id))) return true;
  }
  return false;
}

const DOING: Record<WorkRight, { what: string; things: string }> = {
  create_tasks: { what: "adding", things: "tasks" },
  edit_tasks: { what: "editing", things: "tasks" },
  delete_tasks: { what: "deleting", things: "tasks" },
  edit_projects: { what: "editing", things: "projects" },
  delete_projects: { what: "deleting", things: "projects" },
  manage_sections: { what: "changing", things: "sections" },
};

/** Why something is refused, in plain words (FR-033). Only for things that are open to the person. */
export function refusalText(right: WorkRight, scope: CapabilityScope): string {
  const { what, things } = DOING[right];
  if (scope === "own") {
    return right === "manage_sections"
      ? "Your role allows changing sections only in your own projects."
      : `Your role allows ${what} only your own ${things}.`;
  }
  if (scope === "team") {
    return right === "manage_sections"
      ? "Your role allows changing sections only in projects of your team."
      : `Your role allows ${what} only ${things} of your team.`;
  }
  return `Your role does not include ${what} ${things}.`;
}

const REFUSALS: ReadonlySet<string> = new Set(
  WORK_RIGHTS.flatMap((right) => (["none", "own", "team"] as const).map((scope) => refusalText(right, scope))),
);

/** Is this the sentence of a missing right? So the screens show it in one place, whatever route gave the answer. */
export function isWorkRefusal(message: unknown): boolean {
  return typeof message === "string" && REFUSALS.has(message);
}
