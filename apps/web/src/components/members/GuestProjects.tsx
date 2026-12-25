"use client";

import { useState } from "react";
import { useProjects } from "../../hooks/useProjects";

/** So many projects fit without a field to search in them. */
const SEARCH_FROM = 9;

/** The projects a guest is added to on accepting (spec 086, FR-016). Offers those whose members the person may manage. */
export function GuestProjectPicker({
  workspaceId,
  chosen,
  onChange,
}: {
  workspaceId: string;
  chosen: string[];
  onChange: (projectIds: string[]) => void;
}) {
  const { data, isLoading, isError } = useProjects(workspaceId);
  const [search, setSearch] = useState("");
  const projects = (data ?? []).filter((project) => project.canManageMembers);
  const shown = projects.filter((project) => project.name.toLowerCase().includes(search.trim().toLowerCase()));

  return (
    <fieldset className="mt-3 rounded-md border border-border p-3">
      <legend className="px-1 text-xs font-medium text-text">Projects the guest will see</legend>
      {isLoading && <p className="text-xs text-text-muted">Loading projects…</p>}
      {isError && <p role="alert" className="text-xs text-danger">The projects could not be loaded. Try again in a moment.</p>}
      {data && projects.length === 0 && (
        <p className="text-xs text-text-muted">There is no project whose members you may manage.</p>
      )}
      {projects.length >= SEARCH_FROM && (
        <input
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Search projects"
          aria-label="Search projects"
          className="mb-2 w-full rounded-md border border-border bg-surface-2 px-2 py-1 text-xs text-text placeholder:text-text-muted focus:border-accent focus:outline-none"
        />
      )}
      {projects.length > 0 && (
        <div className="max-h-48 space-y-1 overflow-y-auto">
          {shown.map((project) => (
            <label key={project.id} className="flex cursor-pointer items-center gap-2 text-sm text-text">
              <input
                type="checkbox"
                checked={chosen.includes(project.id)}
                onChange={(e) => onChange(e.target.checked ? [...chosen, project.id] : chosen.filter((id) => id !== project.id))}
                className="rounded border-border accent-accent"
              />
              <span className="truncate">{project.name}</span>
            </label>
          ))}
          {shown.length === 0 && <p className="text-xs text-text-muted">No project matches.</p>}
        </div>
      )}
      <p role="status" className="mt-2 text-xs text-text-muted">
        {chosen.length === 0
          ? "No project is chosen. The guest will see no project until somebody adds them to one."
          : `${chosen.length} ${chosen.length === 1 ? "project" : "projects"} chosen. Guests can view and change nothing.`}
      </p>
    </fieldset>
  );
}

/** The projects of an open invitation, in the list of members. */
export function invitedProjectsText(projects: { name: string }[], closed: number): string {
  if (projects.length === 0 && closed === 0) return "No project chosen";
  const others = closed > 0 ? [`${closed} you cannot open`] : [];
  return `Projects: ${[...projects.map((project) => project.name), ...others].join(", ")}`;
}
