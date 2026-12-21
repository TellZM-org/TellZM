"use client";

/**
 * Unsubscribe confirmation page (spec 078 T156, phase 9). Public route —
 * lives OUTSIDE the (app) group like the invite page, and because it uses a
 * query hook it carries its own QueryClientProvider (no app provider above
 * a public page). No Clerk token bridge: the unsubscribe POST authenticates
 * with the signed token itself, never with a session.
 *
 * Mail scanners and preview panes follow links, so OPENING this page must
 * change NOTHING: it sends no request on load. One button POSTs the token
 * back to the API (GET|POST /email/unsubscribe), which flips the category
 * opt-out server-side. Every text here is generic — the page never says
 * whether an address or an account exists, so an absent one leaks nothing.
 */
import { Suspense, useState } from "react";
import { QueryClient, QueryClientProvider, useMutation } from "@tanstack/react-query";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { CheckCircle2, Loader2, MailX, MailWarning } from "lucide-react";
import { api, ApiError } from "../../../src/lib/api-client";

function UnsubscribeContent() {
  const params = useSearchParams();
  const token = params?.get("token") ?? "";

  const unsubscribe = useMutation({
    mutationFn: () => api.post<void>(`/email/unsubscribe?token=${encodeURIComponent(token)}`),
  });

  if (!token) {
    return (
      <NoticeCard
        icon={<MailWarning size={22} className="text-warning" />}
        title="This unsubscribe link is not valid."
        body="The link looks incomplete. Use the link from the email you received."
      />
    );
  }

  if (unsubscribe.isSuccess) {
    return (
      <NoticeCard
        icon={<CheckCircle2 size={22} className="text-success" />}
        title="You're unsubscribed."
        body="These emails are now off. You can turn them back on anytime: sign in and open the Email section of your profile."
      >
        <Link
          href="/profile"
          className="inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-accent hover:bg-accent-hover text-white text-sm font-medium rounded-md no-underline transition-colors"
        >
          Open your profile
        </Link>
      </NoticeCard>
    );
  }

  const failure: ApiError | null = unsubscribe.isError
    ? unsubscribe.error instanceof ApiError
      ? unsubscribe.error
      : new ApiError("UNKNOWN", "Something went wrong. Please try again.", 0)
    : null;

  if (failure && failure.status === 400) {
    return (
      <NoticeCard
        icon={<MailWarning size={22} className="text-warning" />}
        title="This unsubscribe link is not valid."
        body="The link may have been mistyped or is no longer usable. Use the link from the email you received."
      />
    );
  }

  return (
    <NoticeCard
      icon={<MailX size={22} className="text-accent" />}
      title="Unsubscribe from these emails?"
      body="One click turns off the emails this link was for. You can turn them back on anytime from the Email section of your profile."
    >
      {failure && (
        <p className="w-full text-sm text-danger" role="alert">
          {failure.message}
        </p>
      )}
      <button
        type="button"
        onClick={() => unsubscribe.mutate()}
        disabled={unsubscribe.isPending}
        className="inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-accent hover:bg-accent-hover text-white text-sm font-medium rounded-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {unsubscribe.isPending && <Loader2 size={14} className="animate-spin" />}
        Unsubscribe
      </button>
    </NoticeCard>
  );
}

function NoticeCard({
  icon,
  title,
  body,
  children,
}: {
  icon: React.ReactNode;
  title: string;
  body: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="w-full max-w-md border border-border rounded-lg bg-surface p-8 text-center flex flex-col items-center gap-4">
      <div className="h-12 w-12 rounded-full bg-surface-2 border border-border flex items-center justify-center">
        {icon}
      </div>
      <h1 className="text-xl font-semibold tracking-tight text-text">{title}</h1>
      <p className="text-sm text-text-muted leading-relaxed">{body}</p>
      {children}
    </div>
  );
}

function PageShell({ children }: { children: React.ReactNode }) {
  return (
    <main className="min-h-screen bg-bg text-text flex flex-col">
      <header className="border-b border-border/60">
        <div className="max-w-[640px] mx-auto px-6 h-14 flex items-center">
          <Link href="/" className="flex items-center gap-2.5 no-underline">
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" aria-hidden="true">
              <rect x="3" y="3" width="7" height="7" rx="1.5" fill="#7C6FF7" />
              <rect x="14" y="3" width="7" height="7" rx="1.5" fill="#7C6FF7" opacity="0.5" />
              <rect x="3" y="14" width="7" height="7" rx="1.5" fill="#7C6FF7" opacity="0.5" />
              <rect x="14" y="14" width="7" height="7" rx="1.5" fill="#7C6FF7" opacity="0.25" />
            </svg>
            <span className="text-sm font-semibold tracking-tight text-text">TellZM</span>
          </Link>
        </div>
      </header>
      <div className="flex-1 flex items-center justify-center px-4 py-12">{children}</div>
    </main>
  );
}

export default function EmailUnsubscribedPage() {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
      }),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <PageShell>
        {/* useSearchParams needs a Suspense boundary for the static shell —
            the token is read client-side only, never on the server. */}
        <Suspense fallback={null}>
          <UnsubscribeContent />
        </Suspense>
      </PageShell>
    </QueryClientProvider>
  );
}
