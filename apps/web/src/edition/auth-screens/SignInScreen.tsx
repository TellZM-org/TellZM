"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import type { EditionSignInScreenProps } from "../../edition-types/auth";
import { getServerSession, getSession, subscribeSession } from "../local-auth/session";
import { readRedirectTarget } from "./read-redirect";
import { AuthCard } from "./AuthCard";
import { messagesFor } from "./messages";
import { CredentialsForm } from "./CredentialsForm";
import { SecondFactorForm } from "./SecondFactorForm";
import { ForgotForm } from "./ForgotForm";
import { ResetForm } from "./ResetForm";
import { useSetupRedirect } from "../setup/use-setup-redirect";

type PathMode = "credentials" | "forgot" | "reset";

function pathMode(pathname: string): PathMode {
  if (pathname.endsWith("/forgot")) return "forgot";
  if (pathname.endsWith("/reset")) return "reset";
  return "credentials";
}

export function SignInScreen({ locale, fallbackRedirectUrl }: EditionSignInScreenProps) {
  const messages = messagesFor(locale);
  const dir = locale === "ar" ? "rtl" : "ltr";
  const pathname = usePathname() ?? "/sign-in";
  const mode = pathMode(pathname);
  useSetupRedirect();
  const session = useSyncExternalStore(subscribeSession, getSession, getServerSession);
  const [showSpinner, setShowSpinner] = useState(true);
  const [challenge, setChallenge] = useState<string | null>(null);
  const [preservedEmail, setPreservedEmail] = useState("");
  const [credentialsBanner, setCredentialsBanner] = useState<string | null>(null);
  const [credentialsBannerRole, setCredentialsBannerRole] = useState<"status" | "alert">("status");

  // The forgotten-password and reset pages are for a signed-in person too.
  const leaving = session.kind === "signed-in" && mode === "credentials";

  useEffect(() => {
    const timer = setTimeout(() => setShowSpinner(false), 2000);
    return () => clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (leaving) window.location.assign(readRedirectTarget(fallbackRedirectUrl));
  }, [leaving, fallbackRedirectUrl]);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get("notice") === "reset") {
      setCredentialsBanner(messages.resetSuccessNotice);
      setCredentialsBannerRole("status");
    }
  }, [messages.resetSuccessNotice]);

  // A server that cannot be reached must not leave a spinner for ever: the form can say what is wrong.
  const waiting = session.kind === "loading" && showSpinner && mode === "credentials" && !challenge;
  if (waiting || leaving) {
    return (
      <div className="min-h-[200px] flex items-center justify-center" dir={dir} lang={locale}>
        <div className="h-8 w-8 border-2 border-accent border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  if (challenge) {
    return (
      <AuthCard title={messages.secondFactorTitle} dir={dir} lang={locale}>
        <SecondFactorForm
          locale={locale}
          fallbackRedirectUrl={fallbackRedirectUrl}
          challenge={challenge}
          onBack={() => setChallenge(null)}
          onChallengeExpired={(message) => {
            setChallenge(null);
            setCredentialsBanner(message);
            setCredentialsBannerRole("alert");
          }}
        />
      </AuthCard>
    );
  }

  if (mode === "forgot") {
    return (
      <AuthCard title={messages.forgotTitle} dir={dir} lang={locale}>
        <ForgotForm locale={locale} />
      </AuthCard>
    );
  }

  if (mode === "reset") {
    return (
      <AuthCard title={messages.resetTitle} dir={dir} lang={locale}>
        <ResetForm locale={locale} />
      </AuthCard>
    );
  }

  return (
    <AuthCard title={messages.signInTitle} dir={dir} lang={locale}>
      <CredentialsForm
        locale={locale}
        fallbackRedirectUrl={fallbackRedirectUrl}
        initialEmail={preservedEmail}
        banner={credentialsBanner}
        bannerRole={credentialsBannerRole}
        onSecondFactor={(ch, email) => {
          setPreservedEmail(email);
          setChallenge(ch);
          setCredentialsBanner(null);
        }}
      />
    </AuthCard>
  );
}
