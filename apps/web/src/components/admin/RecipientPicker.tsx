"use client";

import { useEffect, useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { api } from "../../lib/api-client";
import type { ReassignmentCandidate, ReassignmentCandidatesResponse } from "@axon/shared-types";

type Props = {
  departingUserId: string;
  departingUserName: string;
  value: string;
  onChange: (userId: string) => void;
  label: string;
};

/**
 * Searchable recipient picker for the archive-user reassignment flow.
 *
 * Candidates are scoped server-side to users who share at least one active
 * workspace with the departing user (see reassignment-candidates.service.ts).
 * That scoping means a real colleague who shares no workspace with the
 * departing user is simply absent from results — which reads exactly like
 * broken search unless the UI says so. This component states the scoping
 * up front, spells out empty results explicitly, and surfaces "shares N of
 * M workspaces" so it's visible when picking someone still leaves part of
 * the departing user's work behind.
 *
 * Renders inside ArchiveUserDialog, which already scopes its own
 * QueryClient (the `(admin)` route tree has none above it) — this component
 * must not create a second one, it just uses useQuery from the inherited
 * context.
 */
export function RecipientPicker({ departingUserId, departingUserName, value, onChange, label }: Props) {
  const [term, setTerm] = useState("");
  const [debounced, setDebounced] = useState("");
  // Captured at the moment the admin picks a recipient — candidate fields
  // *and* the departing user's total workspace count as of that moment
  // (`totalAtSelection`). Both the "shares N of M" line and the
  // partial-coverage warning are rendered from this captured pair, never
  // from the live query, because the live query's `total` is only
  // trustworthy while `query.data` exists: on a *later* search that 404s,
  // 500s, or is simply still in flight, `query.data` for that new debounced
  // key is `undefined` (placeholderData only fills in for a `pending`
  // status, not `error`), so a live `total` would silently read 0 and both
  // the "of M" text and the `sharedWorkspaceCount < total` warning check
  // would go wrong or disappear — while `selected` and `value` are
  // completely unaffected by the new query's outcome. Freezing both halves
  // of the pair together is what makes the display correct regardless of
  // what the *next* search does.
  const [selected, setSelected] = useState<(ReassignmentCandidate & { totalAtSelection: number }) | null>(null);

  // Debounce only; this is not data fetching, which React Query owns below.
  useEffect(() => {
    const t = setTimeout(() => setDebounced(term), 250);
    return () => clearTimeout(t);
  }, [term]);

  const query = useQuery({
    queryKey: ["admin", "reassignment-candidates", departingUserId, debounced],
    queryFn: () => {
      const params = new URLSearchParams({ limit: "20" });
      if (debounced) params.set("search", debounced);
      return api.get<ReassignmentCandidatesResponse>(
        `/admin/users/${departingUserId}/reassignment-candidates?${params.toString()}`,
      );
    },
    // Keeps the previous page's results visible while a new search is in
    // flight, purely so the results list doesn't flash empty on every
    // keystroke. This is a UX smoothing device only — it does not apply on
    // an errored fetch (placeholderData is dropped once a query resolves to
    // `error`), so nothing below that needs to be correct on failure may
    // rely on it. See the `selected` comment above for how that's handled.
    placeholderData: keepPreviousData,
  });

  const total = query.data?.departingUserWorkspaceCount ?? 0;

  // Prefer the candidate+total captured at selection time so the
  // selected-recipient display survives the current query changing
  // underneath it — whether that's a new result page, a failed refetch, or
  // a still-pending one. Only fall back to the live results — e.g. on first
  // mount with a pre-filled `value` this component didn't itself set — when
  // nothing has been captured yet, or the parent's `value` has since
  // diverged from it. That fallback only fires while `query.data` already
  // exists (a match requires it), so `total` is trustworthy there too.
  const chosenFromResults = query.data?.candidates.find((c) => c.id === value);
  const displayed =
    value === ""
      ? null
      : selected && selected.id === value
        ? selected
        : chosenFromResults
          ? { ...chosenFromResults, totalAtSelection: total }
          : null;

  const handleSelect = (c: ReassignmentCandidate) => {
    setSelected({ ...c, totalAtSelection: total });
    onChange(c.id);
  };

  return (
    <div className="flex flex-col gap-1 max-w-[55%]">
      <input
        aria-label={label}
        placeholder="Search by name or email…"
        value={term}
        onChange={(e) => setTerm(e.target.value)}
        className="px-2 py-1 text-xs bg-bg border border-border rounded text-text focus:outline-none focus:border-accent"
      />

      {/* The scoping is stated, so an absent colleague does not read as broken search. */}
      <p className="text-[10px] text-text-muted">
        Only people who share a workspace with {departingUserName} can receive their work.
      </p>

      {query.isFetching && <p className="text-[10px] text-text-muted">Searching…</p>}
      {query.isError && (
        <p className="text-[10px] text-danger">
          {query.error instanceof Error ? query.error.message : "Could not load candidates"}
        </p>
      )}

      {query.data && query.data.candidates.length === 0 && (
        <p className="text-[10px] text-text-muted">
          {debounced
            ? `No one matching that shares a workspace with ${departingUserName}.`
            : `No one shares a workspace with ${departingUserName}.`}{" "}
          {query.data.departingUserWorkspaces.length === 0 ? (
            // Deliberately not "does not belong to any workspace": every user has a
            // personal workspace, which is excluded here because no one else can ever
            // join it. Saying they belong to none would be false and would send an
            // admin looking for a workspace list that does not exist.
            `${departingUserName} has no workspace that anyone else can join, so no one can receive their work.`
          ) : (
            <>
              To hand work over, add someone to one of {departingUserName}&apos;s workspaces first
              (if you have permission there):{" "}
              {query.data.departingUserWorkspaces.map((w, i) => (
                <span key={w.id}>
                  {i > 0 && ", "}
                  <a href={`/${w.slug}/settings/members`} target="_blank" rel="noreferrer" className="underline">
                    {w.name}
                    <span className="sr-only"> (opens in a new tab)</span>
                  </a>
                </span>
              ))}
              .
            </>
          )}
        </p>
      )}

      <div role="radiogroup" aria-label={label} className="flex flex-col gap-1">
        {query.data?.candidates.map((c) => (
          <button
            key={c.id}
            type="button"
            role="radio"
            onClick={() => handleSelect(c)}
            aria-checked={c.id === value}
            className={`text-left text-xs px-2 py-1 rounded border ${
              c.id === value ? "border-accent text-text" : "border-transparent text-text-muted"
            }`}
          >
            {c.name ?? c.email}
            <span className="ml-2 text-[10px]">
              shares {c.sharedWorkspaceCount} of {total} workspace{total === 1 ? "" : "s"}
              {c.sharedWorkspaceCount < total ? " — the rest will not move" : ""}
            </span>
          </button>
        ))}
      </div>

      {displayed && (
        <p className="text-[10px] text-text">
          Selected: {displayed.name ?? displayed.email} — shares {displayed.sharedWorkspaceCount} of{" "}
          {displayed.totalAtSelection} workspace{displayed.totalAtSelection === 1 ? "" : "s"}
        </p>
      )}

      {displayed && displayed.missingWorkspaces.length > 0 && (
        <p className="text-[10px] text-warning">
          {displayed.name ?? displayed.email} is not in{" "}
          {displayed.missingWorkspaces.map((w, i) => (
            <span key={w.id}>
              {i > 0 && ", "}
              <a
                href={`/${w.slug}/settings/members`}
                target="_blank"
                rel="noreferrer"
                className="underline"
              >
                {w.name}
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
            </span>
          ))}
          ; work there stays with {departingUserName}. You can add or reactivate them there if you
          have permission in {displayed.missingWorkspaces.length === 1 ? "that workspace" : "those workspaces"}.
        </p>
      )}
    </div>
  );
}
