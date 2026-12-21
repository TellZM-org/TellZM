"use client";

/**
 * Invite landing page (spec 078 T145, phase 8). Public route — lives OUTSIDE
 * the (app) group, so there is no app-wide React Query provider above it: the
 * page carries its own QueryClientProvider exactly like app/page.tsx does for
 * its landing content (a bare useQuery here passed every check and still
 * answered 500 on the server — see src/lib/__tests__/invite-page.render).
 *
 * States (API contract in packages/shared-types/src/invites.ts, routes in
 * apps/api/src/routes/invites.route.ts):
 *   loading / unknown link (404) / expired (410 INVITE_EXPIRED) /
 *   already used (410 INVITE_USED) / signed out (sign up + sign in, both
 *   return here via the redirect_url parameter) / signed in (Accept, Decline)
 *   / signed in as the wrong address (403 INVITE_EMAIL_MISMATCH → sign out).
 * A signed-in 404 is the post-sign-up case: the first signed-in request
 * already accepted every open invite for the verified address, so the lookup
 * no longer finds the token — it reads as good news, not as an error.
 */
import { useEffect, useState } from "react";
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
  useQuery,
} from "@tanstack/react-query";
import { InviteSignedOutActions, useAuth, useSignOut } from "@edition/auth";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { format } from "date-fns";
import {
  Building2,
  CheckCircle2,
  Loader2,
  LogOut,
  Mail,
  MailWarning,
  Users,
} from "lucide-react";
import type { InviteAcceptResult, InviteActionResult, InviteLookup, InviteType } from "@axon/shared-types";
import { INVITE_EMAIL_MISMATCH, INVITE_EXPIRED, INVITE_USED } from "@axon/shared-types";
import { api, ApiError, setTokenGetter } from "../../../src/lib/api-client";
import { confirmDiscardingUnsavedWork } from "../../../src/lib/unsaved-work";
import { QuestionHost } from "../../../src/components/ui/QuestionDialog";

type CompanyLite = { id: string; name: string; slug: string };
type WorkspaceLite = { id: string; name: string; slug: string };

type ActionError = { code: string; status: number; message: string };

function toActionError(err: unknown): ActionError {
  if (err instanceof ApiError) {
    return { code: err.code, status: err.status, message: err.message };
  }
  return { code: "UNKNOWN", status: 0, message: "Something went wrong. Please try again." };
}

/**
 * The app-wide Providers never mounts on this public page, so the Clerk JWT
 * bridge that api-client authenticates with is missing — mount the same
 * bridge here, or Accept/Decline go out without an Authorization header.
 */
function ClerkApiTokenBridge() {
  const { getToken } = useAuth();
  useEffect(() => {
    setTokenGetter(() => getToken());
  }, [getToken]);
  return null;
}

function formatDate(iso: string): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  try {
    return format(date, "d MMM yyyy");
  } catch {
    return null;
  }
}

