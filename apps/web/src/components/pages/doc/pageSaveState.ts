"use client";

/**
 * The save state the page header shows, as the page's editor reports it
 * (spec 079, phase 6 fix round 2, R3). Null until the editor (or the earlier
 * saver it waits for) has said something: before anything is known the status
 * is empty, never "Saved". A state reported for another page is not shown.
 */
import { useCallback, useState } from "react";
import type { SaveState } from "./SaveStatus";

export function usePageSaveState(pageId: string): [SaveState | null, (state: SaveState) => void] {
  const [reported, setReported] = useState<{ pageId: string; state: SaveState } | null>(null);
  const report = useCallback((state: SaveState) => setReported({ pageId, state }), [pageId]);
  return [reported !== null && reported.pageId === pageId ? reported.state : null, report];
}
