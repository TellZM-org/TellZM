"use client";

import { useState } from "react";
import { useParams } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { Loader2, Lock, Mail, Trash2, UserPlus } from "lucide-react";
import type { CompanyMemberDTO, CompanyMemberRole } from "@axon/shared-types";
import { personName } from "../../../../../../src/lib/person-name";
import { useCompanyBySlug } from "../../../../../../src/hooks/useCompanyBySlug";
import {
  memberKeys,
  useCompanyMembers,
  useRemoveCompanyMember,
  useResendCompanyInvite,
  useUpdateCompanyMember,
} from "../../../../../../src/hooks/useCompanyMembers";
import { api, ApiError } from "../../../../../../src/lib/api-client";
import { useToast } from "../../../../../../src/components/ui/Toast";
import {
  SeatNotice,
  SeatConfirm,
  parseSeatChargeDetails,
  seatLimitInviteTitle,
} from "@edition/shell";
import type { SeatChargeDetails } from "../../../../../../src/edition-types/shell";
import { SEAT_CHARGE_CONFIRMATION_REQUIRED } from "@axon/shared-types";
import {
  CompanyMemberSignInActions,
  InviteLinkShownOnce,
} from "@edition/company-auth";
import { useLeavingCompany } from "../../../../../../src/components/access/useLeavingCompany";
import { changeErrorText } from "../../../../../../src/lib/access-loss";
import { ServiceMissing } from "../../../../../../src/components/optional-services/ServiceMissing";
import { useOptionalServices } from "../../../../../../src/hooks/useOptionalServices";
import { noEmailMessage, type InviteDelivery } from "../../../../../../src/lib/invite-delivery-message";
import { companyMemberRemoveConfirmMessage } from "../../../../../../src/lib/company-member-remove-confirm";
import { product } from "@edition/product";

// Spec 078 T145: a pending row whose inviteExpiresAt has passed reads as
// "Expired" — the server leaves the row in place until the daily sweep.
function companyInviteExpired(m: CompanyMemberDTO): boolean {
  if (!m.pending || !m.inviteExpiresAt) return false;
  const t = new Date(m.inviteExpiresAt).getTime();
  return !Number.isNaN(t) && t < Date.now();
}

function formatInviteExpiry(iso: string | null): string | null {
  if (!iso) return null;
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  try {
    return format(date, "d MMM yyyy");
  } catch {
    return null;
  }
}

function resendErrorText(err: unknown): string {
  if (err instanceof ApiError && err.code === "RATE_LIMIT_EXCEEDED") {
    return "This invite has been resent three times today. Try again tomorrow.";
  }
  return err instanceof ApiError ? err.message : "Failed to resend the invite.";
}

