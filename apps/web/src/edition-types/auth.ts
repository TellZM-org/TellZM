import type { JSX } from "react";
import type { InviteLookup } from "@axon/shared-types";

export type EditionAuthLocale = "en" | "ar";

export type EditionAuthUser = {
  id: string;
  firstName: string | null;
  fullName: string | null;
  email: string | null;
  imageUrl: string | null;
};

export type EditionUseAuthReturn = {
  isLoaded: boolean;
  isSignedIn: boolean;
  /** undefined while loading, null when nobody is signed in, else the user id */
  userId: string | null | undefined;
  getToken: () => Promise<string | null>;
};

export type EditionUseUserReturn = {
  isLoaded: boolean;
  isSignedIn: boolean;
  user: EditionAuthUser | null;
};

export type EditionSignOutOptions = {
  redirectUrl: string;
};

export type EditionSignInScreenProps = {
  locale: EditionAuthLocale;
  fallbackRedirectUrl: string;
};

export type EditionSignUpScreenProps = {
  locale: EditionAuthLocale;
  fallbackRedirectUrl: string;
};

export type InviteSignedOutActionsProps = {
  token: string;
  invite: InviteLookup;
  signInHref: string;
  signUpHref: string;
  invitePath: string;
  onTerminalInviteError: (error: { code: string; status: number; message: string }) => void;
};

export type EditionAuthPort = {
  useAuth: () => EditionUseAuthReturn;
  useUser: () => EditionUseUserReturn;
  useSignOut: () => (options: EditionSignOutOptions) => Promise<void>;
  SignInScreen: (props: EditionSignInScreenProps) => JSX.Element;
  SignUpScreen: (props: EditionSignUpScreenProps) => JSX.Element;
  AccountSecurity: () => JSX.Element;
  InviteSignedOutActions: (props: InviteSignedOutActionsProps) => JSX.Element;
  AccountSecurityPageIntro: () => JSX.Element;
  EnrolTwoStepPage: () => JSX.Element | null;
};
