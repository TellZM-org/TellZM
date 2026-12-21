"use client";

/**
 * Where the page's content stands, in the page header: being saved, saved,
 * waiting for the network, or not editable by this person.
 *
 * The visible text follows every state. A screen reader is told only what
 * matters to it (phase 6 fix round 1, M4): a change to or from "Offline",
 * "Session ended" and "Read-only", and the first "Saved" after "Offline" or
 * "Session ended". The ordinary Saving…/Saved of every pause in typing is not
 * announced.
 *
 * "Session ended" (T101): the sign-in ended (a 401, or nobody signed in) while
 * something is not stored. It is not "Offline": the network is fine, and only
 * signing in again lets the save go on.
 */
import { useEffect, useRef, useState } from "react";

export type SaveState = "saving" | "saved" | "offline" | "signedOut" | "readonly";

const TEXT: Readonly<Record<SaveState, string>> = {
  saving: "Saving…",
  saved: "Saved",
  offline: "Offline",
  signedOut: "Session ended",
  readonly: "Read-only",
};

const TONE: Readonly<Record<SaveState, string>> = {
  saving: "text-text-muted",
  saved: "text-text-muted",
  offline: "text-warning",
  signedOut: "text-warning",
  readonly: "text-text-muted",
};

const NOTABLE: ReadonlySet<SaveState> = new Set(["offline", "signedOut", "readonly"]);

export function SaveStatus({ state }: { state: SaveState }) {
  const previous = useRef<SaveState>(state);
  /** Set by "Offline" or "Session ended"; the next "Saved" is announced and clears it. */
  const afterError = useRef(false);
  const [announcement, setAnnouncement] = useState("");

  useEffect(() => {
    const before = previous.current;
    previous.current = state;
    if (before === state) return;
    if (state === "offline" || state === "signedOut") afterError.current = true;
    if (NOTABLE.has(state) || NOTABLE.has(before)) {
      setAnnouncement(TEXT[state]);
      if (state === "saved") afterError.current = false;
      return;
    }
    if (state === "saved" && afterError.current) {
      afterError.current = false;
      setAnnouncement(TEXT[state]);
    }
  }, [state]);

  return (
    <>
      <span data-save-state={state} className={`text-xs whitespace-nowrap ${TONE[state]}`}>
        {TEXT[state]}
      </span>
      <span role="status" aria-live="polite" className="sr-only">
        {announcement}
      </span>
    </>
  );
}
