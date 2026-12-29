"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { ChevronDown, ChevronRight } from "lucide-react";
import type { ProjectAccessReason, ProjectPerson } from "@axon/shared-types";
import { personName } from "../../lib/person-name";
import { PROJECT_ACCESS_HELP } from "../../lib/project-scope-words";

const REASONS: Record<ProjectAccessReason, string> = {
  owner: "owns the workspace",
  member: "member of the project",
  role: "their role shows every project",
  team: "a teammate is a member of the project",
  grant: "it was shared with them or their team",
};

/** Under the members of a project: who else sees it, and why (spec 086 T068, FR-019). */
export function AlsoSeeProject({ people, memberIds }: { people: Iterable<ProjectPerson>; memberIds: ReadonlySet<string> }) {
  const [open, setOpen] = useState(false);
  const listId = useId();
  const others = [...people].filter((person) => person.sees === "project" && !memberIds.has(person.userId));
  if (others.length === 0) return null;
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <div className="border-t border-border px-5 py-3">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1 rounded text-xs text-text-muted hover:text-text focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
      >
        <Chevron size={14} aria-hidden />
        {others.length === 1 ? "1 more person sees this project" : `${others.length} more people see this project`}
      </button>
      <div id={listId} hidden={!open}>
        <ul className="mt-2 max-h-60 space-y-1 overflow-y-auto">
          {others.map((person) => (
            <li key={person.userId} className="text-xs text-text">
              {personName(person)}
              <span className="text-text-muted">: {person.because.map((reason) => REASONS[reason]).join(", ")}</span>
            </li>
          ))}
        </ul>
        <Link href={PROJECT_ACCESS_HELP} target="_blank" className="mt-2 inline-block text-xs text-accent hover:text-accent-hover">
          Who can see a project
        </Link>
      </div>
    </div>
  );
}
