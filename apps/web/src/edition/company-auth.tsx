"use client";

import Link from "next/link";
import { useRef, useState, type RefObject } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, KeyRound, Loader2, ShieldOff, X } from "lucide-react";
import type {
  AuthAdminResetPasswordLinkResponse,
  CompanySignInSettingsResponse,
} from "@axon/shared-types";
import {
  AUTH_ADMIN_CANNOT_ACT_ON_OWNER,
  AUTH_ADMIN_REQUIRE_TWO_STEP,
  AUTH_ADMIN_SELF_ACTION,
  AUTH_ADMIN_TARGET_PENDING,
} from "@axon/shared-types";
import { personName } from "../lib/person-name";
import type {
  CompanyMemberSignInActionsProps,
  InviteLinkShownOnceProps,
} from "../edition-types/company-auth";
import { useParams } from "next/navigation";
import { api, ApiError } from "../lib/api-client";
import { ask } from "../lib/question";
import { copyToClipboard } from "../lib/copy-to-clipboard";
import { Button } from "../components/ui/Button";
import { DialogContent } from "../components/ui/DialogContent";
import { useToast } from "../components/ui/Toast";
import { useCompanyBySlug } from "../hooks/useCompanyBySlug";
import { useCompanyMembers } from "../hooks/useCompanyMembers";
import { useMe } from "../hooks/useWorkspace";
import { apiRefusalMessage } from "./account-security/api-errors";

const signInSettingsKey = (companyId: string | undefined) => ["company", companyId, "sign-in-settings"] as const;

export function InviteLinkShownOnce({ inviteUrl, onDismiss }: InviteLinkShownOnceProps) {
  const [copyHint, setCopyHint] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);

  return (
    <div className="rounded-lg border border-accent/40 bg-accent/10 p-4 space-y-2" role="status">
      <p className="text-sm text-text">
        Copy this invitation link now. For security it is shown only this once.
      </p>
      <div className="flex gap-2 items-stretch">
        <input
          ref={field}
          readOnly
          value={inviteUrl}
          className="flex-1 text-xs font-mono bg-surface border border-border rounded px-2 py-1.5 text-text"
          aria-label="Invitation link"
        />
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            void (async () => {
              const result = await copyToClipboard(
                () => inviteUrl,
                () => field.current?.select(),
              );
              setCopyHint(result.message);
            })();
          }}
          icon={<Copy size={14} />}
        >
          Copy
        </Button>
      </div>
      {copyHint ? (
        <p className="text-xs text-text-muted" role="status">
          {copyHint}
        </p>
      ) : null}
      <button type="button" className="text-xs text-text-muted hover:text-text" onClick={onDismiss}>
        Dismiss
      </button>
    </div>
  );
}

export function CompanyMemberSignInActions({ companyId, member, actorRole }: CompanyMemberSignInActionsProps) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const me = useMe();
  const settings = useQuery({
    queryKey: signInSettingsKey(companyId),
    queryFn: () => api.get<CompanySignInSettingsResponse>(`/companies/${companyId}/sign-in-settings`),
    enabled: actorRole === "OWNER" || actorRole === "ADMIN",
  });
  const [resetLink, setResetLink] = useState<string | null>(null);
  const resetPasswordButtonRef = useRef<HTMLButtonElement>(null);
  const resetPassword = useMutation({
    mutationFn: () =>
      api.post<AuthAdminResetPasswordLinkResponse>(
        `/companies/${companyId}/members/${member.userId}/reset-password-link`,
      ),
    // The answer holds the link: it may not stay in the cache after the dialog.
    gcTime: 0,
    onSuccess: (data) => setResetLink(data.resetUrl),
    onError: (err) => toast("error", adminActionError(err)),
  });
  const resetTwoStep = useMutation({
    mutationFn: () => api.post(`/companies/${companyId}/members/${member.userId}/reset-two-step`),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: signInSettingsKey(companyId) });
      toast("success", "Two-step sign-in was reset and their sessions were ended.");
    },
    onError: (err) => toast("error", adminActionError(err)),
  });

  const closeResetLink = () => {
    setResetLink(null);
    resetPassword.reset();
  };

  if (actorRole !== "OWNER" && actorRole !== "ADMIN") return null;
  if (!me.data || member.userId === me.data.id) return null;
  if (member.role === "OWNER" && actorRole !== "OWNER") return null;
  if (!settings.data) return null;

  const meta = settings.data.members.find((row) => row.userId === member.userId);
  if (!meta?.hasPassword) return null;
  const twoStepOn = meta.twoStep;

  return (
    <div className="flex flex-col items-end gap-1">
      <Button
        ref={resetPasswordButtonRef}
        type="button"
        variant="ghost"
        size="sm"
        disabled={resetPassword.isPending}
        onClick={() => resetPassword.mutate()}
        icon={<KeyRound size={13} />}
      >
        Reset password link
      </Button>
      {twoStepOn ? (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={resetTwoStep.isPending}
          onClick={() => {
            void (async () => {
              const yes = await ask({
                title: "Reset two-step sign-in?",
                message:
                  "Their two-step sign-in will be removed, all their sessions will end, and they will be told to set it up again.",
                confirm: "Reset two-step",
                cancel: "Cancel",
                tone: "danger",
              });
              if (yes) resetTwoStep.mutate();
            })();
          }}
          icon={<ShieldOff size={13} />}
        >
          Reset two-step sign-in
        </Button>
      ) : null}
      {resetLink ? (
        <ResetLinkDialog
          url={resetLink}
          onClose={closeResetLink}
          restoreFocusFallbackRef={resetPasswordButtonRef}
        />
      ) : null}
    </div>
  );
}

