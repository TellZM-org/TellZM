"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import type { AuthSignInResponse } from "@axon/shared-types";
import type { EditionAuthLocale } from "../../edition-types/auth";
import { Input } from "../../components/ui/Input";
import { Button } from "../../components/ui/Button";
import { authPost } from "../local-auth/auth-fetch";
import { tellTabsSignedIn } from "../local-auth/session";
import { authErrorMessage, messagesFor } from "./messages";
import { signInFormSchema } from "./form-schemas";
import { readRedirectTarget } from "./read-redirect";
import { PasswordField } from "./PasswordField";

type FormValues = z.infer<ReturnType<typeof signInFormSchema>>;

type CredentialsFormProps = {
  locale: EditionAuthLocale;
  fallbackRedirectUrl: string;
  initialEmail: string;
  banner?: string | null;
  bannerRole?: "status" | "alert";
  onSecondFactor: (challenge: string, email: string) => void;
};

export function CredentialsForm({
  locale,
  fallbackRedirectUrl,
  initialEmail,
  banner,
  bannerRole = "status",
  onSecondFactor,
}: CredentialsFormProps) {
  const messages = messagesFor(locale);
  const schema = signInFormSchema(messages);
  const form = useForm<FormValues>({
    resolver: zodResolver(schema),
    defaultValues: { email: initialEmail, password: "" },
  });
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    form.setFocus(initialEmail ? "password" : "email");
  }, [form, initialEmail]);

  const onSubmit = form.handleSubmit(
    async (values) => {
      setFormError(null);
      setSubmitting(true);
      try {
        const data = await authPost<AuthSignInResponse>("/auth/sign-in", values);
        if ("secondFactor" in data && data.secondFactor) {
          onSecondFactor(data.challenge, values.email);
          return;
        }
        tellTabsSignedIn();
        window.location.assign(readRedirectTarget(fallbackRedirectUrl));
      } catch (err) {
        setFormError(authErrorMessage(err, locale));
        form.setFocus("email");
      } finally {
        setSubmitting(false);
      }
    },
    (invalid) => {
      if (invalid.email) form.setFocus("email");
      else if (invalid.password) form.setFocus("password");
    },
  );

  return (
    <form onSubmit={onSubmit} className="space-y-4 w-full max-w-sm">
      {banner ? (
        <p className={`text-sm ${bannerRole === "alert" ? "text-danger" : "text-text-muted"}`} role={bannerRole}>
          {banner}
        </p>
      ) : null}
      {formError ? (
        <p className="text-sm text-danger" role="alert">
          {formError}
        </p>
      ) : null}
      <Input
        label={messages.emailLabel}
        type="email"
        autoComplete="username"
        error={form.formState.errors.email?.message}
        {...form.register("email")}
      />
      <PasswordField
        locale={locale}
        label={messages.passwordLabel}
        autoComplete="current-password"
        error={form.formState.errors.password?.message}
        registration={form.register("password")}
      />
      <Button type="submit" className="w-full" isLoading={submitting}>
        {messages.signInButton}
      </Button>
      <Link href="/sign-in/forgot" className="block text-center text-sm text-accent hover:underline">
        {messages.forgotLink}
      </Link>
    </form>
  );
}
