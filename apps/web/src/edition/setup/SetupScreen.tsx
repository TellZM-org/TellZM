"use client";

import { useCallback, useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { zodResolver } from "@hookform/resolvers/zod";
import { useForm } from "react-hook-form";
import { z } from "zod";
import type { AuthSetupResponse } from "@axon/shared-types";
import { SourceCodeLink } from "../../components/layout/SourceCodeLink";
import { Button } from "../../components/ui/Button";
import { Input } from "../../components/ui/Input";
import { authErrorMessage, messagesFor } from "../auth-screens/messages";
import { PasswordField } from "../auth-screens/PasswordField";
import { AuthApiError, authPost, isSetupRequired } from "../local-auth/auth-fetch";
import { tellTabsSignedIn } from "../local-auth/session";

const messages = messagesFor("en");
const text = (max: number) => z.string().trim().min(1, messages.fieldRequired).max(max, messages.fieldTooLong);

const schema = z.object({
  // Pasted from a terminal, so with spaces or a line break in it.
  code: z.string().transform((value) => value.replace(/\s+/g, "")).pipe(text(256)),
  name: text(200),
  email: text(254).email(messages.fieldEmail),
  password: z.string().min(1, messages.fieldRequired).max(1024, messages.fieldTooLong),
  companyName: text(200),
  workspaceName: text(200),
});

type Values = z.infer<typeof schema>;

/** The first page of a new installation: the first person, the company and its first workspace (spec 081 T072). */
export function SetupScreen() {
  const router = useRouter();
  const [state, setState] = useState<"loading" | "open" | "unreachable">("loading");

  const load = useCallback(() => {
    setState("loading");
    isSetupRequired().then(
      (required) => (required ? setState("open") : router.replace("/sign-in")),
      () => setState("unreachable"),
    );
  }, [router]);
  useEffect(load, [load]);

  return (
    <div className="flex min-h-screen flex-col bg-bg text-text">
      <main className="flex flex-1 items-center justify-center px-4 py-10">
        {state === "open" ? (
          <SetupForm onClosed={load} />
        ) : state === "unreachable" ? (
          <div className="space-y-4 text-center">
            <p className="text-sm" role="alert">
              {messages.serverUnreachable}
            </p>
            <Button type="button" onClick={load}>
              Try again
            </Button>
          </div>
        ) : (
          <div
            role="status"
            aria-label="Loading"
            className="h-8 w-8 animate-spin rounded-full border-2 border-accent border-t-transparent"
          />
        )}
      </main>
      <SourceCodeLink />
    </div>
  );
}

function SetupForm({ onClosed }: { onClosed: () => void }) {
  const form = useForm<Values>({
    resolver: zodResolver(schema),
    defaultValues: { code: "", name: "", email: "", password: "", companyName: "", workspaceName: "" },
  });
  const { errors, isSubmitting } = form.formState;
  const [formError, setFormError] = useState<string | null>(null);

  const submit = form.handleSubmit(async (values) => {
    setFormError(null);
    let slug: string;
    try {
      ({ slug } = await authPost<AuthSetupResponse>("/setup", values));
    } catch (err) {
      const code = err instanceof AuthApiError ? err.code : null;
      if (err instanceof AuthApiError && err.status === 404) onClosed(); // somebody else was faster
      else if (code === "SETUP_CODE_INVALID") {
        form.setError("code", { message: "This is not the setup code of this installation." }, { shouldFocus: true });
      } else if (code === "AUTH_PASSWORD_REJECTED") {
        form.setError("password", { message: authErrorMessage(err, "en") }, { shouldFocus: true });
      } else setFormError(authErrorMessage(err, "en"));
      return;
    }
    tellTabsSignedIn();
    window.location.assign(`/${slug}`);
  });

  return (
    <form onSubmit={submit} noValidate className="w-full max-w-md space-y-4">
      <h1 className="text-xl font-semibold">Set up TellZM</h1>
      <p className="text-sm text-text-muted">
        The setup code shows that this server is yours. The newest one is in the log of the API, and this command makes another:
      </p>
      <code className="block overflow-x-auto whitespace-nowrap rounded bg-surface-2 px-3 py-2 text-xs">
        docker compose exec api tellzm setup-code
      </code>
      <Input label="Setup code" autoComplete="off" spellCheck={false} className="font-mono" error={errors.code?.message} {...form.register("code")} />

      <h2 className="pt-2 text-sm font-medium">You</h2>
      <Input label="Name" autoComplete="name" error={errors.name?.message} {...form.register("name")} />
      <Input label={messages.emailLabel} type="email" autoComplete="username" error={errors.email?.message} {...form.register("email")} />
      <PasswordField
        locale="en"
        label={messages.passwordLabel}
        autoComplete="new-password"
        error={errors.password?.message}
        registration={form.register("password")}
      />

      <h2 className="pt-2 text-sm font-medium">Your company</h2>
      <Input label="Company name" autoComplete="organization" error={errors.companyName?.message} {...form.register("companyName")} />
      <Input label="First workspace" error={errors.workspaceName?.message} {...form.register("workspaceName")} />

      {formError ? (
        <p className="text-sm text-danger" role="alert">
          {formError}
        </p>
      ) : null}
      <Button type="submit" className="w-full" isLoading={isSubmitting}>
        Finish the setup
      </Button>
    </form>
  );
}
