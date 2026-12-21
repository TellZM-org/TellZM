"use client";

import { useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X, Loader2, AlertTriangle } from "lucide-react";
import { api, ApiError } from "../../lib/api-client";
import { DialogContent } from "../ui/DialogContent";
import { IDENTITY_NOT_EDITABLE } from "@axon/shared-types";

const IDENTITY_NOT_EDITABLE_NOTICE =
  "Email, phone and password can be changed only by the member. Ask them to use “Forgot password?” on the sign-in page, or to update their details in their own account settings.";

type Member = {
  userId: string;
  // Spec 078 phase 8: an expired pending invite reads as "expired".
  status?: "pending" | "expired" | "active" | "deactivated";
  user: {
    name: string | null;
    email: string;
    phone?: string | null;
  };
};

type Props = {
  workspaceId: string;
  member: Member;
  onClose: () => void;
  onSaved: () => void;
  onInviteUrl?: (inviteUrl: string) => void;
};

export function EditMemberProfileDialog({ workspaceId, member, onClose, onSaved, onInviteUrl }: Props) {
  const isPending = member.status === "pending";
  const [name, setName] = useState(member.user.name ?? "");
  const [email, setEmail] = useState(member.user.email);
  const [phone, setPhone] = useState(member.user.phone ?? "");
  const [submitting, setSubmitting] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const submit = async () => {
    setSubmitting(true);
    setErr(null);
    const patch: Record<string, unknown> = {};
    if (name.trim() !== (member.user.name ?? "")) patch["name"] = name.trim();
    if (isPending) {
      if (email.trim() !== member.user.email) patch["email"] = email.trim();
      const trimmedPhone = phone.trim();
      if (trimmedPhone !== (member.user.phone ?? "")) {
        patch["phone"] = trimmedPhone === "" ? null : trimmedPhone;
      }
    }
    if (Object.keys(patch).length === 0) {
      onClose();
      return;
    }
    try {
      const updated = await api.patch<{
        email: string;
        inviteUrl?: string;
      }>(`/workspaces/${workspaceId}/members/${member.userId}/profile`, patch);
      if (updated.inviteUrl) onInviteUrl?.(updated.inviteUrl);
      onSaved();
      onClose();
    } catch (e) {
      if (e instanceof ApiError && e.code === IDENTITY_NOT_EDITABLE) {
        // For a pending invitee the server explains what to do instead
        // (remove and invite the correct address); show that as it is.
        setErr(isPending ? e.message : IDENTITY_NOT_EDITABLE_NOTICE);
      } else {
        const msg = e instanceof ApiError
          ? `${e.message}${e.code ? ` (${e.code})` : ""}`
          : e instanceof Error ? e.message : "Update failed";
        setErr(msg);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog.Root open onOpenChange={(o) => !o && !submitting && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/60 z-50" />
        <DialogContent className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-full max-w-md bg-surface border border-border rounded-lg shadow-2xl z-50 flex flex-col">
          <div className="px-4 py-3 border-b border-border flex items-center justify-between">
            <Dialog.Title className="text-sm font-semibold text-text">
              Edit member profile
              {isPending && (
                <span className="ml-2 text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded bg-warning/10 text-warning border border-warning/30 font-medium">
                  Invited
                </span>
              )}
            </Dialog.Title>
            <button onClick={onClose} disabled={submitting} className="text-text-muted hover:text-text disabled:opacity-50">
              <X size={16} />
            </button>
          </div>
          <div className="p-4 space-y-3">
            {err && (
              <div className="flex items-start gap-2 text-xs text-danger bg-danger/10 border border-danger/30 rounded p-2">
                <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                <span>{err}</span>
              </div>
            )}
            {isPending ? (
              <div className="text-[11px] text-text-muted bg-surface-2/60 border border-border rounded p-2">
                This user hasn't accepted their invite yet. Changes save to the local profile and the
                invite is automatically resent if you change their email.
              </div>
            ) : (
              <div className="text-[11px] text-text-muted bg-surface-2/60 border border-border rounded p-2">
                {IDENTITY_NOT_EDITABLE_NOTICE}
              </div>
            )}

            <Field label="Full name">
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text"
              />
            </Field>

            {isPending ? (
              <>
                <Field label="Email">
                  <input
                    type="email"
                    value={email}
                    onChange={(e) => setEmail(e.target.value)}
                    className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text"
                  />
                  <p className="text-[10px] text-text-muted mt-0.5">
                    The invitation is sent again to the new address.
                  </p>
                </Field>

                <Field label="Mobile">
                  <input
                    type="tel"
                    value={phone}
                    onChange={(e) => setPhone(e.target.value)}
                    placeholder="+966555555555"
                    className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text"
                  />
                  <p className="text-[10px] text-text-muted mt-0.5">
                    Leave empty to remove the user's phone. International format (+country code).
                  </p>
                </Field>
              </>
            ) : (
              <>
                <Field label="Email">
                  <p className="text-sm text-text-muted px-2 py-1.5 bg-surface-2/60 border border-border rounded">
                    {member.user.email}
                  </p>
                </Field>
                {member.user.phone ? (
                  <Field label="Mobile">
                    <p className="text-sm text-text-muted px-2 py-1.5 bg-surface-2/60 border border-border rounded">
                      {member.user.phone}
                    </p>
                  </Field>
                ) : null}
              </>
            )}
          </div>
          <div className="px-4 py-3 border-t border-border flex justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="px-3 py-1.5 text-xs rounded text-text-muted hover:text-text hover:bg-surface-2 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => void submit()}
              disabled={submitting}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded bg-accent text-white hover:bg-accent-hover disabled:opacity-50"
            >
              {submitting && <Loader2 size={12} className="animate-spin" />}
              Save changes
            </button>
          </div>
        </DialogContent>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="block text-[10px] uppercase tracking-wide text-text-muted mb-1 font-medium">
        {label}
      </label>
      {children}
    </div>
  );
}
