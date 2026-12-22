import type { Metadata } from "next";
import Link from "next/link";
import { SignUpScreen } from "@edition/auth";
import { arabicSignUpLink } from "@edition/site";
import { TellzmMark } from "../../../src/components/site/TellzmMark";
import { SourceCodeLink } from "../../../src/components/layout/SourceCodeLink";

export const metadata: Metadata = {
  title: "Sign up",
  description: "Create your TellZM account and start free.",
  alternates: {
    canonical: "/sign-up",
    languages: {
      en: "/sign-up",
      ar: "/ar/sign-up",
      "x-default": "/sign-up",
    },
  },
};

export default function SignUpPage() {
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
        {arabicSignUpLink ? (
          <Link
            href={arabicSignUpLink.href}
            hrefLang={arabicSignUpLink.hrefLang}
            lang={arabicSignUpLink.lang}
            dir={arabicSignUpLink.dir}
            className="px-3 py-1.5 text-[13px] rounded-md border border-border/70 text-text-muted hover:text-text hover:border-text-muted/60 transition-colors no-underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            {arabicSignUpLink.label}
          </Link>
        ) : null}
      </header>
      <div className="flex-1 flex items-center justify-center px-4 pb-12">
        <SignUpScreen locale="en" fallbackRedirectUrl="/onboarding" />
      </div>
      <SourceCodeLink />
    </div>
  );
}
