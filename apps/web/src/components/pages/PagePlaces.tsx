"use client";

import { useState } from "react";
import Link from "next/link";
import * as Popover from "@radix-ui/react-popover";
import { Folder, Orbit, Pencil, Plus } from "lucide-react";
import type { PageDTO } from "@axon/shared-types";
import { useCompanySlug } from "../../hooks/useCompanySlug";
import { usePlacePage } from "../../hooks/usePages";
import { useProject, useProjects } from "../../hooks/useProjects";
import { useSpace, useSpaces } from "../../hooks/useSpaces";
import { ApiError } from "../../lib/api-client";
import { isClosedAnswer } from "../../lib/closed-answer";
import { PickList } from "./PickList";

type Page = Pick<PageDTO, "id" | "workspaceId" | "parentPageId" | "projectId" | "spaceId">;
type Kind = "project" | "space";

/** The project and the space of a page: where they lead, and for an editor the way to change them. */
export function PagePlaces({ page, workspaceSlug, readOnly, isGuest }: { page: Page; workspaceSlug: string; readOnly: boolean; isGuest: boolean }) {
  // A sub-page is always in the project of the page above it, and a guest changes nothing in projects.
  const projectFixed = readOnly || isGuest || page.parentPageId !== null;
  if (page.projectId === null && page.spaceId === null && readOnly) return null;
  return (
    <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
      <Place key="project" kind="project" page={page} workspaceSlug={workspaceSlug} fixed={projectFixed} />
      <Place key="space" kind="space" page={page} workspaceSlug={workspaceSlug} fixed={readOnly} />
    </div>
  );
}

function Place({ kind, page, workspaceSlug, fixed }: { kind: Kind; page: Page; workspaceSlug: string; fixed: boolean }) {
  const companySlug = useCompanySlug();
  const [open, setOpen] = useState(false);
  /** The project that was chosen and is not saved yet; null is "no project". */
  const [chosen, setChosen] = useState<{ id: string; name: string } | null | undefined>(undefined);
  const placePage = usePlacePage();
  const current = kind === "project" ? page.projectId : page.spaceId;
  // The place itself is asked for its name: the lists to choose from leave out archived projects, projects of
  // processes, and spaces in which the person has no role.
  const project = useProject(kind === "project" ? current ?? undefined : undefined);
  const space = useSpace(kind === "space" ? current ?? undefined : undefined);
  const place = kind === "project" ? project : space;
  const name = place.data?.name;
  const projects = useProjects(kind === "project" && open ? page.workspaceId : undefined);
  const spaces = useSpaces(kind === "space" && open ? page.workspaceId : undefined);
  const list = kind === "project" ? projects : spaces;
  const rows = list.data?.map(({ id, name }) => ({ id, name }));
  const Icon = kind === "project" ? Folder : Orbit;

  const close = () => {
    setOpen(false);
    setChosen(undefined);
  };
  const save = (id: string | null) =>
    placePage.mutate({ pageId: page.id, to: kind === "project" ? { projectId: id } : { spaceId: id } }, { onSuccess: close });
  // Another project means other readers, so that is said before it is saved. A space changes nobody's access.
  const choose = (row: { id: string; name: string } | null) => (kind === "project" ? setChosen(row) : save(row?.id ?? null));

  if (current === null && fixed) return null;
  return (
    <span className="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-text-muted">
      <Icon size={12} aria-hidden />
      {current !== null && (name !== undefined ? (
        <Link
          href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/${kind}s/${current}/pages`}
          title={`Pages of this ${kind}`}
          className="max-w-48 truncate text-text no-underline hover:text-accent"
        >
          {name}
        </Link>
      ) : (
        <span>{isClosedAnswer(place.error) ? `This ${kind} is no longer available` : place.isError ? `The ${kind} could not be loaded` : "…"}</span>
      ))}
      {!fixed && (
        <Popover.Root open={open} onOpenChange={(next) => { if (next) setOpen(true); else close(); placePage.reset(); }}>
          <Popover.Trigger asChild>
            {current === null ? (
              <button type="button" className="inline-flex items-center gap-1 hover:text-text"><Plus size={12} aria-hidden /> Add to {kind}</button>
            ) : (
              <button type="button" aria-label={`Change the ${kind} of this page`} className="p-0.5 hover:text-text"><Pencil size={11} aria-hidden /></button>
            )}
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Content align="start" sideOffset={6} className="z-50 w-72 rounded-md border border-border bg-surface p-1 shadow-lg">
              {chosen === undefined ? (
                <>
                  <PickList
                    label={`Search ${kind}s`}
                    rows={rows?.filter((row) => row.id !== current)}
                    failed={list.isError}
                    empty={`No other ${kind}.`}
                    busy={placePage.isPending}
                    onPick={(id) => { const row = rows?.find((r) => r.id === id); if (row) choose(row); }}
                  />
                  {current !== null && (
                    <button
                      type="button"
                      disabled={placePage.isPending}
                      onClick={() => choose(null)}
                      className="w-full rounded border-t border-border px-2 py-1.5 text-left text-xs text-text hover:bg-surface-2 disabled:opacity-50"
                    >
                      Remove from this {kind}
                    </button>
                  )}
                </>
              ) : (
                <div className="space-y-3 p-2">
                  <p className="text-xs text-text">
                    {chosen === null
                      ? "Everybody in this workspace, guests too, will be able to see this page and its sub-pages."
                      : `Only people who can open “${chosen.name}” will see this page and its sub-pages. People and links it is shared with keep it.`}
                  </p>
                  <div className="flex justify-end gap-2">
                    <button type="button" onClick={() => { setChosen(undefined); placePage.reset(); }} className="rounded-md px-2.5 py-1 text-xs text-text-muted hover:text-text">Back</button>
                    <button
                      type="button"
                      autoFocus
                      disabled={placePage.isPending}
                      onClick={() => save(chosen?.id ?? null)}
                      className="rounded-md bg-accent px-2.5 py-1 text-xs text-white hover:bg-accent-hover disabled:opacity-50"
                    >
                      {chosen === null ? "Remove" : "Save"}
                    </button>
                  </div>
                </div>
              )}
              {placePage.isError && (
                <p role="alert" className="px-2 py-1.5 text-xs text-danger">
                  {kind === "project" && placePage.error instanceof ApiError && placePage.error.status === 403
                    ? "You may not change the project of this page."
                    : placePage.error.message}
                </p>
              )}
            </Popover.Content>
          </Popover.Portal>
        </Popover.Root>
      )}
    </span>
  );
}
