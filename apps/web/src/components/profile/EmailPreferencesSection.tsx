"use client";

/**
 * Email preferences section on the profile page (spec 078 T156, phase 9).
 *
 * One switch per opt-out-able category; ON means "send me these" (the API
 * stores the categories turned OFF, `email.optOut`). Billing and security
 * are listed as always on and carry no switch — the API rejects opting out
 * of them (ESSENTIAL_EMAIL_CATEGORIES), so the UI never offers it.
 *
 * The short descriptions are derived from the notification types in each
 * category (packages/shared-types/src/notifications.ts, NOTIFICATION_TYPES)
 * — nothing is described that no notification type in that category sends.
 *
 * Server state via React Query (the (app) layout provides the provider):
 * GET/PUT /users/me/email-preferences, optimistic update with rollback on
 * error, reconciled with the server answer.
 */
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Mail, RefreshCw } from "lucide-react";
import {
  ESSENTIAL_EMAIL_CATEGORIES,
  OPT_OUT_ABLE_EMAIL_CATEGORIES,
  type EmailCategory,
} from "@axon/shared-types";
import { api, ApiError } from "../../lib/api-client";
import { qk } from "../../lib/queryKeys";
import { product } from "@edition/product";
import { ServiceMissing } from "../optional-services/ServiceMissing";

type EmailPreferences = {
  optOut: EmailCategory[];
  alwaysOn: readonly EmailCategory[];
};

/** Per-category label + what that mail contains, from NOTIFICATION_TYPES. */
const CATEGORY_INFO: Record<EmailCategory, { label: string; description: string }> = {
  work: {
    label: "Work",
    description: "Task and space activity: assignments, due dates, overdue tasks, mentions and comments.",
  },
  process: {
    label: "Process",
    description: "Form-process activity: stages waiting for your input, blocked processes, SLA breaches and checklist items.",
  },
  membership: {
    label: "Membership",
    description: "Workspace invitations and role changes.",
  },
  system: {
    label: "System",
    description: "System notices: integration sync failures and your one-time welcome email.",
  },
  billing: {
    label: "Billing",
    description: "Payments, plan changes, subscription lifecycle and grace periods.",
  },
  security: {
    label: "Security",
    description: "Policy updates and ownership changes.",
  },
};

function CategorySwitch({
  label,
  on,
  disabled,
  onToggle,
}: {
  label: string;
  on: boolean;
  disabled?: boolean;
  onToggle?: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={`${on ? "Send" : "Do not send"} ${label} emails`}
      onClick={onToggle}
      disabled={disabled}
      className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
        on ? "bg-accent" : "bg-surface-2"
      } ${disabled ? "opacity-60 cursor-not-allowed" : ""}`}
    >
      <span
        className={`inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform ${
          on ? "translate-x-4" : "translate-x-1"
        }`}
      />
    </button>
  );
}

function CategoryRow({
  category,
  on,
  onToggle,
}: {
  category: EmailCategory;
  on: boolean;
  onToggle?: () => void;
}) {
  const { label, description } = CATEGORY_INFO[category];
  return (
    <div className="flex items-start justify-between gap-4 py-3 border-b border-border last:border-b-0">
      <div>
        <p className="text-sm font-medium text-text">{label}</p>
        <p className="text-xs text-text-muted mt-0.5">{description}</p>
      </div>
      {onToggle ? (
        <CategorySwitch label={label} on={on} onToggle={onToggle} />
      ) : (
        <span className="text-xs text-text-muted shrink-0 pt-1.5">Always on</span>
      )}
    </div>
  );
}

export function EmailPreferencesSection() {
  const queryClient = useQueryClient();

  const query = useQuery({
    queryKey: qk.emailPreferences(),
    queryFn: () => api.get<EmailPreferences>("/users/me/email-preferences"),
  });

  const save = useMutation({
    mutationFn: (nextOptOut: EmailCategory[]) =>
      api.put<EmailPreferences>("/users/me/email-preferences", { optOut: nextOptOut }),
    onMutate: async (nextOptOut) => {
      await queryClient.cancelQueries({ queryKey: qk.emailPreferences() });
      const previous = queryClient.getQueryData<EmailPreferences>(qk.emailPreferences());
      queryClient.setQueryData<EmailPreferences>(qk.emailPreferences(), (old) =>
        old ? { ...old, optOut: nextOptOut } : old,
      );
      return { previous };
    },
    onError: (_error, _nextOptOut, context) => {
      if (context?.previous) {
        queryClient.setQueryData(qk.emailPreferences(), context.previous);
      }
    },
    onSuccess: (data) => {
      queryClient.setQueryData(qk.emailPreferences(), data);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: qk.emailPreferences() });
    },
  });

  const optOut = query.data?.optOut ?? [];
  const isOn = (category: EmailCategory) => !optOut.includes(category);
  const toggle = (category: EmailCategory) => {
    const next = optOut.includes(category)
      ? optOut.filter((entry) => entry !== category)
      : [...optOut, category];
    save.mutate(next);
  };

  const saveError: string | null = save.isError
    ? save.error instanceof ApiError
      ? save.error.message
      : "Could not save your email preferences."
    : null;

  return (
    <section
      aria-labelledby="email-preferences-heading"
      className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-6"
    >
      <h2
        id="email-preferences-heading"
        className="text-sm font-medium text-[var(--color-text)] flex items-center gap-2"
      >
        <Mail size={16} className="text-[var(--color-text-muted)]" /> Email
      </h2>
      <p className="text-xs text-[var(--color-text-muted)] mb-2 mt-1">
        Choose which emails you want to receive.{" "}
        {product.plans ? "Billing and security notices are always on." : "Security notices are always on."}
      </p>

      <div className="mb-3">
        <ServiceMissing service="mail">
          This installation sends no email yet. Your choices are kept for later.
        </ServiceMissing>
      </div>

      {query.isPending && (
        <div className="py-6 flex items-center justify-center" role="status">
          <Loader2 className="h-5 w-5 animate-spin text-[var(--color-text-muted)]" />
        </div>
      )}

      {query.isError && (
        <div className="py-4 flex flex-col items-start gap-2">
          <p className="text-sm text-[var(--color-danger)]" role="alert">
            {query.error instanceof ApiError ? query.error.message : "Failed to load your email preferences."}
          </p>
          <button
            type="button"
            onClick={() => void query.refetch()}
            className="inline-flex items-center gap-1.5 text-sm text-[var(--color-accent)] hover:underline"
          >
            <RefreshCw size={13} /> Try again
          </button>
        </div>
      )}

      {query.data && (
        <div>
          {OPT_OUT_ABLE_EMAIL_CATEGORIES.map((category) => (
            <CategoryRow
              key={category}
              category={category}
              on={isOn(category)}
              onToggle={() => toggle(category)}
            />
          ))}
          {ESSENTIAL_EMAIL_CATEGORIES.filter((c) => product.plans || c !== "billing").map((category) => (
            <CategoryRow key={category} category={category} on />
          ))}
        </div>
      )}

      {save.isPending && (
        <p className="mt-2 text-xs text-[var(--color-text-muted)] flex items-center gap-1.5" role="status">
          <Loader2 size={12} className="animate-spin" /> Saving…
        </p>
      )}
      {saveError && (
        <p className="mt-2 text-xs text-[var(--color-danger)]" role="alert">
          {saveError} Your change was rolled back.
        </p>
      )}
    </section>
  );
}