export default function CompanyMembersPage() {
  const params = useParams<{ companySlug: string }>();
  const { toast } = useToast();
  const { data: company } = useCompanyBySlug(params?.companySlug);
  const { data: members, isLoading } = useCompanyMembers(company?.id);
  const remove = useRemoveCompanyMember(company?.id ?? "");
  const { leave, dialog } = useLeavingCompany({
    title: "They lose these workspaces too",
    // Where the company is the whole installation, the person is archived, and restoring them brings everything back.
    note: product.severalCompanies
      ? "If they come back to the company, an administrator of each workspace has to let them in again."
      : "An administrator can restore them later, with these workspaces.",
    confirm: "Remove",
  });
  const removeMember = async (m: CompanyMemberDTO) => {
    if (!window.confirm(companyMemberRemoveConfirmMessage(personName(m.user), product))) return;
    try {
      await leave((confirmation) => remove.mutateAsync({ userId: m.userId, ...confirmation }));
    } catch (err) {
      const text = changeErrorText(err, "Failed to remove member.");
      if (text !== null) toast("error", text);
    }
  };

  if (isLoading || !company) {
    return (
      <div className="flex items-center justify-center p-12">
        <Loader2 size={20} className="animate-spin text-text-muted" />
      </div>
    );
  }
  if (!members) {
    return (
      <div className="max-w-3xl mx-auto p-6">
        <div className="border border-danger/40 bg-danger/10 rounded-xl p-4 text-sm text-danger flex items-start gap-3">
          <Lock size={16} className="mt-0.5 shrink-0" />
          <div>
            <div className="font-medium">You don't have access to this Company's members.</div>
          </div>
        </div>
      </div>
    );
  }

  const canManage = company.callerRole === "OWNER" || company.callerRole === "ADMIN";
  // The page knows the caller's exact role (not a guess), so the OWNER option
  // is offered only to owners — the API refuses an ADMIN's owner grant with
  // 403 (spec 078 phase 8, R35).
  const canGrantOwner = company.callerRole === "OWNER";

  return (
    <div className="max-w-3xl mx-auto p-6 space-y-4">
      <header>
        <h1 className="text-xl font-semibold text-text">Members</h1>
        <p className="mt-1 text-sm text-text-muted">
          Users belonging to the <strong className="text-text">{company.name}</strong> company.
        </p>
      </header>

      {canManage && <InviteByEmail companyId={company.id} canGrantOwner={canGrantOwner} />}

      <div className="border border-border rounded-xl overflow-hidden bg-surface">
        <table className="w-full text-sm">
          <thead className="text-left text-text-muted bg-surface-2/50">
            <tr>
              <th className="px-4 py-2">Name</th>
              <th className="px-4 py-2">Email</th>
              <th className="px-4 py-2">Status</th>
              <th className="px-4 py-2">Role</th>
              <th className="px-4 py-2 text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {members.map((m) => (
              <MemberRow
                key={m.id}
                companyId={company.id}
                m={m}
                canManage={canManage}
                canGrantOwner={canGrantOwner}
                actorRole={company.callerRole ?? "GUEST"}
                onRemove={() => void removeMember(m)}
              />
            ))}
          </tbody>
        </table>
      </div>
      {dialog}
      {!canManage && (
        <p className="text-xs text-text-muted">Only Company OWNER or ADMIN can change roles or remove members.</p>
      )}
    </div>
  );
}

/**
 * Invite by email address.
 *
 * The existing add-member path takes a userId, so it can only reach people who
 * already have an account and only if you know their internal id. This reaches
 * anyone with an email, matching how workspace invites already work.
 */
