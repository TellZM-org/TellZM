"use client";

/**
 * Who else has the page open live (spec 079, T043): up to five avatars, then
 * "+N" for the rest. One avatar per open tab, so the same person on a second
 * device is a second avatar. The colour is the person's (from their id, one of
 * eight), the same as their cursor's, computed here from the id. Each avatar is named for a screen reader.
 */
import type { LivePeer } from "./PageLiveProvider";
import { presenceColor } from "./presenceColor";

const SHOWN = 5;

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter((part) => part.length > 0);
  if (parts.length === 0) return "?";
  const first = Array.from(parts[0]!)[0] ?? "";
  const last = parts.length > 1 ? (Array.from(parts[parts.length - 1]!)[0] ?? "") : "";
  return (first + last).toUpperCase();
}

export function PagePresence({ peers }: { peers: LivePeer[] }) {
  if (peers.length === 0) return null;
  const shown = peers.slice(0, SHOWN);
  const more = peers.length - shown.length;
  return (
    <ul aria-label="Also on this page" className="flex items-center gap-1" data-page-presence="">
      {shown.map((peer) => (
        <li key={peer.clientId} className="list-none">
          <span
            role="img"
            aria-label={peer.name}
            title={peer.name}
            // The person's colour, from their id (never from what their tab sent): data, not a design token.
            style={{ backgroundColor: presenceColor(peer.id) }}
            className="inline-flex h-7 w-7 items-center justify-center rounded-full text-[11px] font-semibold text-white"
          >
            <span aria-hidden="true">{initials(peer.name)}</span>
          </span>
        </li>
      ))}
      {more > 0 && (
        <li className="list-none">
          <span
            role="img"
            aria-label={`${more} more ${more === 1 ? "person" : "people"}`}
            className="inline-flex h-7 w-7 items-center justify-center rounded-full border border-border bg-surface-2 text-[11px] font-semibold text-text"
          >
            <span aria-hidden="true">+{more}</span>
          </span>
        </li>
      )}
    </ul>
  );
}
