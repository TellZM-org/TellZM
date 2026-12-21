"use client";

/**
 * Client reader for public published pages (spec 078 T217).
 *
 * Lives OUTSIDE the (app) route group, so it provides its own
 * QueryClientProvider. Uses NO Clerk session, NO Clerk token bridge, and NO
 * member-only queries — every request goes anonymously to
 * GET / POST /public/:workspaceSlug/:pageSlug.
 */
import { useState } from "react";
import Link from "next/link";
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
  useQuery,
} from "@tanstack/react-query";
import {
  Clock,
  FileWarning,
  Loader2,
  Lock,
  ShieldAlert,
} from "lucide-react";
import type { PublicPublishedPageDTO } from "@axon/shared-types";
import {
  fetchPublicPage,
  parsePublicBlocks,
  PublicPageError,
  unlockPublicPage,
} from "../../../../src/lib/public-page";
import { PublicBlockRenderer } from "../../../../src/components/pages/PublicBlockRenderer";

type Props = {
  workspaceSlug: string;
  pageSlug: string;
};

function toPublicPageError(err: unknown): PublicPageError {
  if (err instanceof PublicPageError) return err;
  return new PublicPageError("UNKNOWN", "Unable to load this page. Please try again.", 0);
}

function formatRetryHint(seconds: number | null): string {
  if (!seconds || seconds <= 0) return "Please wait a few minutes before trying again.";
  if (seconds < 60) return `Please wait about ${seconds} seconds before trying again.`;
  const minutes = Math.ceil(seconds / 60);
  return `Please wait about ${minutes} minute${minutes === 1 ? "" : "s"} before trying again.`;
}

function PublishedPageInner({ workspaceSlug, pageSlug }: Props) {
  const [unlockedPage, setUnlockedPage] = useState<PublicPublishedPageDTO | null>(null);
  const [password, setPassword] = useState("");
  const [validationError, setValidationError] = useState<string | null>(null);

  const pageQuery = useQuery({
    queryKey: ["public-page", workspaceSlug, pageSlug],
    queryFn: () => fetchPublicPage(workspaceSlug, pageSlug),
    enabled: Boolean(workspaceSlug && pageSlug),
    retry: false,
    staleTime: 60_000,
  });

  const unlockMutation = useMutation({
    mutationFn: (submittedPassword: string) =>
      unlockPublicPage(workspaceSlug, pageSlug, submittedPassword),
    onSuccess: (data) => {
      setValidationError(null);
      setPassword("");
      setUnlockedPage(data);
    },
  });

  const page = unlockedPage ?? pageQuery.data ?? null;
  const queryError = pageQuery.isError ? toPublicPageError(pageQuery.error) : null;
  const unlockError = unlockMutation.isError ? toPublicPageError(unlockMutation.error) : null;

  const handlePasswordSubmit = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!password.trim()) {
      setValidationError("Please enter the page password.");
      return;
    }
    setValidationError(null);
    unlockMutation.mutate(password);
  };

  // Initial loading state
  if (!page && pageQuery.isPending) {
    return (
      <PageShell>
        <div className="flex flex-col items-center justify-center gap-3 py-24" role="status">
          <Loader2 size={22} className="animate-spin text-text-muted" aria-hidden="true" />
          <p className="text-sm text-text-muted">Loading page…</p>
        </div>
      </PageShell>
    );
  }

  // Not found (404)
  if (!page && (queryError?.status === 404 || unlockError?.status === 404)) {
    return (
      <PageShell>
        <NoticeCard
          icon={<FileWarning size={22} className="text-warning" aria-hidden="true" />}
          title="Page not found"
          body="This published page does not exist or is no longer public."
        >
          <Link
            href="/"
            className="inline-flex items-center justify-center px-5 py-2.5 border border-border hover:border-text-muted/60 text-text text-sm font-medium rounded-md no-underline transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            Go to TellZM
          </Link>
        </NoticeCard>
      </PageShell>
    );
  }

  // Expired (410)
  if (!page && (queryError?.status === 410 || unlockError?.status === 410)) {
    return (
      <PageShell>
        <NoticeCard
          icon={<Clock size={22} className="text-danger" aria-hidden="true" />}
          title="This link has expired"
          body="The publisher set an expiration date on this page and it is no longer available."
        >
          <Link
            href="/"
            className="inline-flex items-center justify-center px-5 py-2.5 border border-border hover:border-text-muted/60 text-text text-sm font-medium rounded-md no-underline transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            Go to TellZM
          </Link>
        </NoticeCard>
      </PageShell>
    );
  }

  // Password-protected prompt (401 PASSWORD_REQUIRED)
  if (!page && queryError?.status === 401 && queryError.code === "PASSWORD_REQUIRED") {
    const isRateLimited =
      unlockError?.status === 429 || unlockError?.code === "RATE_LIMITED";
    const isWrongPassword =
      unlockError?.status === 401 || unlockError?.code === "INVALID_PASSWORD";

    return (
      <PageShell>
        <div className="w-full max-w-md border border-border rounded-lg bg-surface p-8 flex flex-col items-center gap-5">
          <div className="h-12 w-12 rounded-full bg-accent/10 border border-accent/30 flex items-center justify-center">
            {isRateLimited ? (
              <ShieldAlert size={22} className="text-danger" aria-hidden="true" />
            ) : (
              <Lock size={22} className="text-accent" aria-hidden="true" />
            )}
          </div>

          <div className="text-center space-y-1.5">
            <h1 className="text-xl font-semibold tracking-tight text-text">
              {isRateLimited ? "Too many attempts" : "Password protected"}
            </h1>
            <p className="text-sm text-text-muted leading-relaxed">
              {isRateLimited
                ? formatRetryHint(unlockError?.retryAfterSeconds ?? null)
                : "Enter the password to view this published page."}
            </p>
          </div>

          <form onSubmit={handlePasswordSubmit} className="w-full flex flex-col gap-3" noValidate>
            <div className="flex flex-col gap-1.5 text-left">
              <label
                htmlFor="public-page-password"
                className="text-xs font-medium text-text-muted"
              >
                Password
              </label>
              <input
                id="public-page-password"
                name="password"
                type="password"
                autoComplete="current-password"
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                  if (validationError) setValidationError(null);
                }}
                disabled={unlockMutation.isPending}
                placeholder="Enter password"
                aria-invalid={Boolean(validationError || unlockError)}
                className="w-full px-3 py-2.5 bg-bg border border-border rounded-md text-sm text-text placeholder:text-text-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
              />
            </div>

            {validationError && (
              <p className="text-sm text-danger" role="alert">
                {validationError}
              </p>
            )}

            {!validationError && isWrongPassword && (
              <p className="text-sm text-danger" role="alert">
                Incorrect password. Please check and try again.
              </p>
            )}

            {!validationError && isRateLimited && (
              <p className="text-sm text-danger" role="alert">
                Too many password attempts. {formatRetryHint(unlockError?.retryAfterSeconds ?? null)}
              </p>
            )}

            {!validationError && unlockError && !isWrongPassword && !isRateLimited && (
              <p className="text-sm text-danger" role="alert">
                {unlockError.message}
              </p>
            )}

            <button
              type="submit"
              disabled={unlockMutation.isPending}
              className="w-full inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-accent hover:bg-accent-hover text-white text-sm font-medium rounded-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface"
            >
              {unlockMutation.isPending && (
                <Loader2 size={14} className="animate-spin" aria-hidden="true" />
              )}
              {unlockMutation.isPending ? "Checking…" : "Unlock page"}
            </button>
          </form>
        </div>
      </PageShell>
    );
  }

  // Unexpected load error
  if (!page) {
    return (
      <PageShell>
        <NoticeCard
          icon={<FileWarning size={22} className="text-warning" aria-hidden="true" />}
          title="Unable to load this page"
          body={queryError?.message ?? "Check your connection and try again."}
        >
          <button
            type="button"
            onClick={() => void pageQuery.refetch()}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-accent hover:bg-accent-hover text-white text-sm font-medium rounded-md transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            Try again
          </button>
        </NoticeCard>
      </PageShell>
    );
  }

  // Unlocked / open published page view
  const blocks = parsePublicBlocks(page.blocks);

  return (
    <PageShell wide>
      <article className="w-full max-w-3xl mx-auto">
        <header className="mb-8 pb-6 border-b border-border">
          <h1 className="text-3xl md:text-4xl font-bold tracking-tight text-text break-words">
            {page.pageTitle}
          </h1>
          {page.mode === "snapshot" && page.snapshotAt && (
            <p className="text-xs text-text-muted mt-2">
              Snapshot published {new Date(page.snapshotAt).toLocaleDateString()}
            </p>
          )}
        </header>

        <PublicBlockRenderer blocks={blocks} />

        {page.watermark && (
          <footer className="mt-12 pt-6 border-t border-border/60 text-xs text-text-muted text-center select-none">
            {page.watermark}
          </footer>
        )}
      </article>
    </PageShell>
  );
}