function InviteByEmail({
  companyId,
  canGrantOwner,
}: {
  companyId: string;
  canGrantOwner: boolean;
}) {
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<CompanyMemberRole>("MEMBER");
  const [pending, setPending] = useState(false);
  const [inviteOverCap, setInviteOverCap] = useState(false);
  const [chargeConfirm, setChargeConfirm] = useState<SeatChargeDetails | null>(null);
  const [chargePending, setChargePending] = useState(false);
  const [chargeError, setChargeError] = useState<string | null>(null);
  const [inviteUrlOnce, setInviteUrlOnce] = useState<string | null>(null);
  const { toast } = useToast();
  const qc = useQueryClient();

  const mailMissing = Boolean(useOptionalServices().data?.mail);

  const sendInvite = async (confirmSeatCharge?: boolean) => {
    const r = await api.post<{ pending: boolean } & InviteDelivery>(`/companies/${companyId}/invite`, {
      email: email.trim(),
      role,
      ...(confirmSeatCharge ? { confirmSeatCharge: true } : {}),
    });
    return r;
  };

  const afterInviteSent = async (value: string, response: InviteDelivery) => {
    // Use the exported key helper rather than a literal, so this cannot drift
    // out of sync with the query if that key shape ever changes.
    await qc.invalidateQueries({ queryKey: memberKeys.list(companyId) });
    // Every company email invite issues an invitation token (for both new and
    // existing accounts) and activates membership once the invitee accepts.
    toast("success", noEmailMessage(response) ?? `Invitation sent to ${value}`);
    if (response.inviteUrl) setInviteUrlOnce(response.inviteUrl);
    setEmail("");
  };

  const submit = async () => {
    const value = email.trim();
    if (!value.includes("@")) {
      toast("error", "Enter a valid email address");
      return;
    }
    setPending(true);
    try {
      const r = await sendInvite();
      await afterInviteSent(value, r);
    } catch (err) {
      // Seat charge confirmation (feature 078): a subscriber company gets a
      // 409 carrying the added cost; show it and resend on confirm.
      if (
        err instanceof ApiError &&
        err.status === 409 &&
        err.code === SEAT_CHARGE_CONFIRMATION_REQUIRED
      ) {
        const charge = parseSeatChargeDetails(err.details);
        if (charge) {
          setChargeConfirm(charge);
          return;
        }
        toast("error", err.message);
        return;
      }
      toast("error", err instanceof ApiError ? err.message : "Failed to invite");
    } finally {
      setPending(false);
    }
  };

  const confirmSeatCharge = async () => {
    const value = email.trim();
    if (!chargeConfirm) return;
    setChargePending(true);
    setChargeError(null);
    try {
      const r = await sendInvite(true);
      setChargeConfirm(null);
      await afterInviteSent(value, r);
    } catch (err) {
      setChargeError(err instanceof ApiError ? err.message : "Failed to invite");
    } finally {
      setChargePending(false);
    }
  };

  return (
    <div className="border border-border rounded-xl bg-surface p-4 space-y-2">
      <h2 className="text-sm font-medium text-text flex items-center gap-2">
        <UserPlus size={16} /> Invite by email
      </h2>
      <ServiceMissing service="mail">
        They will not receive an invitation email.
      </ServiceMissing>
      {inviteUrlOnce ? (
        <InviteLinkShownOnce inviteUrl={inviteUrlOnce} onDismiss={() => setInviteUrlOnce(null)} />
      ) : null}
      <div className="flex flex-wrap gap-2">
        <input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") void submit(); }}
          placeholder="name@company.com"
          aria-label="E-mail address"
          className="flex-1 min-w-[220px] px-3 py-1.5 text-sm bg-surface-2 border border-border rounded text-text placeholder:text-text-muted outline-none focus:border-accent/50"
        />
        <select
          value={role}
          onChange={(e) => setRole(e.target.value as CompanyMemberRole)}
          aria-label="Role"
          className="px-2 py-1.5 text-sm bg-surface-2 border border-border rounded text-text"
        >
          <option value="MEMBER">Member</option>
          <option value="ADMIN">Admin</option>
          {canGrantOwner && <option value="OWNER">Owner</option>}
        </select>
        <button
          type="button"
          onClick={() => void submit()}
          disabled={pending || !email.trim() || inviteOverCap}
          title={inviteOverCap ? seatLimitInviteTitle : undefined}
          className="inline-flex items-center gap-2 px-3 py-1.5 bg-accent text-white rounded text-sm hover:bg-accent-hover disabled:opacity-50"
        >
          {pending && <Loader2 size={14} className="animate-spin" />}
          Invite
        </button>
        {email.trim().includes("@") && (
          <SeatNotice
            companyId={companyId}
            addEmails={[email.trim()]}
            onOverCapChange={setInviteOverCap}
          />
        )}
      </div>
      <p className="text-xs text-text-muted">
        {mailMissing
          ? "They join the company once they open the invitation link and accept."
          : "They\u2019ll receive an email invitation and join the company once they accept it."}
      </p>
      <SeatConfirm
        details={chargeConfirm}
        pending={chargePending}
        error={chargeError}
        onConfirm={() => void confirmSeatCharge()}
        onCancel={() => {
          setChargeConfirm(null);
          setChargeError(null);
        }}
      />
    </div>
  );
}

