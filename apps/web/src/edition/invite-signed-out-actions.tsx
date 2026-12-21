"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import type { AuthAcceptInviteWithPasswordResponse } from "@axon/shared-types";
import {
  INVITE_ACCOUNT_EXISTS,
  INVITE_EXPIRED,
  INVITE_SIGNED_IN_AS_OTHER,
  INVITE_USED,
} from "@axon/shared-types";
import type { InviteSignedOutActionsProps } from "../edition-types/auth";
import { Loader2, LogOut } from "lucide-react";
import { AuthApiError, authPost } from "./local-auth/auth-fetch";
import { signOut, tellTabsSignedIn } from "./local-auth/session";
import { Input } from "../components/ui/Input";
import { PasswordField } from "./auth-screens/PasswordField";
import { authErrorMessage, messagesFor } from "./auth-screens/messages";
import { useToast } from "../components/ui/Toast";

const locale = "en" as const;

function inviteFormSchema() {
  const m = messagesFor(locale);
  return z.object({
    name: z.string().trim().min(1, m.fieldRequired).max(200, m.fieldTooLong),
    password: z.string().min(1, m.fieldRequired).max(1024, m.fieldTooLong),
  });
}

type FormValues = z.infer<ReturnType<typeof inviteFormSchema>>;

export function InviteSignedOutActions({
  token,
  invite,
  signInHref,
  invitePath,
  onTerminalInviteError,
}: InviteSignedOutActionsProps) {
  const messages = messagesFor(locale);
  const schema = inviteFormSchema();
  const form = useForm<FormValues>({ resolver: zodResolver(schema), defaultValues: { name: "" } });
  const { toast } = useToast();
  const signInLinkRef = useRef<HTMLAnchorElement>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [accountExists, setAccountExists] = useState(false);
  const [signedInAsOther, setSignedInAsOther] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const encodedToken = encodeURIComponent(token);

  const onSubmit = form.handleSubmit(
    async (values) => {
      setFormError(null);
      setAccountExists(false);
      setSignedInAsOther(false);
      setSubmitting(true);
      try {
        const result = await authPost<AuthAcceptInviteWithPasswordResponse>(
          `/invites/${encodedToken}/accept-with-password`,
          { name: values.name, password: values.password },
        );
        tellTabsSignedIn();
        const target =
          result.inviteType === "workspace" ? `/${result.slug}` : `/companies/${result.slug}`;
        window.location.assign(target);
      } catch (err) {
        if (err instanceof AuthApiError) {
          if (err.code === INVITE_ACCOUNT_EXISTS) {
            setAccountExists(true);
            queueMicrotask(() => signInLinkRef.current?.focus());
            return;
          }
          if (err.code === INVITE_SIGNED_IN_AS_OTHER) {
            setSignedInAsOther(true);
            return;
          }
          if (err.code === INVITE_USED || err.code === INVITE_EXPIRED) {
            onTerminalInviteError({ code: err.code, status: err.status, message: err.message });
            return;
          }
        }
        setFormError(authErrorMessage(err, locale));
        form.setFocus("password");
      } finally {
        setSubmitting(false);
      }
    },
    (invalid) => {
      if (invalid.name) form.setFocus("name");
      else if (invalid.password) form.setFocus("password");
    },
  );

  if (signedInAsOther) {
    return (
      <div className="w-full border border-warning/40 bg-warning/10 rounded-md p-4 flex flex-col items-center gap-3">
        <p className="text-sm text-text" role="alert">
          {messages.inviteSignedInAsOther}
        </p>
        <button
          type="button"
          onClick={() => {
            void (async () => {
              try {
                await signOut();
              } catch {
                toast("error", "You are still signed in: the server could not be reached. Try again.");
                return;
              }
              window.location.assign(invitePath);
            })();
          }}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-md border border-border bg-surface-2 hover:bg-surface text-text text-sm font-medium transition-colors"
        >
          <LogOut size={14} /> Sign out
        </button>
      </div>
    );
  }

  return (
    <form onSubmit={onSubmit} className="w-full flex flex-col gap-2 mt-1">
      {accountExists ? (
        <p className="text-sm text-text" role="alert">
          {messages.inviteAccountExists}{" "}
          <Link ref={signInLinkRef} href={signInHref} className="text-accent hover:underline">
            Sign in
          </Link>
        </p>
      ) : null}
      {formError ? (
        <p className="text-sm text-danger" role="alert">
          {formError}
        </p>
      ) : null}
      {/* For password managers: they save the password under this name. The address is readable below. */}
      <input type="text" autoComplete="username" readOnly tabIndex={-1} aria-hidden className="sr-only" value={invite.email} />
      <p className="text-sm text-text-muted text-left">
        Sent to <span className="text-text">{invite.email}</span>
      </p>
      <Input
        label="Your name"
        autoComplete="name"
        error={form.formState.errors.name?.message}
        {...form.register("name")}
      />
      <PasswordField
        locale={locale}
        label={messages.passwordLabel}
        autoComplete="new-password"
        error={form.formState.errors.password?.message}
        registration={form.register("password")}
      />
      <button
        type="submit"
        disabled={submitting}
        className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 bg-accent hover:bg-accent-hover text-white text-sm font-medium rounded-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {submitting ? <Loader2 size={14} className="animate-spin" /> : null}
        Join with password
      </button>
      <p className="text-center text-sm text-text-muted">
        I already have an account:{" "}
        <Link href={signInHref} className="text-accent hover:underline">
          Sign in
        </Link>
      </p>
    </form>
  );
}
