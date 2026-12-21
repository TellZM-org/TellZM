"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";
import type {
  EditionSignInScreenProps,
  EditionSignOutOptions,
  EditionSignUpScreenProps,
  EditionUseAuthReturn,
  EditionUseUserReturn,
} from "../edition-types/auth";
import { useToast } from "../components/ui/Toast";
import { getServerSession, getSession, getToken, signOut, subscribeSession } from "./local-auth/session";
import { getProfile, getServerProfile, loadProfile, subscribeProfile } from "./local-auth/user-profile";
import { SignInScreen as LocalSignInScreen } from "./auth-screens/SignInScreen";
import { SignUpScreen as LocalSignUpScreen } from "./auth-screens/SignUpScreen";
import { InviteSignedOutActions } from "./invite-signed-out-actions";
import { AccountSecurity as LocalAccountSecurity } from "./account-security/AccountSecurity";

export function useAuth(): EditionUseAuthReturn {
  const session = useSyncExternalStore(subscribeSession, getSession, getServerSession);
  return {
    isLoaded: session.kind !== "loading",
    isSignedIn: session.kind === "signed-in",
    userId: session.kind === "loading" ? undefined : session.kind === "signed-in" ? session.userId : null,
    getToken,
  };
}

export function useUser(): EditionUseUserReturn {
  const { isLoaded, userId } = useAuth();
  const stored = useSyncExternalStore(subscribeProfile, getProfile, getServerProfile);

  useEffect(() => {
    if (userId) loadProfile(userId);
  }, [userId]);

  if (!isLoaded || !userId) return { isLoaded, isSignedIn: false, user: null };
  const profile = stored?.userId === userId ? stored : null; // never the profile of the person before
  return { isLoaded: profile?.loaded ?? false, isSignedIn: true, user: profile?.user ?? null };
}

export function useSignOut() {
  const { toast } = useToast();
  return useCallback(
    async ({ redirectUrl }: EditionSignOutOptions) => {
      try {
        await signOut();
      } catch {
        toast("error", "You are still signed in: the server could not be reached. Try again.");
        return;
      }
      window.location.assign(redirectUrl);
    },
    [toast],
  );
}

export function SignInScreen(props: EditionSignInScreenProps) {
  return <LocalSignInScreen {...props} />;
}

export function SignUpScreen(props: EditionSignUpScreenProps) {
  return <LocalSignUpScreen {...props} />;
}

export { InviteSignedOutActions };

export { AccountSecurityPageIntro } from "./account-security-page-intro";

export function AccountSecurity() {
  return <LocalAccountSecurity />;
}

export { EnrolTwoStepPage } from "./enrol-two-step-page";
