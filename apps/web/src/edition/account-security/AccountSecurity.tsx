"use client";

import { useState } from "react";
import { useMutation, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { format } from "date-fns";
import { Loader2 } from "lucide-react";
import type {
  AuthRecoveryCodesResponse,
  AuthSessionsResponse,
  AuthTwoStepStatusResponse,
} from "@axon/shared-types";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { api } from "../../lib/api-client";
import { Button } from "../../components/ui/Button";
import { ask } from "../../lib/question";
import { PasswordField } from "../auth-screens/PasswordField";
import { messagesFor } from "../auth-screens/messages";
import { apiRefusalMessage } from "./api-errors";
import { describeUserAgent } from "./parse-user-agent";
import { TwoStepSetup } from "./TwoStepSetup";
import { RecoveryCodes } from "./RecoveryCodes";

const locale = "en" as const;
const messages = messagesFor(locale);

const qk = {
  twoStep: ["auth", "two-step"] as const,
  sessions: ["auth", "sessions"] as const,
};

export function AccountSecurity() {
  return (
    <div className="space-y-8">
      <PasswordSection />
      <TwoStepSection />
      <SessionsSection />
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="border border-border rounded-xl bg-surface p-6 space-y-4">
      <h2 className="text-base font-semibold text-text">{title}</h2>
      {children}
    </section>
  );
}

function QueryShell<T>({
  title,
  query,
  children,
}: {
  title: string;
  query: UseQueryResult<T>;
  children: (data: T) => React.ReactNode;
}) {
  // Data first: a failed refresh must not take away what is on the screen.
  if (query.data !== undefined) return <Section title={title}>{children(query.data)}</Section>;
  if (query.isPending) {
    return (
      <Section title={title}>
        <Loader2 className="animate-spin text-text-muted" size={18} aria-label="Loading" />
      </Section>
    );
  }
  return (
    <Section title={title}>
      <p className="text-sm text-text-muted">We could not load this section.</p>
      <Button type="button" variant="secondary" onClick={() => void query.refetch()}>
        Try again
      </Button>
    </Section>
  );
}

function PasswordSection() {
  const [success, setSuccess] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const schema = z
    .object({
      current: z.string().min(1, messages.fieldRequired),
      next: z.string().min(1, messages.fieldRequired),
      confirm: z.string().min(1, messages.fieldRequired),
    })
    .refine((v) => v.next === v.confirm, { message: messages.passwordsDiffer, path: ["confirm"] });
  const form = useForm<z.infer<typeof schema>>({ resolver: zodResolver(schema) });

  const onSubmit = form.handleSubmit(async (values) => {
    setFormError(null);
    setSuccess(null);
    setSubmitting(true);
    try {
      await api.post("/auth/password", { current: values.current, next: values.next });
      form.reset();
      setSuccess("Your password was updated. Your other sessions were ended. Assistants that you connected stay connected.");
    } catch (err) {
      setFormError(apiRefusalMessage(err));
      form.setFocus("current");
    } finally {
      setSubmitting(false);
    }
  });

  return (
    <Section title="Password">
      {success ? (
        <p className="text-sm text-success" role="status">
          {success}
        </p>
      ) : null}
      {formError ? (
        <p className="text-sm text-danger" role="alert">
          {formError}
        </p>
      ) : null}
      <form onSubmit={onSubmit} className="space-y-3 max-w-sm">
        <PasswordField
          locale={locale}
          label="Current password"
          autoComplete="current-password"
          error={form.formState.errors.current?.message}
          registration={form.register("current")}
        />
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
        <Button type="submit" disabled={submitting}>
          {submitting ? <Loader2 size={14} className="animate-spin" /> : null}
          Update password
        </Button>
      </form>
    </Section>
  );
}

function TwoStepSection() {
  const queryClient = useQueryClient();
  const status = useQuery({
    queryKey: qk.twoStep,
    queryFn: () => api.get<AuthTwoStepStatusResponse>("/auth/two-step"),
  });
  const [enabling, setEnabling] = useState(false);
  const [passwordPrompt, setPasswordPrompt] = useState<"off" | "codes" | null>(null);
  const [recoveryOnce, setRecoveryOnce] = useState<string[] | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const passwordForm = useForm<{ password: string }>({
    resolver: zodResolver(
      z.object({ password: z.string().min(1, messages.fieldRequired).max(1024, messages.fieldTooLong) }),
    ),
  });

  const invalidate = () => {
    void queryClient.invalidateQueries({ queryKey: qk.twoStep });
    void queryClient.invalidateQueries({ queryKey: qk.sessions });
  };

  const cancelPasswordPrompt = () => {
    setPasswordPrompt(null);
    setFormError(null);
    passwordForm.reset();
  };

  const runPasswordAction = passwordForm.handleSubmit(async ({ password }) => {
    setFormError(null);
    setSubmitting(true);
    try {
      if (passwordPrompt === "off") {
        await api.delete("/auth/totp", { password });
        cancelPasswordPrompt();
        invalidate();
      } else if (passwordPrompt === "codes") {
        const res = await api.post<AuthRecoveryCodesResponse>("/auth/recovery-codes", { password });
        setRecoveryOnce(res.recoveryCodes);
        cancelPasswordPrompt();
        invalidate();
      }
    } catch (err) {
      setFormError(apiRefusalMessage(err));
      passwordForm.setFocus("password");
    } finally {
      setSubmitting(false);
    }
  });

  if (enabling) {
    return (
      <Section title="Two-step sign-in">
        <TwoStepSetup
          passwordIntro="Enter your password to turn on two-step sign-in."
          onDone={() => {
            setEnabling(false);
            invalidate();
          }}
          onCancel={() => setEnabling(false)}
        />
      </Section>
    );
  }

  if (recoveryOnce) {
    return (
      <Section title="Two-step sign-in">
        <RecoveryCodes
          codes={recoveryOnce}
          intro="Your new recovery codes are shown once. The old ones no longer work."
          onClose={() => setRecoveryOnce(null)}
        />
      </Section>
    );
  }

  return (
    <QueryShell title="Two-step sign-in" query={status}>
      {(data) => {
        const lowCodes = data.enabled && data.recoveryCodesLeft <= 3;
        return (
          <>
            {data.enabled ? (
              <p className="text-sm text-text-muted" role="status">
                Two-step sign-in is on.{" "}
                {data.recoveryCodesLeft > 0
                  ? `${data.recoveryCodesLeft} recovery ${data.recoveryCodesLeft === 1 ? "code" : "codes"} left.`
                  : "No recovery codes left."}
              </p>
            ) : (
              <p className="text-sm text-text-muted">Two-step sign-in is off.</p>
            )}
            {lowCodes ? (
              <p className="text-sm text-warning" role="status">
                You are running low on recovery codes. Generate a new set and store them safely.
              </p>
            ) : null}
            {data.required ? (
              <p className="text-sm text-text-muted">
                A company you belong to requires two-step sign-in. You cannot turn it off here while that
                requirement applies.
              </p>
            ) : null}
            <div className="flex flex-wrap gap-2">
              {!data.enabled ? (
                <Button type="button" onClick={() => setEnabling(true)}>
                  Turn on two-step sign-in
                </Button>
              ) : (
                <>
                  {!data.required ? (
                    <Button type="button" variant="secondary" onClick={() => setPasswordPrompt("off")}>
                      Turn off two-step sign-in
                    </Button>
                  ) : null}
                  <Button type="button" variant="secondary" onClick={() => setPasswordPrompt("codes")}>
                    New recovery codes
                  </Button>
                </>
              )}
            </div>

            {passwordPrompt ? (
              <form onSubmit={runPasswordAction} className="space-y-3 max-w-sm border-t border-border pt-4">
                <p className="text-sm text-text-muted">
                  {passwordPrompt === "off"
                    ? "Enter your password to turn off two-step sign-in."
                    : "Enter your password to generate new recovery codes. Old codes will stop working."}
                </p>
                {formError ? (
                  <p className="text-sm text-danger" role="alert">
                    {formError}
                  </p>
                ) : null}
                <PasswordField
                  locale={locale}
                  label={messages.passwordLabel}
                  autoComplete="current-password"
                  error={passwordForm.formState.errors.password?.message}
                  registration={passwordForm.register("password")}
                />
                <div className="flex gap-2 flex-wrap">
                  <Button type="submit" disabled={submitting}>
                    {submitting ? <Loader2 size={14} className="animate-spin" /> : null}
                    Continue
                  </Button>
                  <Button type="button" variant="secondary" onClick={cancelPasswordPrompt}>
                    Cancel
                  </Button>
                </div>
              </form>
            ) : null}
          </>
        );
      }}
    </QueryShell>
  );
}

function SessionsSection() {
  const queryClient = useQueryClient();
  const sessions = useQuery({
    queryKey: qk.sessions,
    queryFn: () => api.get<AuthSessionsResponse>("/auth/sessions"),
  });
  const [endingId, setEndingId] = useState<string | null>(null);
  const [rowError, setRowError] = useState<string | null>(null);
  const [othersError, setOthersError] = useState<string | null>(null);

  const endOne = useMutation({
    mutationFn: (id: string) => api.delete(`/auth/sessions/${id}`),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: qk.sessions }),
  });
  const endOthers = useMutation({
    mutationFn: () => api.delete<{ ended: number }>("/auth/sessions"),
    onSuccess: () => void queryClient.invalidateQueries({ queryKey: qk.sessions }),
  });

  return (
    <QueryShell title="Sessions" query={sessions}>
      {(data) => {
        const rows = data.sessions;
        return (
          <>
            <p className="text-sm text-text-muted">Browsers and devices that are signed in to your account.</p>
            {rowError ? (
              <p className="text-sm text-danger" role="alert">
                {rowError}
              </p>
            ) : null}
            {othersError ? (
              <p className="text-sm text-danger" role="alert">
                {othersError}
              </p>
            ) : null}
            <ul className="divide-y divide-border border border-border rounded-lg overflow-hidden">
              {rows.map((s) => (
                <li
                  key={s.id}
                  className="px-4 py-3 flex flex-col sm:flex-row sm:items-center gap-2 sm:justify-between bg-surface-2/30"
                >
                  <div>
                    <p className="text-sm text-text font-medium">
                      {describeUserAgent(s.userAgent)}
                      {s.current ? <span className="text-accent ml-2">This device</span> : null}
                    </p>
                    <p className="text-xs text-text-muted">
                      {s.ipAddress ? `${s.ipAddress} · ` : ""}
                      Last active {formatDate(s.lastSeenAt)}
                    </p>
                  </div>
                  {!s.current ? (
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={endingId === s.id}
                      onClick={() => {
                        setEndingId(s.id);
                        setRowError(null);
                        endOne.mutate(s.id, {
                          onError: (err) => setRowError(apiRefusalMessage(err)),
                          onSettled: () => setEndingId(null),
                        });
                      }}
                    >
                      {endingId === s.id ? <Loader2 size={14} className="animate-spin" /> : null}
                      End session
                    </Button>
                  ) : null}
                </li>
              ))}
            </ul>
            {rows.some((s) => !s.current) ? (
              <Button
                type="button"
                variant="secondary"
                disabled={endOthers.isPending}
                onClick={() => {
                  void (async () => {
                    const yes = await ask({
                      title: "End other sessions?",
                      message:
                        "Every other signed-in browser or device will be signed out. This device stays signed in.",
                      confirm: "End other sessions",
                      cancel: "Cancel",
                      tone: "danger",
                    });
                    if (!yes) return;
                    setOthersError(null);
                    endOthers.mutate(undefined, {
                      onError: (err) => setOthersError(apiRefusalMessage(err)),
                    });
                  })();
                }}
              >
                End all other sessions
              </Button>
            ) : null}
          </>
        );
      }}
    </QueryShell>
  );
}

function formatDate(iso: string): string {
  try {
    return format(new Date(iso), "d MMM yyyy, HH:mm");
  } catch {
    return iso;
  }
}