function InviteContent() {
  const params = useParams<{ token: string }>();
  const token = params?.token;
  const router = useRouter();
  const { isLoaded, isSignedIn } = useAuth();
  const signOut = useSignOut();
  const [actionError, setActionError] = useState<ActionError | null>(null);
  const [declined, setDeclined] = useState(false);
  const [joining, setJoining] = useState<InviteType | null>(null);

  const invitePath = `/invite/${token ?? ""}`;
  const signInHref = `/sign-in?redirect_url=${encodeURIComponent(invitePath)}`;
  const signUpHref = `/sign-up?redirect_url=${encodeURIComponent(invitePath)}`;

  const lookup = useQuery({
    queryKey: ["invite", token],
    queryFn: () => api.get<InviteLookup>(`/invites/${token}`),
    enabled: !!token,
    retry: false,
    staleTime: 60_000,
  });

  const accept = useMutation({
    mutationFn: () => api.post<InviteAcceptResult>(`/invites/${token}/accept`),
    onSuccess: (result) => {
      setActionError(null);
      setJoining(result.inviteType);
      router.replace(result.inviteType === "workspace" ? `/${result.slug}` : `/companies/${result.slug}`);
    },
    onError: (err) => {
      const failure = toActionError(err);
      // Right after sign-up the first signed-in request has already accepted
      // every open invite for the verified address, so this token is gone
      // (404) although the person is in. Open the place if their own lists
      // show it; otherwise say what happened.
      if (failure.status === 404 && lookup.data) {
        void openIfAlreadyJoined(lookup.data, failure);
        return;
      }
      setActionError(failure);
    },
  });

  const decline = useMutation({
    mutationFn: () => api.post<InviteActionResult>(`/invites/${token}/decline`),
    onSuccess: () => {
      setDeclined(true);
      setActionError(null);
    },
    onError: (err) => setActionError(toActionError(err)),
  });

  const openIfAlreadyJoined = async (invite: InviteLookup, failure: ActionError) => {
    try {
      const list =
        invite.inviteType === "workspace"
          ? await api.get<WorkspaceLite[]>("/workspaces")
          : await api.get<CompanyLite[]>("/companies");
      const matches = list.filter((entry) => entry.name === invite.name);
      // Only an unambiguous match is opened: two places of the same name
      // would make this a guess.
      const only = matches.length === 1 ? matches[0] : undefined;
      if (only) {
        setJoining(invite.inviteType);
        router.replace(invite.inviteType === "workspace" ? `/${only.slug}` : `/companies/${only.slug}`);
        return;
      }
    } catch {
      // fall through to the notice
    }
    setActionError(failure);
  };

  if (!isLoaded) {
    return (
      <PageShell>
        <LoadingBlock label="Loading…" />
      </PageShell>
    );
  }

  if (!token) {
    return (
      <PageShell>
        <NoticeCard
          icon={<MailWarning size={22} className="text-warning" />}
          title="This invitation link is not valid."
          body="The link looks incomplete. Ask for a new invitation to be sent to you."
        >
          <LinkButton href="/" variant="secondary">
            Go to TellZM
          </LinkButton>
        </NoticeCard>
      </PageShell>
    );
  }

  const lookupError: ApiError | null =
    lookup.error instanceof ApiError ? lookup.error : null;
  let effectiveError: ActionError | null = null;
  if (actionError && actionError.status === 410) {
    effectiveError = actionError;
  } else if (lookupError && lookupError.status === 410) {
    effectiveError = {
      code: lookupError.code,
      status: lookupError.status,
      message: lookupError.message,
    };
  }
  const expiredShown = effectiveError?.code === INVITE_EXPIRED;
  const usedShown = effectiveError?.code === INVITE_USED;
  const notFoundShown = !expiredShown && !usedShown && (lookupError?.status === 404 || actionError?.status === 404);
  const emailMismatch = actionError?.code === INVITE_EMAIL_MISMATCH;
  const otherActionError =
    actionError && !expiredShown && !usedShown && !notFoundShown && !emailMismatch
      ? actionError
      : null;
  const invite = lookup.data;

  const lookupFailedOther =
    lookup.isError &&
    lookupError !== null &&
    lookupError.status !== 404 &&
    lookupError.status !== 410;

  return (
    <PageShell>
      {lookup.isPending && <LoadingBlock label="Loading invitation…" />}

      {lookupFailedOther && (
        <NoticeCard
          icon={<MailWarning size={22} className="text-warning" />}
          title="We couldn't load this invitation."
          body="Check your connection and try again. If it keeps failing, ask for the invitation to be sent again."
        >
          <button
            type="button"
            onClick={() => void lookup.refetch()}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 bg-accent hover:bg-accent-hover text-white text-sm font-medium rounded-md transition-colors"
          >
            Try again
          </button>
        </NoticeCard>
      )}

      {notFoundShown && (
        <NoticeCard
          icon={<MailWarning size={22} className="text-warning" />}
          title="This invitation link is not valid."
          body={
            isSignedIn
              ? "This invitation is no longer open. If you have just joined, it is already in your account."
              : "It may have been used, withdrawn, or mistyped."
          }
        >
          {isSignedIn ? (
            <LinkButton href="/" variant="primary">
              Go to TellZM
            </LinkButton>
          ) : (
            <div className="flex items-center justify-center gap-3 flex-wrap">
              <LinkButton href={signInHref} variant="primary">
                Sign in
              </LinkButton>
              <LinkButton href="/" variant="secondary">
                Go to TellZM
              </LinkButton>
            </div>
          )}
        </NoticeCard>
      )}

      {expiredShown && (
        <NoticeCard
          icon={<MailWarning size={22} className="text-danger" />}
          title="This invitation has expired."
          body="Ask an administrator to send you a new invitation."
        >
          {!isSignedIn && (
            <LinkButton href={signInHref} variant="secondary">
              Sign in
            </LinkButton>
          )}
        </NoticeCard>
      )}

      {usedShown && (
        <NoticeCard
          icon={<CheckCircle2 size={22} className="text-success" />}
          title="This invitation has already been used."
          body="If it was you who joined, you are all set — just sign in."
        >
          {isSignedIn ? (
            <LinkButton href="/" variant="primary">
              Go to TellZM
            </LinkButton>
          ) : (
            <LinkButton href={signInHref} variant="primary">
              Sign in
            </LinkButton>
          )}
        </NoticeCard>
      )}

      {!lookup.isPending && !lookupError && !effectiveError && invite && (
        <div className="w-full max-w-md border border-border rounded-lg bg-surface p-8 text-center flex flex-col items-center gap-4">
          <div className="h-14 w-14 rounded-full bg-accent/10 border border-accent/30 flex items-center justify-center">
            {invite.inviteType === "company" ? (
              <Building2 size={24} className="text-accent" />
            ) : (
              <Users size={24} className="text-accent" />
            )}
          </div>
          <div>
            <p className="text-xs uppercase tracking-[0.2em] text-text-muted font-mono mb-2">
              {invite.inviteType === "company" ? "Company invitation" : "Workspace invitation"}
            </p>
            <h1 className="text-2xl font-semibold tracking-tight text-text break-words">
              {invite.name}
            </h1>
          </div>
          <dl className="w-full flex flex-col gap-2 text-sm">
            {invite.inviterName && (
              <div className="flex items-center justify-between gap-3 text-left">
                <dt className="text-text-muted shrink-0">Invited by</dt>
                <dd className="text-text truncate">{invite.inviterName}</dd>
              </div>
            )}
            <div className="flex items-center justify-between gap-3 text-left">
              <dt className="text-text-muted shrink-0 flex items-center gap-1.5">
                <Mail size={13} /> Sent to
              </dt>
              <dd className="text-text truncate">{invite.email}</dd>
            </div>
            {formatDate(invite.expiresAt) && (
              <div className="flex items-center justify-between gap-3 text-left">
                <dt className="text-text-muted shrink-0">Open until</dt>
                <dd className="text-text">{formatDate(invite.expiresAt)}</dd>
              </div>
            )}
          </dl>

          {joining && (
            <p className="text-sm text-success flex items-center gap-2" role="status">
              <Loader2 size={14} className="animate-spin" />
              {joining === "company"
                ? "You're in — opening the company…"
                : "You're in — opening the workspace…"}
            </p>
          )}

          {declined && (
            <p className="text-sm text-text-muted flex items-center gap-2" role="status">
              <CheckCircle2 size={14} className="text-success" />
              Invitation declined. You can close this page.
            </p>
          )}

          {emailMismatch && (
            <div className="w-full border border-warning/40 bg-warning/10 rounded-md p-4 flex flex-col items-center gap-3">
              <MailWarning size={18} className="text-warning shrink-0" />
              <p className="text-sm text-text">
                This invitation was sent to a different email address
                {invite.email ? ` (${invite.email})` : ""}. Sign out, then sign up or
                sign in with the invited address.
              </p>
              <button
                type="button"
                onClick={() => {
                  void (async () => {
                    if (await confirmDiscardingUnsavedWork()) void signOut({ redirectUrl: invitePath });
                  })();
                }}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-md border border-border bg-surface-2 hover:bg-surface text-text text-sm font-medium transition-colors"
              >
                <LogOut size={14} /> Sign out
              </button>
            </div>
          )}

          {otherActionError && (
            <p className="w-full text-sm text-danger" role="alert">
              {otherActionError.message}
            </p>
          )}

          {!declined && !joining && !emailMismatch && (
            <div className="w-full flex flex-col gap-2 mt-1">
              {isSignedIn ? (
                <>
                  <button
                    type="button"
                    onClick={() => accept.mutate()}
                    disabled={accept.isPending || decline.isPending}
                    className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 bg-accent hover:bg-accent-hover text-white text-sm font-medium rounded-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {accept.isPending && <Loader2 size={14} className="animate-spin" />}
                    Accept invitation
                  </button>
                  <button
                    type="button"
                    onClick={() => decline.mutate()}
                    disabled={accept.isPending || decline.isPending}
                    className="w-full inline-flex items-center justify-center gap-2 px-5 py-3 border border-border hover:border-text-muted/60 text-text text-sm font-medium rounded-md transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                  >
                    {decline.isPending && <Loader2 size={14} className="animate-spin" />}
                    Decline
                  </button>
                </>
              ) : (
                <InviteSignedOutActions
                  token={token}
                  invite={invite}
                  signInHref={signInHref}
                  signUpHref={signUpHref}
                  invitePath={invitePath}
                  onTerminalInviteError={(failure) => setActionError(failure)}
                />
              )}
            </div>
          )}
        </div>
      )}
    </PageShell>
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

function LoadingBlock({ label }: { label: string }) {
  return (
    <div className="flex flex-col items-center gap-3 py-12" role="status">
      <Loader2 size={22} className="animate-spin text-text-muted" />
      <p className="text-sm text-text-muted">{label}</p>
    </div>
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

function LinkButton({
  href,
  variant,
  children,
}: {
  href: string;
  variant: "primary" | "secondary";
  children: React.ReactNode;
}) {
  const styles =
    variant === "primary"
      ? "bg-accent hover:bg-accent-hover text-white"
      : "border border-border hover:border-text-muted/60 text-text";
  return (
    <Link
      href={href}
      className={`inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-medium rounded-md no-underline transition-colors ${styles}`}
    >
      {children}
    </Link>
  );
}

export default function InvitePage() {
  const [queryClient] = useState(
    () => new QueryClient({ defaultOptions: { queries: { retry: false } } }),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <ClerkApiTokenBridge />
      <InviteContent />
      {/* The sign-out asks here when a page's text is not stored yet (outside the app's providers). */}
      <QuestionHost />
    </QueryClientProvider>
  );
}