function PageShell({
  children,
  wide = false,
}: {
  children: React.ReactNode;
  wide?: boolean;
}) {
  return (
    <main className="min-h-screen bg-bg text-text flex flex-col">
      <header className="border-b border-border/60">
        <div
          className={`${wide ? "max-w-3xl" : "max-w-[640px]"} mx-auto px-6 h-14 flex items-center justify-between`}
        >
          <Link
            href="/"
            className="flex items-center gap-2.5 no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent rounded-sm"
          >
            <svg viewBox="0 0 24 24" width="18" height="18" fill="none" aria-hidden="true">
              <rect x="3" y="3" width="7" height="7" rx="1.5" fill="var(--color-accent)" />
              <rect x="14" y="3" width="7" height="7" rx="1.5" fill="var(--color-accent)" opacity="0.5" />
              <rect x="3" y="14" width="7" height="7" rx="1.5" fill="var(--color-accent)" opacity="0.5" />
              <rect x="14" y="14" width="7" height="7" rx="1.5" fill="var(--color-accent)" opacity="0.25" />
            </svg>
            <span className="text-sm font-semibold tracking-tight text-text">TellZM</span>
          </Link>
        </div>
      </header>
      <div
        className={`flex-1 px-6 py-10 md:py-12 ${
          wide ? "" : "flex items-center justify-center"
        }`}
      >
        {children}
      </div>
    </main>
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

export function PublishedPageClient({ workspaceSlug, pageSlug }: Props) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { retry: false },
          mutations: { retry: false },
        },
      }),
  );

  return (
    <QueryClientProvider client={queryClient}>
      <PublishedPageInner workspaceSlug={workspaceSlug} pageSlug={pageSlug} />
    </QueryClientProvider>
  );
}
