"use client";
import { useState } from "react";
import { useParams } from "next/navigation";
import { Loader2, Users, UserPlus, X } from "lucide-react";
import { personName } from "../../../../../../src/lib/person-name";
import { useSpace, useSpaceRights, useSpaceMembers, useRemoveSpaceRole, useSetSpaceRole } from "../../../../../../src/hooks/useSpaces";
import { AddSpaceMemberDialog } from "../../../../../../src/components/spaces/AddSpaceMemberDialog";

export default function SpaceMembersPage() {
  const params = useParams<{ spaceId: string }>();
  const spaceId = params?.spaceId || "";
  const { data: space } = useSpace(spaceId);
  const { canManage } = useSpaceRights(spaceId || undefined);
  const { data: members, isLoading } = useSpaceMembers(spaceId || undefined);
  const removeMut = useRemoveSpaceRole(spaceId);
  const setRoleMut = useSetSpaceRole(spaceId);
  const [addOpen, setAddOpen] = useState(false);

  if (isLoading)
    return (
      <div className="flex justify-center py-8">
        <Loader2 className="animate-spin text-text-muted" />
      </div>
    );

  const existing = (members ?? []).map((m) =>
    m.subjectType === "user"
      ? { subjectType: "user" as const, subjectId: m.userId }
      : { subjectType: "team" as const, subjectId: m.teamId },
  );

  return (
    <div className="p-6">
      <div className="flex items-center justify-between mb-4">
        <h2 className="text-lg font-semibold text-text flex items-center gap-2">
          <Users size={18} /> Members
        </h2>
        {space && canManage && (
          <button
            onClick={() => setAddOpen(true)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md bg-accent text-white hover:bg-accent-hover transition-colors"
          >
            <UserPlus size={14} /> Add member
          </button>
        )}
      </div>

      {(!members || members.length === 0) ? (
        <p className="text-sm text-text-muted">No members yet.</p>
      ) : (
        <div className="space-y-2">
          {members.map((m) => {
            const changeRole = (level: "viewer" | "contributor" | "manager") => {
              if (m.subjectType === "user") {
                setRoleMut.mutate({ subjectType: "user", subjectId: m.userId, role: level });
              } else {
                setRoleMut.mutate({ subjectType: "team", subjectId: m.teamId, role: level });
              }
            };
            return m.subjectType === "user" ? (
              <div
                key={m.roleId}
                className="flex items-center gap-3 p-3 bg-surface rounded-lg border border-border group"
              >
                <div className="w-9 h-9 rounded-full bg-accent/20 flex items-center justify-center text-accent text-sm font-semibold">
                  {personName(m)[0]?.toUpperCase()}
                </div>
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium text-text truncate">{personName(m)}</div>
                  <div className="text-[10px] text-text-muted">
                    {m.entryCount} entries · {m.commentCount} comments
                  </div>
                </div>
                <RoleSelect value={m.role} disabled={!canManage || setRoleMut.isPending} onChange={changeRole} />
                {canManage && <RemoveButton onClick={() => removeMut.mutate(m.roleId)} disabled={removeMut.isPending} />}
              </div>
            ) : (
              <div
                key={m.roleId}
                className="flex items-center gap-3 p-3 bg-surface rounded-lg border border-border group"
              >
                <div
                  className="w-9 h-9 rounded-full flex items-center justify-center text-white"
                  style={{ background: m.color ?? "var(--color-accent)" }}
                >
                  <Users size={16} />
                </div>
                <div className="flex-1 min-w-0">
                  <div className="text-sm font-medium text-text truncate">{m.name}</div>
                  <div className="text-[10px] text-text-muted">
                    Team · {m.memberCount} member{m.memberCount === 1 ? "" : "s"}
                  </div>
                </div>
                <RoleSelect value={m.role} disabled={!canManage || setRoleMut.isPending} onChange={changeRole} />
                {canManage && <RemoveButton onClick={() => removeMut.mutate(m.roleId)} disabled={removeMut.isPending} />}
              </div>
            );
          })}
        </div>
      )}

      {space && (
        <AddSpaceMemberDialog
          workspaceId={space.workspaceId}
          spaceId={spaceId}
          existing={existing}
          open={addOpen}
          onClose={() => setAddOpen(false)}
        />
      )}
    </div>
  );
}

function RoleSelect({
  value,
  disabled,
  onChange,
}: {
  value: string;
  disabled: boolean;
  onChange: (next: "viewer" | "contributor" | "manager") => void;
}) {
  return (
    <select
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value as "viewer" | "contributor" | "manager")}
      className="text-[10px] uppercase tracking-wide px-2 py-0.5 rounded-full bg-surface-2 text-text-muted font-medium focus:outline-none focus:bg-surface border border-transparent focus:border-accent disabled:opacity-50"
    >
      <option value="viewer">VIEWER</option>
      <option value="contributor">CONTRIBUTOR</option>
      <option value="manager">MANAGER</option>
    </select>
  );
}

function RemoveButton({ onClick, disabled }: { onClick: () => void; disabled: boolean }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      title="Remove from space"
      className="opacity-0 group-hover:opacity-100 transition-opacity p-1 rounded hover:bg-danger/10 text-text-muted hover:text-danger disabled:opacity-50"
    >
      <X size={14} />
    </button>
  );
}
