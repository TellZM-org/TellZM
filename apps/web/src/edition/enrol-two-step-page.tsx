"use client";

import Link from "next/link";
import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Loader2, LogOut } from "lucide-react";
import { PRODUCT_NAME, type AuthTwoStepStatusResponse } from "@axon/shared-types";
import { Button } from "../components/ui/Button";
import { api } from "../lib/api-client";
import { TwoStepSetup } from "./account-security/TwoStepSetup";
import { signOut } from "./local-auth/session";
import { readRedirectTarget } from "./auth-screens/read-redirect";

export function EnrolTwoStepPage() {
  const [signOutError, setSignOutError] = useState<string | null>(null);
  const status = useQuery({
    queryKey: ["auth", "two-step"],
    queryFn: () => api.get<AuthTwoStepStatusResponse>("/auth/two-step"),
    // Asked once: after the set-up below the answer is "enabled", and the recovery codes are still on the screen.
    staleTime: Infinity,
    refetchOnReconnect: false,
    refetchOnWindowFocus: false,
  });

  const signOutTo = async (href: string) => {
    setSignOutError(null);
    try {
      await signOut();
    } catch {
      setSignOutError("You are still signed in: the server could not be reached. Try again.");
      return;
    }
    window.location.assign(href);
  };

  return (
    <main className="min-h-screen bg-bg text-text flex flex-col">
      <header className="border-b border-border/60">
        <div className="max-w-[640px] mx-auto px-6 h-14 flex items-center justify-between">
          <Link href="/" className="text-sm font-semibold tracking-tight text-text no-underline">
            {PRODUCT_NAME}
          </Link>
          <button
            type="button"
            className="inline-flex items-center gap-2 text-sm text-text-muted hover:text-text"
            onClick={() => void signOutTo("/sign-in")}
          >
            <LogOut size={14} /> Sign out
          </button>
        </div>
      </header>
      <div className="flex-1 flex items-center justify-center px-4 py-12">
        <div className="w-full max-w-md border border-border rounded-lg bg-surface p-8 space-y-4">
          <h1 className="text-xl font-semibold text-text">
            {status.data?.enabled ? "Sign in again" : "Set up two-step sign-in"}
          </h1>
          {signOutError ? (
            <p className="text-sm text-danger" role="alert">
              {signOutError}
            </p>
          ) : null}
          {status.data ? (
            status.data.enabled ? (
              // Set up on another device: this session is older and has never shown a code.
              <>
                <p className="text-sm text-text-muted">
                  A company you belong to requires two-step sign-in. It is on for your account, but this
                  browser signed in without it. Sign in again with a code from your app, then you return to
                  what you were doing.
                </p>
                <Button
                  type="button"
                  className="w-full"
                  onClick={() =>
                    void signOutTo(`/sign-in?redirect_url=${encodeURIComponent(readRedirectTarget("/"))}`)
                  }
                >
                  Sign in again
                </Button>
              </>
            ) : (
              <>
                <p className="text-sm text-text-muted">
                  A company you belong to requires two-step sign-in. Finish these steps, then you return to
                  what you were doing.
                </p>
                <TwoStepSetup
                  passwordIntro="Enter your password to begin."
                  onDone={() => window.location.assign(readRedirectTarget("/"))}
                />
              </>
            )
          ) : status.isError ? (
            <>
              <p className="text-sm text-text-muted" role="alert">
                We could not load this page.
              </p>
              <Button type="button" variant="secondary" onClick={() => void status.refetch()}>
                Try again
              </Button>
            </>
          ) : (
            <Loader2 className="animate-spin text-text-muted" size={18} aria-label="Loading" />
          )}
        </div>
      </div>
    </main>
  );
}