function ResetLinkDialog({
  url,
  onClose,
  restoreFocusFallbackRef,
}: {
  url: string;
  onClose: () => void;
  restoreFocusFallbackRef?: RefObject<HTMLElement | null>;
}) {
  const [copyHint, setCopyHint] = useState<string | null>(null);
  const field = useRef<HTMLInputElement>(null);

  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/60 z-[80]" />
        <DialogContent
          restoreFocusFallbackRef={restoreFocusFallbackRef}
          className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-full max-w-md bg-surface border border-border rounded-xl shadow-2xl z-[80] p-6 space-y-3"
        >
          <ResetDialogHeader onClose={onClose} />
          <p className="text-sm text-text-muted">
            This link is shown once and is valid for 24 hours. The member opens it to choose a new
            password.
          </p>
          <input
            ref={field}
            readOnly
            value={url}
            aria-label="Reset password link"
            className="w-full text-xs font-mono border border-border rounded px-2 py-1.5 bg-surface-2 text-text"
          />
          {copyHint ? (
            <p className="text-xs text-text-muted" role="status">
              {copyHint}
            </p>
          ) : null}
          <div className="flex gap-2 justify-end">
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                void (async () => {
                  const result = await copyToClipboard(
                    () => url,
                    () => field.current?.select(),
                  );
                  setCopyHint(result.message);
                })();
              }}
            >
              Copy
            </Button>
            <Dialog.Close asChild>
              <Button type="button">Close</Button>
            </Dialog.Close>
          </div>
        </DialogContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function ResetDialogHeader({ onClose }: { onClose: () => void }) {
  return (
    <div className="flex items-center justify-between gap-2">
      <Dialog.Title className="text-base font-semibold text-text">Reset password link</Dialog.Title>
      <button
        type="button"
        onClick={onClose}
        className="p-1 rounded hover:bg-surface-2 text-text-muted"
        aria-label="Close"
      >
        <X size={16} />
      </button>
    </div>
  );
}

function adminActionError(err: unknown): string {
  if (err instanceof ApiError) {
    switch (err.code) {
      case AUTH_ADMIN_CANNOT_ACT_ON_OWNER:
        return "Only an owner can reset another owner's sign-in.";
      case AUTH_ADMIN_SELF_ACTION:
        return "Use your account security page for your own password and two-step sign-in.";
      case AUTH_ADMIN_TARGET_PENDING:
        return "This person has not finished joining yet.";
      default:
        return apiRefusalMessage(err);
    }
  }
  return "Something went wrong.";
}

