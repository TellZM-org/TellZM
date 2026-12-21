"use client";

import Link from "next/link";
import type { RunListItem } from "../../../hooks/useWorkflowRuns";

// The item a run acted on (spec 080, FR-029): its title, linked to the task on its board when the
// link can be built. The address follows the same shape as the radar's task links
// (`/<company>/<workspace>/projects/<project>/board?task=<id>`). Only tasks get a link; any other
// kind shows its title alone.

export type RunItemLinkProps = {
  item: RunListItem["item"];
  /** The company prefix of the address; "" for the legacy address. */
  companySlug: string;
  workspaceSlug: string;
};

/** The words for the item: the title, or what is known when there is no title. */
export function itemText(item: RunListItem["item"]): string {
  if (item.kind === "none") return "\u2014";
  if (item.title === null) return "Item no longer exists";
  return item.title;
}

/** The task's board address, or null when the item is not a task or its project is not known. */
export function itemHref(item: RunListItem["item"], companySlug: string, workspaceSlug: string): string | null {
  if (item.kind !== "task" || item.title === null || item.id === null || item.projectSlug === null) return null;
  return `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/projects/${item.projectSlug}/board?task=${encodeURIComponent(item.id)}`;
}

export function RunItemLink({ item, companySlug, workspaceSlug }: RunItemLinkProps) {
  const text = itemText(item);
  const href = itemHref(item, companySlug, workspaceSlug);
  if (href === null) return <span>{text}</span>;
  return (
    <Link href={href} className="text-accent hover:text-accent-hover">
      {text}
    </Link>
  );
}
