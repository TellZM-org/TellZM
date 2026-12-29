"use client";

import { useState, useRef, useEffect, use } from "react";
import { format } from "date-fns";
import {
  Users,
  UserPlus,
  Loader2,
  MoreHorizontal,
  Mail as MailIcon,
  XCircle,
  PauseCircle,
  PlayCircle,
  Trash2,
  UserCog,
  Crown,
} from "lucide-react";
import { personName } from "../../../../../src/lib/person-name";
import { GuestProjectPicker, invitedProjectsText } from "../../../../../src/components/members/GuestProjects";
import { EditMemberProfileDialog } from "../../../../../src/components/members/EditMemberProfileDialog";
import { TransferOwnershipConfirmDialog } from "../../../../../src/components/members/TransferOwnershipConfirmDialog";
import {
  useWorkspaces,
  useWorkspaceMembers,
  useMe,
  useTransferWorkspaceOwnership,
} from "../../../../../src/hooks/useWorkspace";
import { api, ApiError } from "../../../../../src/lib/api-client";
import { useQueryClient } from "@tanstack/react-query";
import RoleAssigner from "../../../../../src/components/roles/RoleAssigner";
import { useMyCapabilities } from "../../../../../src/hooks/useCapabilities";
import { useAssignMemberRole, useRoles } from "../../../../../src/hooks/useRoles";
import { AccessLossCancelled, changeErrorText, confirmAccessLoss, withConfirmation } from "../../../../../src/lib/access-loss";
import { useCompany } from "../../../../../src/hooks/useCompanies";
import {
  SeatNotice,
  SeatConfirm,
  parseSeatChargeDetails,
  seatLimitInviteTitle,
} from "@edition/shell";
import type { SeatChargeDetails } from "../../../../../src/edition-types/shell";
import { SEAT_CHARGE_CONFIRMATION_REQUIRED } from "@axon/shared-types";
import { InviteLinkShownOnce } from "@edition/company-auth";
import { ServiceMissing } from "../../../../../src/components/optional-services/ServiceMissing";
import { noEmailMessage, type InviteDelivery } from "../../../../../src/lib/invite-delivery-message";

type MemberStatus = "pending" | "expired" | "active" | "deactivated";

type Member = {
  id: string;
  userId: string;
  role: string;
  roleId: string | null;
  status: MemberStatus;
  isActive: boolean;
  invitedAt: string | null;
  inviteExpiresAt: string | null;
  deactivatedAt: string | null;
  joinedAt: string;
  /** Of an open invitation of a guest: the chosen projects the person can open, and the number of the others. */
  inviteProjects?: { id: string; name: string }[];
  inviteProjectsClosed?: number;
  user: {
    id: string;
    name: string | null;
    email: string;
    phone?: string | null;
    avatarUrl: string | null;
  };
};

const STATUS_STYLES: Record<MemberStatus, string> = {
  pending: "bg-warning/10 text-warning border border-warning/30",
  expired: "bg-danger/10 text-danger border border-danger/30",
  active: "bg-success/10 text-success border border-success/30",
  deactivated:
    "bg-[var(--color-text-muted)]/10 text-[var(--color-text-muted)] border border-[var(--color-border)]",
};

const STATUS_LABEL: Record<MemberStatus, string> = {
  pending: "Pending",
  expired: "Expired",
  active: "Active",
  deactivated: "Deactivated",
};

const TYPE_NAME: Record<string, string> = { ADMIN: "Admin", MEMBER: "Member", GUEST: "Guest" };

// Spec 078 T145: pending rows show when their invite stops working; expired
// rows show when it stopped.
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

function removeQuestion(person: string, workspaceName: string): string {
  return (
    `Permanently remove ${person} from ${workspaceName}? This also takes them out of all its projects and teams and deletes ` +
    "their permissions. If you invite them again, they do not get these back. This cannot be undone."
  );
}

