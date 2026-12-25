"use client";

import Link from "next/link";
import { taskPath } from "@axon/shared-types";
import type { RunListItem } from "../../../hooks/useWorkflowRuns";

// The item a run acted on (spec 080, FR-029): its title, linked to the task when it can be opened.
// Any other kind shows its title alone.

export type RunItemLinkProps = {
  item: RunListItem["item"];
  /** The company prefix of the address; "" for the legacy address. */
  companySlug: string;
  workspaceSlug: string;
};

/** The words for the item: the title, or what is known when there is no title. */
export function itemText(item: RunListItem["item"]): string {
  if (item.closed) return "An item you cannot open";
  if (item.kind === "none") return "\u2014";
  if (item.title === null) return "Item no longer exists";
  return item.title;
}

/** The task's address, or null when the item is not a task or is closed to the reader. */
export function itemHref(item: RunListItem["item"], companySlug: string, workspaceSlug: string): string | null {
  if (item.kind !== "task" || item.title === null || item.id === null) return null;
  return taskPath(workspaceSlug, item.id, companySlug);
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
