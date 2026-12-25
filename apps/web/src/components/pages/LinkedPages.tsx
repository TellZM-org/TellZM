"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import * as Popover from "@radix-ui/react-popover";
import { FileText, Files, Link2, Loader2, Plus } from "lucide-react";
import { useCompanySlug } from "../../hooks/useCompanySlug";
import { useAllPages, useCreatePage, useLinkedPages, usePlacePage, type PagePlace, type PageRow } from "../../hooks/usePages";
import { ApiError } from "../../lib/api-client";
import { PickList } from "./PickList";

type Props = {
  workspaceId: string | undefined;
  workspaceSlug: string;
  place: PagePlace;
  /** May this person add pages here? The server asks again. */
  canAdd: boolean;
};

const secondary =
  "inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-border text-text hover:bg-surface-2 transition-colors";

/** The pages that are linked to a project or a space. The link itself is changed on the page (`PagePlaces`). */
export function LinkedPages({ workspaceId, workspaceSlug, place, canAdd }: Props) {
  const router = useRouter();
  const companySlug = useCompanySlug();
  const { data, isLoading, isError } = useLinkedPages(workspaceId, place);
  const createPage = useCreatePage(workspaceId ?? "");
  const linkTo = place.kind === "project" ? { projectId: place.id } : { spaceId: place.id };
  const hrefOf = (pageId: string) => `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/pages/${pageId}`;
  const pages = topOf(data?.items ?? []);

  return (
    <div className="h-full overflow-y-auto p-6">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <h2 className="text-lg font-semibold text-text flex items-center gap-2">
          <Files size={18} aria-hidden /> Pages
        </h2>
        {canAdd && workspaceId && (
          <div className="flex items-center gap-2">
            <LinkExisting workspaceId={workspaceId} place={place} />
            <button
              type="button"
              disabled={createPage.isPending}
              onClick={() => createPage.mutate({ title: "Untitled", ...linkTo }, { onSuccess: (page) => router.push(hrefOf(page.id)) })}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-accent text-white hover:bg-accent-hover transition-colors disabled:opacity-50"
            >
              <Plus size={14} aria-hidden /> New page
            </button>
          </div>
        )}
      </div>

      {createPage.isError && <p role="alert" className="mb-3 text-xs text-danger">{createPage.error.message}</p>}

      {isLoading || !workspaceId ? (
        <div className="flex justify-center py-8"><Loader2 className="animate-spin text-text-muted" aria-label="Loading pages" /></div>
      ) : isError ? (
        <p role="alert" className="text-sm text-danger">The pages could not be loaded. Try again in a moment.</p>
      ) : pages.length === 0 ? (
        <p className="text-sm text-text-muted">
          No pages linked to this {place.kind} yet.{canAdd && " Create one or link an existing page above."}
        </p>
      ) : (
        <>
          <PageTree pages={pages} hrefOf={hrefOf} />
          {data?.truncated && <p className="mt-3 text-xs text-text-muted">Only the first 1,000 pages are shown.</p>}
        </>
      )}
    </div>
  );
}

/** Pages that stand below another page of the list are shown there, not a second time at the top. */
export function topOf(pages: PageRow[]): PageRow[] {
  const below = new Set<string>();
  const collect = (page: PageRow) => {
    for (const child of page.childPages ?? []) {
      below.add(child.id);
      collect(child);
    }
  };
  pages.forEach(collect);
  return pages.filter((page) => !below.has(page.id));
}

function PageTree({ pages, hrefOf }: { pages: PageRow[]; hrefOf: (pageId: string) => string }) {
  return (
    <ul className="space-y-1">
      {pages.map((page) => (
        <li key={page.id}>
          <Link
            href={hrefOf(page.id)}
            className="flex items-center gap-2 px-3 py-2 bg-surface rounded-lg border border-border hover:border-accent transition-colors no-underline"
          >
            <span className="w-4 shrink-0 text-center text-sm leading-none" aria-hidden>
              {page.icon ?? <FileText size={14} className="text-text-muted" />}
            </span>
            <span className="truncate text-sm font-medium text-text">{page.title || "Untitled"}</span>
          </Link>
          {(page.childPages?.length ?? 0) > 0 && (
            <div className="mt-1 ml-6"><PageTree pages={page.childPages ?? []} hrefOf={hrefOf} /></div>
          )}
        </li>
      ))}
    </ul>
  );
}

function LinkExisting({ workspaceId, place }: { workspaceId: string; place: PagePlace }) {
  const [open, setOpen] = useState(false);
  const { data, isError } = useAllPages(open ? workspaceId : undefined);
  const placePage = usePlacePage();
  // A page has one project and one space, so a page that already has one is changed on the page itself. A sub-page is in
  // the project of the page above it.
  const free = data?.items.filter((page) => (place.kind === "project" ? page.projectId === null && page.parentPageId === null : page.spaceId === null));

  return (
    <Popover.Root open={open} onOpenChange={(next) => { setOpen(next); placePage.reset(); }}>
      <Popover.Trigger asChild>
        <button type="button" className={secondary}><Link2 size={14} aria-hidden /> Link existing</button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content align="end" sideOffset={4} className="z-50 w-80 rounded-md border border-border bg-surface shadow-lg p-1">
          {place.kind === "project" && (
            <p className="px-2 py-1.5 text-xs text-text-muted">
              Only people who can open this project will see a linked page and its sub-pages. People and links it is shared with keep it.
            </p>
          )}
          <PickList
            label="Search pages"
            rows={free?.map((page) => ({ id: page.id, name: page.title || "Untitled" }))}
            failed={isError}
            empty="No page left to link."
            busy={placePage.isPending}
            onPick={(pageId) =>
              placePage.mutate(
                { pageId, to: place.kind === "project" ? { projectId: place.id } : { spaceId: place.id } },
                { onSuccess: () => setOpen(false) },
              )
            }
          />
          {data?.truncated && (
            <p className="px-2 py-1.5 text-xs text-text-muted">Only the first 1,000 pages are listed. Any other page can be linked on the page itself.</p>
          )}
          {placePage.isError && (
            <p role="alert" className="px-2 py-1.5 text-xs text-danger">
              {placePage.error instanceof ApiError && placePage.error.status === 403 ? "You can only link a page that you may edit." : placePage.error.message}
            </p>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