function MemberRow({
  companyId,
  m,
  canManage,
  canGrantOwner,
  actorRole,
  onRemove,
}: {
  companyId: string;
  m: CompanyMemberDTO;
  canManage: boolean;
  canGrantOwner: boolean;
  actorRole: "OWNER" | "ADMIN" | "MEMBER" | "GUEST";
  onRemove: () => void;
}) {
  const { toast } = useToast();
  const [resendInviteUrl, setResendInviteUrl] = useState<string | null>(null);
  const update = useUpdateCompanyMember(companyId, m.userId);
  const resend = useResendCompanyInvite(companyId);
  const expired = companyInviteExpired(m);
  // A pending row (placeholder or not-yet-accepted) is an open invite: the
  // only actions that make sense are Resend and Withdraw — the API refuses
  // the rest. Remove (withdraw) stays the existing action.
  const isInvite = m.pending || expired;
  const expiry = formatInviteExpiry(m.inviteExpiresAt);
  const resending = resend.isPending && resend.variables === m.userId;

  const handleResend = () => {
    resend.mutate(m.userId, {
      onSuccess: (result) => {
        toast("success", noEmailMessage(result) ?? `Invitation sent to ${result.email}.`);
        if (result.inviteUrl) setResendInviteUrl(result.inviteUrl);
      },
      onError: (err) => toast("error", resendErrorText(err)),
    });
  };

  return (
    <tr className="border-t border-border">
      <td className="px-4 py-2 font-medium">{m.user.name ?? "—"}</td>
      <td className="px-4 py-2 text-text-muted">{m.user.email}</td>
      <td className="px-4 py-2">
        <span className="inline-flex items-center gap-1.5">
          {expired ? (
            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium bg-danger/10 text-danger border border-danger/30">
              Expired
            </span>
          ) : m.pending ? (
            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium bg-warning/10 text-warning border border-warning/30">
              Pending
            </span>
          ) : m.isActive ? (
            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium bg-success/10 text-success border border-success/30">
              Active
            </span>
          ) : (
            <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium bg-text-muted/10 text-text-muted border border-border">
              Deactivated
            </span>
          )}
          {isInvite && expiry && (
            <span className="text-[10px] text-text-muted whitespace-nowrap">
              {expired ? "expired" : "expires"} {expiry}
            </span>
          )}
        </span>
      </td>
      <td className="px-4 py-2">
        <select
          value={m.role}
          disabled={!canManage || update.isPending}
          aria-label={`Role of ${personName(m.user)}`}
          onChange={(e) =>
            update.mutate(
              { role: e.target.value as CompanyMemberRole },
              {
                onError: (err) =>
                  toast(
                    "error",
                    err instanceof ApiError ? err.message : "Failed to update role.",
                  ),
              },
            )
          }
          className="bg-surface-2 border border-border rounded px-2 py-1 disabled:opacity-50"
        >
          {/* A non-owner admin cannot grant OWNER (403), but an OWNER row must
              still show its current value; the toast surfaces any refusal. */}
          {(canGrantOwner || m.role === "OWNER") && <option value="OWNER">OWNER</option>}
          <option value="ADMIN">ADMIN</option>
          <option value="MEMBER">MEMBER</option>
        </select>
      </td>
      <td className="px-4 py-2 text-right">
        {resendInviteUrl ? (
          <div className="mb-2">
            <InviteLinkShownOnce inviteUrl={resendInviteUrl} onDismiss={() => setResendInviteUrl(null)} />
          </div>
        ) : null}
        <span className="inline-flex items-center gap-2 justify-end">
          <CompanyMemberSignInActions companyId={companyId} member={m} actorRole={actorRole} />
          {canManage && isInvite && (
            <button
              type="button"
              onClick={handleResend}
              disabled={resending}
              className="inline-flex items-center gap-1 text-text-muted hover:text-text disabled:opacity-50 disabled:cursor-not-allowed"
              aria-label={`Resend invite to ${m.user.email}`}
            >
              {resending ? (
                <Loader2 size={14} className="animate-spin" />
              ) : (
                <Mail size={14} />
              )}
              Resend
            </button>
          )}
          {canManage && (
            <button
              type="button"
              onClick={onRemove}
              className="text-danger hover:text-danger-hover"
              aria-label={isInvite ? `Withdraw invite for ${m.user.email}` : `Remove ${m.user.email}`}
            >
              <Trash2 size={14} />
            </button>
          )}
        </span>
      </td>
    </tr>
  );
}
