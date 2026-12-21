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
};

export default function RoleAssigner({
  workspaceId,
  currentRoleId,
  onAssign,
  allowNull = false,
  ariaLabel,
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

  return (
    <select
      aria-label={ariaLabel}
      value={currentRoleId ?? ""}
      onChange={(e) => {
        const value = e.target.value;
        onAssign(value === "" ? null : value);
      }}
      className="px-2 py-1 rounded-md border border-border bg-surface-2 text-text text-xs focus:outline-none focus:border-accent transition-colors cursor-pointer"
    >
      {allowNull && (
        <option value="">No team role</option>
      )}
      {roleList.map((role) => (
        <option key={role.id} value={role.id}>
          {role.name}
          {role.isBuiltIn ? " (Built-in)" : ""}
        </option>
      ))}
    </select>
  );
}
