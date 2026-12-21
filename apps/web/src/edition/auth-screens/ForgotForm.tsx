"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import type { EditionAuthLocale } from "../../edition-types/auth";
import { Input } from "../../components/ui/Input";
import { Button } from "../../components/ui/Button";
import { authPost } from "../local-auth/auth-fetch";
import { authErrorMessage, messagesFor } from "./messages";
import { forgotFormSchema } from "./form-schemas";

type FormValues = z.infer<ReturnType<typeof forgotFormSchema>>;

export function ForgotForm({ locale }: { locale: EditionAuthLocale }) {
  const messages = messagesFor(locale);
  const schema = forgotFormSchema(messages);
  const form = useForm<FormValues>({ resolver: zodResolver(schema) });
  const [formError, setFormError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    form.setFocus("email");
  }, [form]);

  const onSubmit = form.handleSubmit(
    async (values) => {
      setFormError(null);
      setSubmitting(true);
      try {
        await authPost("/auth/password/forgot", values);
        setSuccess(messages.forgotSuccess);
      } catch (err) {
        setFormError(authErrorMessage(err, locale));
        form.setFocus("email");
      } finally {
        setSubmitting(false);
      }
    },
    (invalid) => {
      if (invalid.email) form.setFocus("email");
    },
  );

  return (
    <form onSubmit={onSubmit} className="space-y-4 w-full max-w-sm">
      <p className="text-sm text-text-muted">{messages.forgotBody}</p>
      {success ? (
        <p className="text-sm text-text-muted" role="status">
          {success}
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
      <Button type="submit" className="w-full" isLoading={submitting}>
        {messages.forgotSubmit}
      </Button>
      <Link href="/sign-in" className="block text-center text-sm text-accent hover:underline">
        {messages.backToSignIn}
      </Link>
    </form>
  );
}