export default function MembersPage(props: { params: Promise<{ workspaceSlug: string }> }) {
  const params = use(props.params);
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<"MEMBER" | "ADMIN" | "GUEST">("MEMBER");
  const [guestProjectIds, setGuestProjectIds] = useState<string[]>([]);
  const [inviting, setInviting] = useState(false);
  const [inviteOverCap, setInviteOverCap] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [inviteSuccessMessage, setInviteSuccessMessage] = useState<string | null>(null);
  const [chargeConfirm, setChargeConfirm] = useState<SeatChargeDetails | null>(null);
  const [inviteUrlOnce, setInviteUrlOnce] = useState<string | null>(null);
  const [chargePending, setChargePending] = useState(false);
  const [chargeError, setChargeError] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  // T229: reactivating a member adds a billable seat; the API answers
  // SEAT_CHARGE_CONFIRMATION_REQUIRED and this dialog confirms the cost.
  const [reactivateCharge, setReactivateCharge] = useState<SeatChargeDetails | null>(null);
  const [reactivateChargeMemberId, setReactivateChargeMemberId] = useState<string | null>(null);
  const [reactivateChargePending, setReactivateChargePending] = useState(false);
  const [reactivateChargeError, setReactivateChargeError] = useState<string | null>(null);
  // A guest who becomes a member adds a billable seat, too.
  const [roleCharge, setRoleCharge] = useState<{ memberId: string; roleId: string | null; details: SeatChargeDetails } | null>(null);
  const [roleChargeError, setRoleChargeError] = useState<string | null>(null);
  const [roleNotice, setRoleNotice] = useState<string | null>(null);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [editingMember, setEditingMember] = useState<Member | null>(null);
  const [transferTarget, setTransferTarget] = useState<Member | null>(null);
  const [transferError, setTransferError] = useState<string | null>(null);
  const queryClient = useQueryClient();

  const { data: workspaces, isLoading: wsLoading } = useWorkspaces();
  const workspace = workspaces?.find((w) => w.slug === params.workspaceSlug);
  const workspaceId = workspace?.id;
  const { data: company } = useCompany(workspace?.companyId);
  const { data: me } = useMe();

  const { data: members, isLoading: membersLoading } =
    useWorkspaceMembers(workspaceId);
  const transferOwnership = useTransferWorkspaceOwnership(workspaceId);
  const { hasCapability, isSuccess: isRightsKnown } = useMyCapabilities(workspaceId);
  const mayManageMembers = hasCapability("manage_members");
  const mayInviteMembers = hasCapability("invite_members");

  const isLoading = wsLoading || membersLoading;

  const refetch = () =>
    queryClient.invalidateQueries({ queryKey: ["members", workspaceId] });

  const assignRole = useAssignMemberRole(workspaceId ?? "");
  const { data: roles } = useRoles(workspaceId ?? undefined);
  // The server refuses an invitation with more rights than one's own (spec 088).
  const inviteOptions = ([["MEMBER", "Member"], ["ADMIN", "Admin"], ["GUEST", "Guest"]] as const).map(([value, name]) => ({
    value,
    name,
    allowed: roles?.find((role) => role.isBuiltIn && role.name === name)?.mayGive !== false,
  }));
  const mayInvite = inviteOptions.some(({ value, allowed }) => value === inviteRole && allowed);
  /** The type of a membership follows its role (spec 088), so the role is what is shown. */
  const roleName = (m: Member) => (m.role === "OWNER" ? "Owner" : (roles?.find((role) => role.id === m.roleId)?.name ?? TYPE_NAME[m.role] ?? m.role));
  const handleAssignRole = (memberId: string, roleId: string | null) => {
    if (!workspaceId) return;
    setActionError(null);
    setRoleNotice(null);
    const before = (members as Member[] | undefined)?.find((m) => m.id === memberId);
    assignRole.mutate(
      { memberId, roleId },
      {
        onSuccess: () => {
          if (before?.role === "ADMIN" && roleId !== before.roleId) setRoleNotice(`${personName(before.user)} is no longer an admin.`);
        },
        onError: (err) => {
          const details =
            err instanceof ApiError && err.code === SEAT_CHARGE_CONFIRMATION_REQUIRED ? parseSeatChargeDetails(err.details) : null;
          if (details) setRoleCharge({ memberId, roleId, details });
          else setActionError(changeErrorText(err, "Failed to assign role."));
        },
      },
    );
  };
  const closeRoleCharge = () => {
    setRoleCharge(null);
    setRoleChargeError(null);
  };
  const confirmRoleCharge = () => {
    if (!roleCharge) return;
    const { memberId, roleId } = roleCharge;
    setRoleChargeError(null);
    assignRole.mutate(
      { memberId, roleId, confirmSeatCharge: true },
      {
        onSuccess: closeRoleCharge,
        onError: (err) => {
          const text = changeErrorText(err, "Failed to assign role.");
          // No text: the person said no to the projects that would close, so the whole change is off.
          if (text === null) closeRoleCharge();
          else setRoleChargeError(text);
        },
      },
    );
  };

  // Click-outside handler for the action menu
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!openMenuId) return;
    const handler = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setOpenMenuId(null);
      }
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [openMenuId]);

  const sendInvite = async (confirmSeatCharge?: boolean) => {
    return api.post<InviteDelivery>(`/workspaces/${workspaceId}/invite`, {
      email: inviteEmail.trim(),
      role: inviteRole,
      ...(inviteRole === "GUEST" ? { projectIds: guestProjectIds } : {}),
      ...(confirmSeatCharge ? { confirmSeatCharge: true } : {}),
    });
  };

  const handleInvite = async () => {
    if (!workspaceId || !inviteEmail.trim()) return;
    setInviting(true);
    setInviteError(null);
    setInviteSuccessMessage(null);
    try {
      const r = await sendInvite();
      if (r.inviteUrl) setInviteUrlOnce(r.inviteUrl);
      setInviteEmail("");
      setInviteRole("MEMBER");
      setGuestProjectIds([]);
      setInviteSuccessMessage(noEmailMessage(r) ?? "Member invited successfully.");
      void refetch();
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
        setInviteError(err.message);
        return;
      }
      if (err instanceof ApiError && err.status === 409) {
        setInviteError("This user is already a member of the workspace.");
      } else if (err instanceof ApiError) {
        setInviteError(err.message);
      } else {
        setInviteError("Failed to invite member.");
      }
    } finally {
      setInviting(false);
    }
  };

  const confirmSeatCharge = async () => {
    if (!workspaceId || !chargeConfirm) return;
    setChargePending(true);
    setChargeError(null);
    try {
      const r = await sendInvite(true);
      setChargeConfirm(null);
      if (r.inviteUrl) setInviteUrlOnce(r.inviteUrl);
      setInviteEmail("");
      setInviteRole("MEMBER");
      setGuestProjectIds([]);
      setInviteSuccessMessage(noEmailMessage(r) ?? "Member invited successfully.");
      void refetch();
    } catch (err) {
      setChargeError(
        err instanceof ApiError ? err.message : "Failed to invite member.",
      );
    } finally {
      setChargePending(false);
    }
  };

  const runAction = async (
    memberId: string,
    action: "resend" | "withdraw" | "deactivate" | "reactivate" | "delete",
    confirmMessage?: string,
  ) => {
    if (!workspaceId) return;
    if (confirmMessage && !confirm(confirmMessage)) {
      setOpenMenuId(null);
      return;
    }
    setPendingAction(`${memberId}:${action}`);
    setActionError(null);
    setOpenMenuId(null);
    try {
      const base = `/workspaces/${workspaceId}/members/${memberId}`;
      switch (action) {
        case "resend": {
          const resent = await api.post<{ inviteUrl?: string }>(`${base}/resend-invite`);
          if (resent.inviteUrl) setInviteUrlOnce(resent.inviteUrl);
          break;
        }
        case "withdraw":
          await api.delete(`${base}/invite`);
          break;
        case "deactivate":
          await confirmAccessLoss((confirmation) => api.post(`${base}/deactivate`, confirmation));
          break;
        case "reactivate":
          await api.post(`${base}/reactivate`);
          break;
        case "delete":
          await confirmAccessLoss((confirmation) => api.delete(withConfirmation(base, confirmation)));
          break;
      }
      void refetch();
    } catch (err) {
      // Seat charge confirmation (T229): reactivating into a subscribed
      // company gets a 409 carrying the added cost; show it and re-send the
      // reactivation with confirmSeatCharge on confirm.
      if (
        action === "reactivate" &&
        err instanceof ApiError &&
        err.status === 409 &&
        err.code === SEAT_CHARGE_CONFIRMATION_REQUIRED
      ) {
        const charge = parseSeatChargeDetails(err.details);
        if (charge) {
          setReactivateCharge(charge);
          setReactivateChargeMemberId(memberId);
          setOpenMenuId(null);
          return;
        }
      }
      if (err instanceof AccessLossCancelled) return;
      if (err instanceof ApiError) {
        setActionError(
          action === "resend" && err.code === "RATE_LIMIT_EXCEEDED"
            ? "This invite has been resent three times today. Try again tomorrow."
            : err.message,
        );
      } else {
        setActionError("Something went wrong.");
      }
    } finally {
      setPendingAction(null);
    }
  };

  const confirmReactivate = async () => {
    if (!workspaceId || !reactivateChargeMemberId) return;
    setReactivateChargePending(true);
    setReactivateChargeError(null);
    try {
      await api.post(`/workspaces/${workspaceId}/members/${reactivateChargeMemberId}/reactivate`, {
        confirmSeatCharge: true,
      });
      setReactivateCharge(null);
      setReactivateChargeMemberId(null);
      void refetch();
    } catch (err) {
      setReactivateChargeError(
        err instanceof ApiError ? err.message : "Failed to reactivate the member.",
      );
    } finally {
      setReactivateChargePending(false);
    }
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="h-6 w-6 animate-spin text-[var(--color-text-muted)]" />
      </div>
    );
  }

  if (!workspace) {
    return (
      <div className="max-w-2xl mx-auto py-8 px-4 text-center text-sm text-[var(--color-text-muted)]">
        Workspace not found.
      </div>
    );
  }

  const memberList = (members ?? []) as Member[];
  // The notice counts members. Guests are free up to the plan's allowance; the server says when one more is not.
  const isOverCap = inviteOverCap && inviteRole !== "GUEST";

  // The signed-in user's own active OWNER row is what makes the
  // "Transfer ownership" action visible (spec 078 phase 8, R35) — the server
  // refuses anyone else anyway.
  const isCurrentUserOwner =
    me !== undefined &&
    memberList.some(
      (m) => m.user.id === me.id && m.status === "active" && m.role === "OWNER",
    );

  const confirmTransfer = async () => {
    if (!transferTarget) return;
    setTransferError(null);
    try {
      await transferOwnership.mutateAsync(transferTarget.userId);
      setTransferTarget(null);
    } catch (err) {
      const text = changeErrorText(err, "Failed to transfer ownership.");
      // No text: the person said no to the projects that would close, so nothing is transferred.
      if (text === null) setTransferTarget(null);
      else setTransferError(text);
    }
  };

  return (
    <div className="max-w-3xl mx-auto py-8 px-4">
      <h1 className="text-xl font-semibold text-[var(--color-text)] mb-6 flex items-center gap-2">
        <Users size={20} /> Members
      </h1>

      {mayInviteMembers && <div data-guide="invite" className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)] p-6 mb-6">
        <h2 className="text-sm font-medium text-[var(--color-text)] mb-3">
          Invite a member
        </h2>
        <div className="mb-3">
          <ServiceMissing service="mail">
            They will not receive an invitation email.
          </ServiceMissing>
        </div>
        {inviteUrlOnce ? (
          <div className="mb-3">
            <InviteLinkShownOnce inviteUrl={inviteUrlOnce} onDismiss={() => setInviteUrlOnce(null)} />
          </div>
        ) : null}
        <div className="flex flex-wrap gap-2 items-center">
          <input
            type="email"
            value={inviteEmail}
            onChange={(e) => {
              setInviteEmail(e.target.value);
              setInviteError(null);
              setInviteSuccessMessage(null);
            }}
            placeholder="email@example.com"
            aria-label="E-mail address to invite"
            className="flex-1 min-w-[200px] px-3 py-2 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-2)] text-[var(--color-text)] text-sm focus:outline-none focus:border-[var(--color-accent)]"
          />
          <select
            value={inviteRole}
            onChange={(e) =>
              setInviteRole(e.target.value as "MEMBER" | "ADMIN" | "GUEST")
            }
            aria-label="Role for the invitation"
            className="px-2 py-2 rounded-md border border-[var(--color-border)] bg-[var(--color-surface-2)] text-[var(--color-text)] text-sm focus:outline-none focus:border-[var(--color-accent)]"
          >
            {inviteOptions.map(({ value, name, allowed }) => (
              <option key={value} value={value} disabled={!allowed}>
                {name}
                {allowed ? "" : ", not yours to give"}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={inviting || !inviteEmail.trim() || isOverCap || !mayInvite}
            title={
              isOverCap
                ? seatLimitInviteTitle
                : mayInvite
                  ? undefined
                  : "This role has rights that you do not have yourself. Choose another one."
            }
            onClick={() => void handleInvite()}
            className="flex items-center gap-1 px-4 py-2 rounded-md bg-[var(--color-accent)] text-white text-sm hover:bg-[var(--color-accent-hover)] transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
          >
            <UserPlus size={14} /> {inviting ? "Inviting..." : "Invite"}
          </button>
          {inviteRole !== "GUEST" && inviteEmail.trim().includes("@") && (
            <SeatNotice
              companyId={company?.id}
              addEmails={[inviteEmail.trim()]}
              workspaceId={workspaceId}
              onOverCapChange={setInviteOverCap}
            />
          )}
        </div>
        {inviteRole === "GUEST" && workspaceId && (
          <GuestProjectPicker workspaceId={workspaceId} chosen={guestProjectIds} onChange={setGuestProjectIds} />
        )}
        {inviteError && (
          <p className="mt-2 text-xs text-[var(--color-danger)]">
            {inviteError}
          </p>
        )}
        {inviteSuccessMessage && (
          <p className="mt-2 text-xs text-[var(--color-success)]">
            {inviteSuccessMessage}
          </p>
        )}
      </div>}

      {actionError && (
        <div className="mb-4 px-3 py-2 rounded-md border border-[var(--color-danger)]/50 bg-[var(--color-danger)]/10 text-xs text-[var(--color-danger)]">
          {actionError}
        </div>
      )}
      {roleNotice && (
        <p role="status" className="mb-4 text-xs text-[var(--color-text-muted)]">
          {roleNotice}
        </p>
      )}

      <div className="rounded-lg border border-[var(--color-border)] bg-[var(--color-surface)]">
        <div className="px-4 py-3 border-b border-[var(--color-border)] flex items-center justify-between">
          <p className="text-sm font-medium text-[var(--color-text)]">
            {memberList.length}{" "}
            {memberList.length === 1 ? "member" : "members"}
          </p>
          {isRightsKnown && !hasCapability("view_members") && (
            <p role="note" className="text-xs text-[var(--color-text-muted)]">You can see names only. Your role does not include &quot;View Members&quot;.</p>
          )}
        </div>

        {memberList.length === 0 ? (
          <div className="px-4 py-8 text-center text-sm text-[var(--color-text-muted)]">
            No members yet
          </div>
        ) : (
          memberList.map((m) => {
            const isBusy = pendingAction?.startsWith(m.id) ?? false;
            const menuOpen = openMenuId === m.id;
            const isInvitation = m.status === "pending" || m.status === "expired";
            const mayTransfer = isCurrentUserOwner && me !== undefined && m.userId !== me.id && m.status === "active";
            const hasMenu = mayManageMembers || mayTransfer || (mayInviteMembers && isInvitation);
            return (
              <div
                key={m.id}
                className="flex items-center justify-between px-4 py-3 border-b border-[var(--color-border)] last:border-0"
              >
                <div className="flex items-center gap-3 min-w-0">
                  {m.user.avatarUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={m.user.avatarUrl}
                      alt=""
                      className="h-8 w-8 rounded-full flex-shrink-0"
                    />
                  ) : (
                    <div className="h-8 w-8 rounded-full bg-[var(--color-surface-2)] flex items-center justify-center text-xs font-medium text-[var(--color-text-muted)] flex-shrink-0">
                      {personName(m.user).charAt(0).toUpperCase()}
                    </div>
                  )}
                  <div className="min-w-0">
                    <p className="text-sm text-[var(--color-text)] truncate">
                      {personName(m.user)}
                    </p>
                    <p className="text-xs text-[var(--color-text-muted)] truncate">
                      {m.user.email}
                    </p>
                    {m.role === "GUEST" && (m.status === "pending" || m.status === "expired") && (
                      <p className="text-xs text-[var(--color-text-muted)] break-words">
                        {invitedProjectsText(m.inviteProjects ?? [], m.inviteProjectsClosed ?? 0)}
                      </p>
                    )}
                  </div>
                </div>

                <div className="flex items-center gap-3 flex-shrink-0">
                  <span className="inline-flex items-center gap-1.5">
                    <span
                      className={`inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium ${STATUS_STYLES[m.status]}`}
                    >
                      {STATUS_LABEL[m.status]}
                    </span>
                    {/* An invite sent before invites had an expiry carries no date: show none. */}
                    {(m.status === "pending" || m.status === "expired") &&
                      formatInviteExpiry(m.inviteExpiresAt) && (
                        <span className="text-[10px] text-[var(--color-text-muted)] whitespace-nowrap">
                          {m.status === "pending" ? "expires" : "expired"}{" "}
                          {formatInviteExpiry(m.inviteExpiresAt)}
                        </span>
                      )}
                  </span>
                  <span className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-medium bg-[var(--color-surface-2)] text-[var(--color-text-muted)]">
                    {roleName(m)}
                  </span>

                  {/* An owner's role changes only with the ownership. */}
                  {workspaceId && mayManageMembers && m.role !== "OWNER" && (
                    <RoleAssigner
                      workspaceId={workspaceId}
                      currentRoleId={m.roleId}
                      ariaLabel={`Role of ${personName(m.user)}`}
                      // Only the latest change gets its answer (React Query). The select in use keeps the focus.
                      disabled={assignRole.isPending && assignRole.variables.memberId !== m.id}
                      onAssign={(roleId) =>
                        handleAssignRole(m.id, roleId)
                      }
                    />
                  )}

                  {hasMenu && <div className="relative">
                    <button
                      type="button"
                      onClick={() => setOpenMenuId(menuOpen ? null : m.id)}
                      disabled={isBusy}
                      className="p-1.5 rounded-md text-[var(--color-text-muted)] hover:text-[var(--color-text)] hover:bg-[var(--color-surface-2)] disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
                      aria-label={`Member actions for ${personName(m.user)}`}
                    >
                      {isBusy ? (
                        <Loader2 size={14} className="animate-spin" />
                      ) : (
                        <MoreHorizontal size={14} />
                      )}
                    </button>

                    {menuOpen && (
                      <div
                        ref={menuRef}
                        className="absolute right-0 top-full mt-1 z-10 w-52 rounded-md border border-[var(--color-border)] bg-[var(--color-surface)] shadow-lg py-1"
                      >
                        {isInvitation && (
                          <>
                            {m.status === "pending" && mayManageMembers && (
                              <MenuItem
                                icon={UserCog}
                                label="Edit profile"
                                onClick={() => {
                                  setEditingMember(m);
                                  setOpenMenuId(null);
                                }}
                              />
                            )}
                            <MenuItem
                              icon={MailIcon}
                              label="Resend invite"
                              onClick={() => void runAction(m.id, "resend")}
                            />
                            <MenuItem
                              icon={XCircle}
                              label="Withdraw invite"
                              variant="danger"
                              onClick={() =>
                                void runAction(
                                  m.id,
                                  "withdraw",
                                  `Withdraw the invite for ${m.user.email}?`,
                                )
                              }
                            />
                          </>
                        )}
                        {m.status === "active" && (
                          <>
                            {mayManageMembers && (
                              <MenuItem
                                icon={UserCog}
                                label="Edit profile"
                                onClick={() => {
                                  setEditingMember(m);
                                  setOpenMenuId(null);
                                }}
                              />
                            )}
                            {mayTransfer && (
                              <MenuItem
                                icon={Crown}
                                label="Transfer ownership"
                                onClick={() => {
                                  setTransferTarget(m);
                                  setOpenMenuId(null);
                                }}
                              />
                            )}
                            {mayManageMembers && <MenuItem
                              icon={PauseCircle}
                              label="Deactivate"
                              onClick={() =>
                                void runAction(
                                  m.id,
                                  "deactivate",
                                  `Deactivate ${personName(m.user)}? They will lose access to the workspace immediately. You can reactivate them later.`,
                                )
                              }
                            />}
                            {mayManageMembers && <MenuItem
                              icon={Trash2}
                              label="Remove from workspace"
                              variant="danger"
                              onClick={() =>
                                void runAction(
                                  m.id,
                                  "delete",
                                  removeQuestion(personName(m.user), workspace.name),
                                )
                              }
                            />}
                          </>
                        )}
                        {m.status === "deactivated" && mayManageMembers && (
                          <>
                            <MenuItem
                              icon={PlayCircle}
                              label="Reactivate"
                              onClick={() =>
                                void runAction(m.id, "reactivate")
                              }
                            />
                            <MenuItem
                              icon={Trash2}
                              label="Remove from workspace"
                              variant="danger"
                              onClick={() =>
                                void runAction(
                                  m.id,
                                  "delete",
                                  removeQuestion(personName(m.user), workspace.name),
                                )
                              }
                            />
                          </>
                        )}
                      </div>
                    )}
                  </div>}
                </div>
              </div>
            );
          })
        )}
      </div>

      {editingMember && workspaceId && (
        <EditMemberProfileDialog
          workspaceId={workspaceId}
          member={editingMember}
          onClose={() => setEditingMember(null)}
          onSaved={() => void refetch()}
          onInviteUrl={(url) => setInviteUrlOnce(url)}
        />
      )}

      <TransferOwnershipConfirmDialog
        targetName={
          transferTarget ? personName(transferTarget.user) : null
        }
        pending={transferOwnership.isPending}
        error={transferError}
        onConfirm={() => void confirmTransfer()}
        onCancel={() => {
          setTransferTarget(null);
          setTransferError(null);
        }}
      />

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

      <SeatConfirm
        details={reactivateCharge}
        pending={reactivateChargePending}
        error={reactivateChargeError}
        question="Reactivate the member and add the charge?"
        confirmLabel="Confirm and reactivate"
        pendingLabel="Reactivating…"
        onConfirm={() => void confirmReactivate()}
        onCancel={() => {
          setReactivateCharge(null);
          setReactivateChargeMemberId(null);
          setReactivateChargeError(null);
        }}
      />

      <SeatConfirm
        details={roleCharge?.details ?? null}
        pending={assignRole.isPending}
        error={roleChargeError}
        question="Change the role and add the charge?"
        confirmLabel="Change the role and add the charge"
        pendingLabel="Changing…"
        onConfirm={confirmRoleCharge}
        onCancel={closeRoleCharge}
      />
    </div>
  );
}

function MenuItem({
  icon: Icon,
  label,
  onClick,
  variant,
}: {
  icon: typeof MailIcon;
  label: string;
  onClick: () => void;
  variant?: "danger";
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`w-full flex items-center gap-2 px-3 py-1.5 text-left text-xs transition-colors ${
        variant === "danger"
          ? "text-[var(--color-danger)] hover:bg-[var(--color-danger)]/10"
          : "text-[var(--color-text)] hover:bg-[var(--color-surface-2)]"
      }`}
    >
      <Icon size={12} />
      {label}
    </button>
  );
}