function TwoStepRequirementSwitch({
  checked,
  disabled,
  onRequestChange,
}: {
  checked: boolean;
  disabled: boolean;
  onRequestChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label="Require two-step sign-in for every member"
      disabled={disabled}
      onClick={() => onRequestChange(!checked)}
      className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
        checked ? "bg-accent" : "bg-surface-2"
      } ${disabled ? "opacity-60 cursor-not-allowed" : ""}`}
    >
      <span
        className={`inline-block h-4 w-4 rounded-full bg-white transition-transform ${
          checked ? "translate-x-6" : "translate-x-1"
        }`}
      />
    </button>
  );
}

export function CompanySecuritySettingsPage() {
  const { companySlug } = useParams<{ companySlug: string }>();
  const { data: company } = useCompanyBySlug(companySlug);
  const { data: members } = useCompanyMembers(company?.id);
  const qc = useQueryClient();
  const settings = useQuery({
    queryKey: signInSettingsKey(company?.id),
    queryFn: () => api.get<CompanySignInSettingsResponse>(`/companies/${company!.id}/sign-in-settings`),
    enabled: !!company?.id && (company.callerRole === "OWNER" || company.callerRole === "ADMIN"),
  });
  const [policyError, setPolicyError] = useState<string | null>(null);

  const toggle = useMutation({
    mutationFn: (required: boolean) =>
      api.put<{ required: boolean }>(`/companies/${company!.id}/two-step-requirement`, { required }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: signInSettingsKey(company?.id) });
      setPolicyError(null);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.code === AUTH_ADMIN_REQUIRE_TWO_STEP) {
        setPolicyError("Turn on two-step sign-in on your own account before you require it for everyone.");
        return;
      }
      setPolicyError(err instanceof ApiError ? err.message : "Could not update the requirement.");
    },
  });

  if (!company) {
    return (
      <div className="flex items-center justify-center p-12">
        <Loader2 size={20} className="animate-spin text-text-muted" />
      </div>
    );
  }

  const canManage = company.callerRole === "OWNER" || company.callerRole === "ADMIN";
  if (!canManage) {
    return (
      <div className="max-w-3xl mx-auto p-6">
        <AccessDeniedPane />
      </div>
    );
  }

  if (settings.isPending) {
    return (
      <div className="max-w-3xl mx-auto p-6 flex items-center gap-2 text-sm text-text-muted">
        <Loader2 size={18} className="animate-spin" /> Loading…
      </div>
    );
  }

  if (!settings.data) {
    return (
      <div className="max-w-3xl mx-auto p-6 space-y-3">
        <p className="text-sm text-text-muted">We could not load security settings.</p>
        <Button type="button" variant="secondary" onClick={() => void settings.refetch()}>
          Try again
        </Button>
      </div>
    );
  }

  const data = settings.data;
  const activeMembers = (members ?? []).filter((m) => !m.pending && m.isActive);
  const nameById = new Map(activeMembers.map((m) => [m.userId, personName(m.user)]));
  const missing = data.members
    .filter((row) => !row.twoStep)
    .map((row) => nameById.get(row.userId))
    .filter((name): name is string => !!name);

  return (
    <div className="max-w-3xl mx-auto p-6 space-y-6">
      <header>
        <h1 className="text-xl font-semibold text-text">Security</h1>
        <p className="mt-1 text-sm text-text-muted">Sign-in requirements for this company.</p>
      </header>
      <section className="border border-border rounded-xl bg-surface p-6 space-y-4">
        <div className="flex items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-text">Require two-step sign-in</h2>
            <p className="text-sm text-text-muted mt-1">
              Every member must set up two-step sign-in before they can use the app.
            </p>
          </div>
          <TwoStepRequirementSwitch
            checked={data.twoStepRequired}
            disabled={toggle.isPending}
            onRequestChange={(next) => {
              void (async () => {
                if (next) {
                  const yes = await ask({
                    title: "Require two-step sign-in?",
                    message:
                      missing.length > 0
                        ? `These members do not have it yet: ${missing.join(", ")}. They will be asked to set it up before their next request.`
                        : "Every active member already has two-step sign-in.",
                    confirm: "Require two-step sign-in",
                    cancel: "Cancel",
                    tone: "danger",
                  });
                  if (!yes) return;
                }
                toggle.mutate(next);
              })();
            }}
          />
        </div>
        {policyError ? (
          <p className="text-sm text-danger" role="alert">
            {policyError}{" "}
            <Link href="/account/security" className="text-accent underline">
              Account security
            </Link>
          </p>
        ) : null}
      </section>
    </div>
  );
}

function AccessDeniedPane() {
  return (
    <div className="border border-danger/40 bg-danger/10 rounded-xl p-4 text-sm text-danger">
      <div className="font-medium text-text">You do not have access</div>
      <p className="mt-1 text-text-muted">Only company owners and administrators can change security settings.</p>
    </div>
  );
}
