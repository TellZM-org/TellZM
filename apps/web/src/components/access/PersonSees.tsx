"use client";

import type { ProjectPerson } from "@axon/shared-types";
import { useAddProjectMember, useMayManageProjectMembers, useProjectPeople } from "../../hooks/useProjectPeople";
import { errorText } from "../../lib/api-client";
import { useToast } from "../ui/Toast";

/** What the person is chosen for: a task, several tasks, a section, or a mention in a comment. */
export type PersonPurpose = "task" | "tasks" | "section" | "mention";

/** What to say about a person who does not see the whole project (spec 086 T061), or null. */
export function personNote(person: ProjectPerson | undefined, purpose: PersonPurpose): string | null {
  if (person === undefined) return null;
  const forTask = purpose === "task" || purpose === "tasks";
  if (person.sees === "project") return forTask && !person.canBeAssigned ? "Cannot be given tasks" : null;
  if (purpose === "section") return "Cannot see this project";
  if (person.sees === "nothing") return "Cannot see projects";
  if (purpose === "mention") return "Sees only tasks assigned to them";
  return purpose === "tasks" ? "Will see only these tasks" : "Will see only this task";
}

/** Adds the person to the project. For people who may manage its members, and only where it opens the project. */
export function AddToProject({ projectId, userId, name }: { projectId: string; userId: string; name: string }) {
  const add = useAddProjectMember(projectId);
  const { toast } = useToast();
  return (
    <button
      type="button"
      aria-label={`Add ${name} to the project`}
      disabled={add.isPending}
      onClick={(event) => {
        event.stopPropagation();
        add.mutate(
          { userId, role: "MEMBER" },
          {
            onSuccess: () => toast("success", `${name} was added to the project`),
            onError: (error) => toast("error", errorText(error, `${name} could not be added to the project.`)),
          },
        );
      }}
      className="shrink-0 whitespace-nowrap rounded px-1.5 py-1 text-[11px] text-accent hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
    >
      Add to project
    </button>
  );
}

type Props = {
  /** Absent when the project is closed to the person who chooses: then nothing is said about the others. */
  projectId: string | undefined;
  workspaceId: string | undefined;
  people: { userId: string; name: string }[];
  purpose: PersonPurpose;
  onChoose: (userId: string) => void;
};

/** The people of a list to choose from, each with what they will see. */
export function PersonSees({ projectId, workspaceId, people, purpose, onChoose }: Props) {
  const sees = useProjectPeople(projectId);
  const mayAdd = useMayManageProjectMembers(projectId, workspaceId);
  return (
    <ul>
      {people.map(({ userId, name }) => {
        const person = sees.get(userId);
        const note = personNote(person, purpose);
        const closed = (purpose === "task" || purpose === "tasks") && person?.canBeAssigned === false;
        return (
          <li key={userId} className="flex items-center gap-1 pr-1">
            <button
              type="button"
              aria-disabled={closed}
              onClick={() => !closed && onChoose(userId)}
              className="flex min-w-0 flex-1 items-center gap-2 rounded-md px-3 py-1.5 text-left text-xs text-text transition-colors hover:bg-surface-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent aria-disabled:cursor-not-allowed"
            >
              <span aria-hidden className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-accent text-[10px] font-medium text-white">
                {name.charAt(0).toUpperCase()}
              </span>
              <span className="min-w-0">
                <span className={`block truncate ${closed ? "text-text-muted" : ""}`}>{name}</span>
                {note && <span className="block text-[11px] text-text-muted">{note}</span>}
              </span>
            </button>
            {projectId && mayAdd && person?.sees === "assigned_tasks_only" && (
              <AddToProject projectId={projectId} userId={userId} name={name} />
            )}
          </li>
        );
      })}
    </ul>
  );
}

type NotTold = { id: string; name: string | null };
type NotToldProps = { people: NotTold[]; projectId: string | undefined; workspaceId: string | undefined };

/** After a comment: the people it mentions who were not told, because they cannot open the task. */
export function NotToldNotice(props: NotToldProps) {
  return <div role="status">{props.people.length > 0 && <NotTold {...props} />}</div>;
}

function NotTold({ people, projectId, workspaceId }: NotToldProps) {
  const sees = useProjectPeople(projectId);
  const mayAdd = useMayManageProjectMembers(projectId, workspaceId);
  const names = people.map((person) => person.name ?? "Somebody");
  const all = names.length === 1 ? names[0] : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
  const addable = projectId && mayAdd ? people.filter((person) => sees.get(person.id)?.sees === "assigned_tasks_only") : [];
  return (
    <div className="mt-2 rounded-md border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-text">
      <p>
        {all} {people.length === 1 ? "was" : "were"} not told, because they cannot open this task. The comment is saved.
      </p>
      {projectId && addable.length > 0 && (
        <ul>
          {addable.map((person) => (
            <li key={person.id} className="mt-1 flex items-center gap-1">
              {person.name ?? "Somebody"}
              <AddToProject projectId={projectId} userId={person.id} name={person.name ?? "Somebody"} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
