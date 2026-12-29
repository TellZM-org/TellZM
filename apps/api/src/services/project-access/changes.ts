/**
 * How the services tell open screens that somebody's projects changed (spec 086, contracts/realtime.md).
 *
 * Call it after the commit of everything that changes who sees which project: a role or its setting, a team, members of
 * a project, a grant, an agency's access, an assignee, a new, moved or deleted project. When it settles, the live rooms
 * fit the new state; send the event of the same change afterwards, so that a new assignee gets it.
 *
 * It never rejects and never fails the write it follows. A call that somebody forgot is made up for within a minute.
 * Services must not import the socket plugin, so the plugin puts its listener here. Without live updates nothing happens.
 */
export type ChangedAccess = {
  workspaceId: string;
  /** Whose projects can have changed. Everybody when left out: a role, a team or a project reaches teammates, too. */
  userIds?: readonly (string | null | undefined)[];
  /** A role, or who holds one, changed: open screens ask for the rights again, also when no project opens or closes (spec 088). */
  rights?: true;
};

type Listener = (change: { workspaceId: string; userIds?: string[]; rights?: true }) => Promise<void>;
let listener: Listener | null = null;

export function setProjectAccessListener(next: Listener | null): void {
  listener = next;
}

/** True while `candidate` is the installed one: a plugin that stops removes only its own. */
export function isProjectAccessListener(candidate: Listener): boolean {
  return listener === candidate;
}

export async function projectAccessChanged(change: ChangedAccess): Promise<void> {
  try {
    const rights = change.rights === undefined ? {} : { rights: change.rights };
    if (change.userIds === undefined) await listener?.({ workspaceId: change.workspaceId, ...rights });
    else {
      const userIds = change.userIds.filter((userId) => typeof userId === "string");
      if (userIds.length > 0) await listener?.({ workspaceId: change.workspaceId, userIds, ...rights });
    }
  } catch {
    // The write is done; the check every minute corrects the rooms.
  }
}
