"use client";

import { useState, useEffect } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useAuth } from "@edition/auth";
import { ToastProvider } from "../components/ui/Toast";
import { setTokenGetter, clearDemoToken, getStoredDemoToken, retryUnlessRefused } from "./api-client";
import { setSessionOwner } from "./session-owner";
import { ThemeProvider } from "../components/theme/ThemeProvider";
import { LimitDialog } from "@edition/limit-dialog";
import { QuestionHost } from "../components/ui/QuestionDialog";

/**
 * Whether this tab has had a signed-in person (Phase 14 fix round 1, I1). Such
 * a tab never hands its page work to a demo session, remounts of the bridge
 * included: when the session ends (it expired, or a remount after a sign-out)
 * while a demo token is stored (by another tab, say), the owner is nobody, so
 * the savers are suspended and the same person back resumes them. A demo
 * owner there would count as another person and drop their unsaved text.
 */
let hadSignedInPerson = false;

/** Who owns this tab's page work, given the signed-in person (a string, or null for nobody). */
function pageWorkOwner(userId: string | null): string | null {
  if (userId !== null) {
    hadSignedInPerson = true;
    return userId;
  }
  if (hadSignedInPerson) return null;
  const demo = getStoredDemoToken();
  return demo ? `demo:${demo}` : null;
}

export function SessionTokenBridge() {
  const { getToken, isSignedIn, userId } = useAuth();

  useEffect(() => {
    setTokenGetter(() => getToken());
  }, [getToken]);

  // Who is signed in, once known: a sign-out or another person drops the page
  // savers kept for the previous one (pages/doc/saverRegistry.ts). Nobody at
  // session with a stored demo token is the demo visitor (/demo and /demo/join
  // store the token before this layout mounts); without this a demo visitor's
  // live page never joined and their saves were held (spec 079, Phase 14).
  // Another tab may replace or clear the demo token (M1): the owner follows, so
  // pending work of one demo session is never sent as another.
  useEffect(() => {
    if (userId === undefined) return;
    setSessionOwner(pageWorkOwner(userId));
    if (userId !== null) return;
    const onStorage = () => setSessionOwner(pageWorkOwner(null));
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [userId]);

  // Once a real session lands, any leftover demo token from a previous
  // "Try the demo" visit must be cleared so requests authenticate as the real
  // user, not as the demo identity.
  useEffect(() => {
    if (!isSignedIn) return;
    clearDemoToken();
    if (typeof document !== "undefined") {
      // Wipe the same-site cookie that the middleware bypass uses.
      document.cookie = "axon_demo_token=; path=/; max-age=0; samesite=lax";
    }
  }, [isSignedIn]);

  return null;
}

export function Providers({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 30_000,
            retry: retryUnlessRefused,
          },
        },
      }),
  );

  return (
    <QueryClientProvider client={queryClient}>
      <ToastProvider>
        <SessionTokenBridge />
        <ThemeProvider>
          {children}
          <LimitDialog />
          <QuestionHost />
        </ThemeProvider>
      </ToastProvider>
    </QueryClientProvider>
  );
}
