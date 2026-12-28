"use client";

import { Loader2 } from "lucide-react";
import { useRoles } from "../../hooks/useRoles";

type RoleAssignerProps = {
  workspaceId: string;
  currentRoleId: string | null;
  onAssign: (roleId: string | null) => void;
  allowNull?: boolean;
  /** Accessible name for the role picker, e.g. "Role of Jordan Lee". */
  ariaLabel?: string;
  /** Another change is being saved, and its question or error must not be lost. */
  disabled?: boolean;
};

export default function RoleAssigner({
  workspaceId,
  currentRoleId,
  onAssign,
  allowNull = false,
  ariaLabel,
  disabled = false,
}: RoleAssignerProps) {
  const { data: roles, isLoading } = useRoles(workspaceId);

  if (isLoading) {
    return (
      <Loader2
        size={14}
        className="animate-spin text-text-muted flex-shrink-0"
      />
    );
  }

  const roleList = roles ?? [];
  // The server refuses to give a role with more rights than one's own, and to take one away (spec 088).
  const outOfReach = roleList.some((role) => role.id === currentRoleId && role.mayTake === false);

  return (
    <select
      aria-label={ariaLabel}
      disabled={disabled || outOfReach}
      title={outOfReach ? "You cannot change this role: it has rights that you do not have yourself." : undefined}
      value={currentRoleId ?? ""}
      onChange={(e) => {
        const value = e.target.value;
        onAssign(value === "" ? null : value);
      }}
      className="px-2 py-1 rounded-md border border-border bg-surface-2 text-text text-xs focus:outline-none focus:border-accent transition-colors cursor-pointer disabled:cursor-not-allowed disabled:opacity-50"
    >
      {allowNull && (
        <option value="">No team role</option>
      )}
      {roleList.map((role) => (
        <option key={role.id} value={role.id} disabled={role.mayGive === false}>
          {role.name}
          {role.isBuiltIn ? " (Built-in)" : ""}
          {role.mayGive === false && role.id !== currentRoleId ? ", not yours to give" : ""}
        </option>
      ))}
    </select>
  );
}
