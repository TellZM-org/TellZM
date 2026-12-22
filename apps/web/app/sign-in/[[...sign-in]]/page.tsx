import type { Metadata } from "next";
import Link from "next/link";
import { SignInScreen } from "@edition/auth";
import { arabicSignInLink } from "@edition/site";
import { TellzmMark } from "../../../src/components/site/TellzmMark";
import { SourceCodeLink } from "../../../src/components/layout/SourceCodeLink";

export const metadata: Metadata = {
  title: "Sign in",
  description: "Sign in to your TellZM workspace.",
  alternates: {
    canonical: "/sign-in",
    languages: {
      en: "/sign-in",
      ar: "/ar/sign-in",
      "x-default": "/sign-in",
    },
  },
};

export default function SignInPage() {
  return (
    <div className="min-h-screen bg-bg text-text flex flex-col">
      <header className="mx-auto flex h-14 w-full max-w-[1200px] items-center justify-between px-6">
        <Link
          href="/"
          aria-label="TellZM home"
          className="flex rounded-md no-underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        >
          <TellzmMark />
        </Link>
        {arabicSignInLink ? (
          <Link
            href={arabicSignInLink.href}
            hrefLang={arabicSignInLink.hrefLang}
            lang={arabicSignInLink.lang}
            dir={arabicSignInLink.dir}
            className="px-3 py-1.5 text-[13px] rounded-md border border-border/70 text-text-muted hover:text-text hover:border-text-muted/60 transition-colors no-underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            {arabicSignInLink.label}
          </Link>
        ) : null}
      </header>
      <div className="flex-1 flex items-center justify-center px-4 pb-12">
        <SignInScreen locale="en" fallbackRedirectUrl="/" />
      </div>
      <SourceCodeLink />
    </div>
  );
}
