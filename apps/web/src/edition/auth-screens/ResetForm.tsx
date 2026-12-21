"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import type { EditionAuthLocale } from "../../edition-types/auth";
import { Button } from "../../components/ui/Button";
import { AuthApiError, authPost } from "../local-auth/auth-fetch";
import { authErrorMessage, messagesFor } from "./messages";
import { resetFormSchema } from "./form-schemas";
import { PasswordField } from "./PasswordField";
import { takeResetToken } from "./reset-token";

type FormValues = z.infer<ReturnType<typeof resetFormSchema>>;

export function ResetForm({ locale }: { locale: EditionAuthLocale }) {
  const messages = messagesFor(locale);
  const schema = resetFormSchema(messages);
  const form = useForm<FormValues>({ resolver: zodResolver(schema) });
  const [formError, setFormError] = useState<string | null>(null);
  const [resetToken, setResetToken] = useState<string | null>(null);
  const [linkProblem, setLinkProblem] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Not while rendering: the server does not see the part after "#". The token is there only once, and an
  // effect can run twice, so the second run does not put "missing" over what the first one found.
  const tokenRead = useRef(false);
  useEffect(() => {
    if (tokenRead.current) return;
    tokenRead.current = true;
    const token = takeResetToken();
    if (token) setResetToken(token);
    else setLinkProblem(messages.resetLinkMissingBody);
  }, [messages]);

  useEffect(() => {
    if (resetToken) form.setFocus("next");
  }, [form, resetToken]);

  const onSubmit = form.handleSubmit(
    async (values) => {
      setFormError(null);
      setSubmitting(true);
      try {
        await authPost("/auth/password/reset", { token: resetToken, next: values.next });
        window.location.assign("/sign-in?notice=reset");
      } catch (err) {
        if (err instanceof AuthApiError && err.code === "AUTH_LINK_INVALID") {
          setLinkProblem(messages.linkInvalid);
          return;
        }
        setFormError(authErrorMessage(err, locale));
        form.setFocus("next");
      } finally {
        setSubmitting(false);
      }
    },
    (invalid) => {
      if (invalid.next) form.setFocus("next");
      else if (invalid.confirm) form.setFocus("confirm");
    },
  );

  if (linkProblem) {
    return (
      <div className="space-y-4 w-full max-w-sm">
        <p className="text-sm text-text-muted" role="alert">
          {linkProblem}
        </p>
        <Link href="/sign-in/forgot" className="block text-center text-sm text-accent hover:underline">
          {messages.forgotLink}
        </Link>
        <Link href="/sign-in" className="block text-center text-sm text-text-muted hover:text-text">
          {messages.backToSignIn}
        </Link>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4 w-full max-w-sm">
      {formError ? (
        <p className="text-sm text-danger" role="alert">
          {formError}
        </p>
      ) : null}
      <PasswordField
        locale={locale}
        label={messages.newPasswordLabel}
        autoComplete="new-password"
        error={form.formState.errors.next?.message}
        registration={form.register("next")}
      />
      <PasswordField
        locale={locale}
        label={messages.confirmPasswordLabel}
        autoComplete="new-password"
        error={form.formState.errors.confirm?.message}
        registration={form.register("confirm")}
      />
      <Button type="submit" className="w-full" isLoading={submitting} disabled={!resetToken}>
        {messages.resetSubmit}
      </Button>
      <Link href="/sign-in" className="block text-center text-sm text-accent hover:underline">
        {messages.backToSignIn}
      </Link>
    </form>
  );
}
