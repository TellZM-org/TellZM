"use client";

import { useState } from "react";
import { Loader2, Search } from "lucide-react";

type Props = {
  /** The name of the search field. */
  label: string;
  /** Undefined while they are loading. */
  rows: { id: string; name: string }[] | undefined;
  failed?: boolean;
  empty: string;
  busy?: boolean;
  onPick: (id: string) => void;
};

/** Names to search and choose one from, inside a popover. */
export function PickList({ label, rows, failed, empty, busy, onPick }: Props) {
  const [query, setQuery] = useState("");
  const wanted = query.trim().toLowerCase();
  const found = rows?.filter((row) => row.name.toLowerCase().includes(wanted));
  return (
    <>
      <div className="flex items-center gap-1.5 px-2 py-1.5 border-b border-border">
        <Search size={13} className="text-text-muted shrink-0" aria-hidden />
        <input
          autoFocus
          aria-label={label}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={`${label}…`}
          className="flex-1 min-w-0 bg-transparent text-xs text-text placeholder:text-text-muted focus:outline-none"
        />
      </div>
      <div className="max-h-64 overflow-y-auto py-1">
        {failed ? (
          <p role="alert" className="px-2 py-3 text-xs text-danger text-center">The list could not be loaded.</p>
        ) : !found ? (
          <div className="flex justify-center py-4"><Loader2 size={14} className="animate-spin text-text-muted" aria-label="Loading" /></div>
        ) : found.length === 0 ? (
          <p className="px-2 py-3 text-xs text-text-muted text-center">{wanted ? "Nothing found." : empty}</p>
        ) : (
          found.map((row) => (
            <button
              key={row.id}
              type="button"
              disabled={busy}
              onClick={() => onPick(row.id)}
              className="w-full truncate rounded px-2 py-1.5 text-left text-xs text-text hover:bg-surface-2 focus-visible:bg-surface-2 disabled:opacity-50"
            >
              {row.name}
            </button>
          ))
        )}
      </div>
    </>
  );
}
