"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useUser } from "@edition/auth";
import {
  applyTheme,
  readOsPrefersDark,
  resolveTheme,
  THEME_STORAGE_KEY,
  type ResolvedTheme,
  type ThemePreference,
} from "../../lib/theme";
import { useUserPreference, useSetUserPreference } from "../../hooks/useUserPreference";

type ThemeContextValue = {
  /** What the user has chosen — "system" or null means "no explicit choice". */
  stored: ThemePreference | null;
  /** What's actually applied right now ("light" or "dark"). */
  resolved: ResolvedTheme;
  /** Set the user's choice; optimistic on screen + server-side persistence. */
  setTheme: (next: ThemePreference) => void;
  /** True until the server preference has loaded once. Useful for hiding the switcher. */
  hydrated: boolean;
};

const ThemeContext = createContext<ThemeContextValue | null>(null);

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const { isSignedIn, isLoaded: clerkLoaded } = useUser();

  // For signed-in users, the server preference is the source of truth.
  // For signed-out users, we only consult localStorage + OS hint.
  const { data: serverPref, isFetched: serverPrefFetched } = useUserPreference<ThemePreference>(
    isSignedIn ? "appearance" : undefined,
  );
  const setPref = useSetUserPreference();

  // Local state mirrors the resolved theme; we start by reading the pre-paint
  // script's verdict from <html> so the first React render matches the DOM.
  const [resolved, setResolved] = useState<ResolvedTheme>(() => {
    if (typeof document === "undefined") return "dark";
    return document.documentElement.classList.contains("light") ? "light" : "dark";
  });
  const [stored, setStored] = useState<ThemePreference | null>(() => {
    if (typeof window === "undefined") return null;
    try {
      const raw = localStorage.getItem(THEME_STORAGE_KEY);
      if (raw === "light" || raw === "dark" || raw === "system") return raw;
    } catch {
      // ignore
    }
    return null;
  });

  const hydratedRef = useRef(!isSignedIn);
  const [hydrated, setHydrated] = useState<boolean>(!isSignedIn);

  // Reconcile with server preference once it loads (signed-in users).
  useEffect(() => {
    if (!isSignedIn) return;
    if (!serverPrefFetched) return;
    const serverValue: ThemePreference | null =
      serverPref === "light" || serverPref === "dark" || serverPref === "system"
        ? serverPref
        : null;
    setStored(serverValue);
    try {
      if (serverValue) localStorage.setItem(THEME_STORAGE_KEY, serverValue);
      else localStorage.removeItem(THEME_STORAGE_KEY);
    } catch {
      // ignore
    }
    const next = resolveTheme(serverValue, readOsPrefersDark());
    setResolved(next);
    if (typeof document !== "undefined") applyTheme(document.documentElement, next);
    hydratedRef.current = true;
    setHydrated(true);
  }, [isSignedIn, serverPref, serverPrefFetched]);

  // When the user signs out, clear the local mirror.
  useEffect(() => {
    if (!clerkLoaded) return;
    if (isSignedIn) return;
    try {
      localStorage.removeItem(THEME_STORAGE_KEY);
    } catch {
      // ignore
    }
  }, [clerkLoaded, isSignedIn]);

  // Live-follow OS appearance when the user has no explicit choice
  // (per spec clarification Q1).
  useEffect(() => {
    if (typeof window === "undefined" || !window.matchMedia) return;
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const onChange = (evt: MediaQueryListEvent) => {
      // Re-resolve using the current stored value; if it's an explicit
      // light/dark choice, this is a no-op.
      const next = resolveTheme(stored, evt.matches);
      if (next === resolved) return;
      setResolved(next);
      if (typeof document !== "undefined") applyTheme(document.documentElement, next);
    };
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [stored, resolved]);

  // Sync across browser tabs: when another tab writes the theme,
  // this tab repaints.
  useEffect(() => {
    if (typeof window === "undefined") return;
    const onStorage = (evt: StorageEvent) => {
      if (evt.key !== THEME_STORAGE_KEY) return;
      const raw = evt.newValue;
      const value: ThemePreference | null =
        raw === "light" || raw === "dark" || raw === "system" ? raw : null;
      setStored(value);
      const next = resolveTheme(value, readOsPrefersDark());
      setResolved(next);
      if (typeof document !== "undefined") applyTheme(document.documentElement, next);
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const setTheme = useCallback(
    (next: ThemePreference) => {
      setStored(next);
      try {
        localStorage.setItem(THEME_STORAGE_KEY, next);
      } catch {
        // ignore
      }
      const resolvedNext = resolveTheme(next, readOsPrefersDark());
      setResolved(resolvedNext);
      if (typeof document !== "undefined") applyTheme(document.documentElement, resolvedNext);
      if (isSignedIn) {
        setPref.mutate(
          { key: "appearance", value: next },
          {
            onError: () => {
              // On server failure, leave the local state as-is — user still sees
              // their choice. React Query's onError in the hook already rolls
              // back the cache; we don't undo the DOM change because that would
              // be more confusing than the silent server failure.
            },
          },
        );
      }
    },
    [isSignedIn, setPref],
  );

  const value = useMemo<ThemeContextValue>(
    () => ({ stored, resolved, setTheme, hydrated }),
    [stored, resolved, setTheme, hydrated],
  );

  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

export function usePreferredTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error("usePreferredTheme must be used within a <ThemeProvider>");
  }
  return ctx;
}
