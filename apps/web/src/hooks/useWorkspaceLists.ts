"use client";

// List hooks for the workspace items the workflow pickers offer (spec 080 T046).
// The plain ones cache under the existing `qk` key of their list, so every
// consumer shares one entry. The paged ones (pages, page templates, records)
// walk `nextCursor` to the end, up to a cap, and report when the cap cut the list.
// The routes do not declare a response type here, so each row is checked at
// runtime: a row without the fields a picker needs is left out rather than trusted.

import { useQuery } from "@tanstack/react-query";
import { api } from "../lib/api-client";
import { apiPath } from "../lib/api-path";
import { qk } from "../lib/queryKeys";

export type NamedRow = { id: string; name: string };

export function isNamedRow(value: unknown): value is NamedRow {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    typeof value.id === "string" &&
    "name" in value &&
    typeof value.name === "string"
  );
}

/** The rows of a list response that carry a string id and name; anything else is dropped. */
export function namedRows(data: unknown): NamedRow[] {
  return Array.isArray(data) ? data.filter(isNamedRow) : [];
}

// ─── Paging ─────────────────────────────────────────────────────────────────

/** Most rows a picker reads from one paged list. */
export const PICKER_PAGE_CAP = 1000;

export type PagedList<T> = { items: T[]; truncated: boolean };

type Page = { items: unknown[]; nextCursor: string | null };

function readPage(value: unknown): Page {
  if (typeof value !== "object" || value === null) return { items: [], nextCursor: null };
  const items = "items" in value && Array.isArray(value.items) ? value.items : [];
  const nextCursor = "nextCursor" in value && typeof value.nextCursor === "string" ? value.nextCursor : null;
  return { items, nextCursor };
}

/**
 * Reads pages until the list has no `nextCursor`, keeping the rows `keep` accepts.
 * Stops at `cap` rows (`truncated` is then true when rows or pages were left
 * unread), and also when a page repeats the cursor it was asked with.
 */
export async function collectPages<T>(
  fetchPage: (cursor: string | null) => Promise<unknown>,
  keep: (row: unknown) => row is T,
  cap: number = PICKER_PAGE_CAP,
): Promise<PagedList<T>> {
  const items: T[] = [];
  let read = 0;
  let cursor: string | null = null;
  for (;;) {
    const page = readPage(await fetchPage(cursor));
    let dropped = false;
    for (const row of page.items) {
      if (read >= cap) {
        dropped = true;
        break;
      }
      read += 1;
      if (keep(row)) items.push(row);
    }
    if (page.nextCursor === null) return { items, truncated: dropped };
    if (read >= cap || page.nextCursor === cursor) return { items, truncated: true };
    cursor = page.nextCursor;
  }
}

/** A list read page by page: `path` may already carry a query string (`?limit=…`). */
export function usePagedList<T>(key: readonly unknown[], path: string | undefined, keep: (row: unknown) => row is T) {
  return useQuery({
    queryKey: key,
    queryFn: () =>
      collectPages(
        (cursor) => {
          const base = path ?? "";
          const suffix = cursor === null ? "" : `${base.includes("?") ? "&" : "?"}cursor=${encodeURIComponent(cursor)}`;
          return api.get(`${base}${suffix}`);
        },
        keep,
      ),
    enabled: path !== undefined,
  });
}

export function isPageRow(value: unknown): value is { id: string; title: string } {
  return typeof value === "object" && value !== null && "id" in value && typeof value.id === "string" && "title" in value && typeof value.title === "string";
}

export function isRecordRow(value: unknown): value is { id: string; values: Record<string, unknown> } {
  return (
    typeof value === "object" &&
    value !== null &&
    "id" in value &&
    typeof value.id === "string" &&
    "values" in value &&
    typeof value.values === "object" &&
    value.values !== null
  );
}

/** Every page of the workspace's pages (`GET /workspaces/:id/pages`), up to the cap. */
export function usePagedPages(workspaceId: string | undefined) {
  return usePagedList(
    ["picker", "pages", workspaceId ?? ""],
    workspaceId === undefined ? undefined : apiPath`/workspaces/${workspaceId}/pages`,
    isPageRow,
  );
}

/** Every page template the workspace may use, up to the cap. */
export function usePagedPageTemplates(workspaceId: string | undefined) {
  return usePagedList(
    ["picker", "page-templates", workspaceId ?? ""],
    workspaceId === undefined ? undefined : apiPath`/workspaces/${workspaceId}/page-templates`,
    isNamedRow,
  );
}

/** The records of a table, one page at a time from its first row, up to the cap. */
export function usePagedRecords(tableId: string | undefined) {
  return usePagedList(
    ["picker", "records", tableId ?? ""],
    tableId === undefined ? undefined : apiPath`/base-tables/${tableId}/records?limit=200`,
    isRecordRow,
  );
}

// ─── Single-response lists ──────────────────────────────────────────────────

/** The workspace's task tags (`GET /workspaces/:id/tags`). */
export function useTags(workspaceId: string | undefined) {
  return useQuery({
    queryKey: qk.tags(workspaceId ?? ""),
    queryFn: () => api.get(apiPath`/workspaces/${workspaceId}/tags`),
    enabled: !!workspaceId,
    select: namedRows,
  });
}

/** The workspace's workflows (`GET /workspaces/:id/workflows`). */
export function useWorkflows(workspaceId: string | undefined) {
  return useQuery({
    queryKey: qk.workflows(workspaceId ?? ""),
    queryFn: () => api.get(apiPath`/workspaces/${workspaceId}/workflows`),
    enabled: !!workspaceId,
    select: namedRows,
  });
}

/** The workspace's project templates (`GET /workspaces/:id/templates`). */
export function useProjectTemplates(workspaceId: string | undefined) {
  return useQuery({
    queryKey: qk.templates(workspaceId ?? ""),
    queryFn: () => api.get(apiPath`/workspaces/${workspaceId}/templates`),
    enabled: !!workspaceId,
    select: namedRows,
  });
}
