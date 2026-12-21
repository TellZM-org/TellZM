"use client";

import { useEffect, useState, useCallback } from "react";

/**
 * Two-way bind the `?entry=<id>` URL query param to a state value so
 * opening an entry produces a shareable URL and direct links restore the
 * detail view. Uses `window.history.replaceState` (no scroll, no re-render
 * round-trip through the Next router) for snappy updates.
 */
export function useEntryUrlParam(paramName = "entry"): [string | null, (id: string | null) => void] {
  const [id, setId] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    return new URLSearchParams(window.location.search).get(paramName);
  });

  // Pick up back/forward navigation that changes the param externally.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onPop = () => {
      const next = new URLSearchParams(window.location.search).get(paramName);
      setId(next);
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, [paramName]);

  const update = useCallback(
    (next: string | null) => {
      setId(next);
      if (typeof window === "undefined") return;
      const p = new URLSearchParams(window.location.search);
      if (next) p.set(paramName, next);
      else p.delete(paramName);
      const qs = p.toString();
      const url = `${window.location.pathname}${qs ? `?${qs}` : ""}${window.location.hash}`;
      window.history.replaceState(null, "", url);
    },
    [paramName],
  );

  return [id, update];
}
