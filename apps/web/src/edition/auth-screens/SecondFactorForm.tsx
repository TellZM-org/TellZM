"use client";

import { useEffect, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import type { EditionAuthLocale } from "../../edition-types/auth";
import { Input } from "../../components/ui/Input";
import { Button } from "../../components/ui/Button";
import { AuthApiError, authPost } from "../local-auth/auth-fetch";
import { tellTabsSignedIn } from "../local-auth/session";
import { authErrorMessage, messagesFor } from "./messages";
import { secondFactorFormSchema } from "./form-schemas";
import { readRedirectTarget } from "./read-redirect";

type FormValues = z.infer<ReturnType<typeof secondFactorFormSchema>>;

type SecondFactorFormProps = {
  locale: EditionAuthLocale;
  fallbackRedirectUrl: string;
  challenge: string;
  onBack: () => void;
  onChallengeExpired: (message: string) => void;
};

export function SecondFactorForm({
  locale,
  fallbackRedirectUrl,
  challenge,
  onBack,
  onChallengeExpired,
}: SecondFactorFormProps) {
  const messages = messagesFor(locale);
  const schema = secondFactorFormSchema(messages);
  const form = useForm<FormValues>({ resolver: zodResolver(schema), defaultValues: { code: "" } });
  const [recovery, setRecovery] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    form.setFocus("code");
  }, [form, recovery]);

  const switchMode = () => {
    setRecovery((v) => !v);
    form.setValue("code", "");
    form.clearErrors("code");
    setFormError(null);
  };

  const onSubmit = form.handleSubmit(
    async (values) => {
      setFormError(null);
      setSubmitting(true);
      try {
        await authPost("/auth/sign-in/second-factor", { challenge, code: values.code });
        tellTabsSignedIn();
        window.location.assign(readRedirectTarget(fallbackRedirectUrl));
      } catch (err) {
        if (err instanceof AuthApiError && err.code === "AUTH_CHALLENGE_EXPIRED") {
          onChallengeExpired(authErrorMessage(err, locale));
          return;
        }
        setFormError(authErrorMessage(err, locale));
        if (err instanceof AuthApiError && err.code === "AUTH_INVALID_CODE") {
          form.setFocus("code", { shouldSelect: true });
        }
      } finally {
        setSubmitting(false);
      }
    },
    (invalid) => {
      if (invalid.code) form.setFocus("code");
    },
  );

  return (
    <form onSubmit={onSubmit} className="space-y-4 w-full max-w-sm">
      {formError ? (
        <p className="text-sm text-danger" role="alert">
          {formError}
        </p>
      ) : null}
      <Input
        label={recovery ? messages.recoveryCodeLabel : messages.appCodeLabel}
        inputMode={recovery ? "text" : "numeric"}
        autoComplete={recovery ? "off" : "one-time-code"}
        error={form.formState.errors.code?.message}
        {...form.register("code")}
      />
      <button type="button" className="text-sm text-accent hover:underline" onClick={switchMode}>
        {recovery ? messages.totpLink : messages.recoveryLink}
      </button>
      <Button type="submit" className="w-full" isLoading={submitting}>
        {messages.verifyButton}
      </Button>
      <button type="button" className="w-full text-sm text-text-muted hover:text-text" onClick={onBack}>
        {messages.backToSignIn}
      </button>
    </form>
  );
}
