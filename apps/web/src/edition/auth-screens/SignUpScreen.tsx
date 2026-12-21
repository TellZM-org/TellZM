"use client";

import Link from "next/link";
import type { EditionSignUpScreenProps } from "../../edition-types/auth";
import { messagesFor } from "./messages";

export function SignUpScreen({ locale }: EditionSignUpScreenProps) {
  const messages = messagesFor(locale);
  const dir = locale === "ar" ? "rtl" : "ltr";

  return (
    <div
      className="w-full max-w-md mx-auto rounded-lg border border-border bg-surface p-8 shadow-sm text-center"
      dir={dir}
      lang={locale}
    >
      <h1 className="text-xl font-semibold text-text mb-4">{messages.signUpTitle}</h1>
      <p className="text-sm text-text-muted mb-6">{messages.signUpBody}</p>
      <Link href="/sign-in" className="text-sm text-accent hover:underline">
        {messages.signUpLink}
      </Link>
    </div>
  );
}
