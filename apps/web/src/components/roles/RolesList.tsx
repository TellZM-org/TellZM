"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Shield, Edit, Trash2, Plus, Loader2, Users, UsersRound } from "lucide-react";
import { useRoles, useDeleteRole } from "../../hooks/useRoles";
import { useCompanySlug } from "../../hooks/useCompanySlug";
import { changeErrorText } from "../../lib/access-loss";

type RolesListProps = {
  workspaceId: string;
  workspaceSlug: string;
};

export default function RolesList({ workspaceId, workspaceSlug }: RolesListProps) {
  const companySlug = useCompanySlug();
  const router = useRouter();
  const { data: roles, isLoading } = useRoles(workspaceId);
  const deleteMutation = useDeleteRole(workspaceId);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const handleDelete = (roleId: string) => {
    deleteMutation.mutate(roleId, {
      onSuccess: () => setConfirmDeleteId(null),
    });
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 size={24} className="animate-spin text-text-muted" />
      </div>
    );
  }

  const roleList = roles ?? [];
  const deleteError = changeErrorText(deleteMutation.error, "Failed to delete role.");

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center justify-between px-6 py-4 border-b border-border">
        <div className="flex items-center gap-2">
          <Shield size={20} className="text-accent" />
          <h1 className="text-lg font-semibold text-text">Roles</h1>
          {roleList.length > 0 && (
            <span className="text-xs text-text-muted bg-surface-2 px-2 py-0.5 rounded-full">
              {roleList.length}
            </span>
          )}
        </div>
        <button
          onClick={() =>
            router.push(`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/settings/roles/new`)
          }
          className="flex items-center gap-2 px-3 py-1.5 text-sm font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors"
        >
          <Plus size={14} />
          Create role
        </button>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-6">
        {roleList.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-64 text-center">
            <Shield size={48} className="text-text-muted/30 mb-4" />
            <h2 className="text-lg font-medium text-text mb-1">
              No roles yet
            </h2>
            <p className="text-sm text-text-muted mb-4">
              Create custom roles to fine-tune what members can do in your
              workspace.
            </p>
            <button
              onClick={() =>
                router.push(`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/settings/roles/new`)
              }
              className="flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors"
            >
              <Plus size={14} />
              Create your first role
            </button>
          </div>
        ) : (
          <div className="rounded-lg border border-border bg-surface overflow-hidden">
            {/* Table header */}
            <div className="grid grid-cols-[1fr_1.5fr_100px_100px_100px] px-4 py-2.5 text-xs font-medium text-text-muted uppercase tracking-wider border-b border-border bg-bg/50">
              <span>Name</span>
              <span>Description</span>
              <span className="text-center">Members</span>
              <span className="text-center">Teams</span>
              <span className="text-right">Actions</span>
            </div>

            {/* Rows */}
            {roleList.map((role) => {
              const isOwner = role.isBuiltIn && role.name === "Owner";
              const isBuiltIn = role.isBuiltIn;
              const isConfirming = confirmDeleteId === role.id;
              const isUsed = role.memberCount > 0 || role.teamCount > 0;

              return (
                <div
                  key={role.id}
                  className="grid grid-cols-[1fr_1.5fr_100px_100px_100px] items-center px-4 py-3 border-b border-border last:border-b-0 hover:bg-surface-2/50 transition-colors"
                >
                  {/* Name */}
                  <div className="flex items-center gap-2 min-w-0">
                    <Shield
                      size={14}
                      className={
                        isBuiltIn ? "text-accent flex-shrink-0" : "text-text-muted flex-shrink-0"
                      }
                    />
                    <span className="text-sm font-medium text-text truncate">
                      {role.name}
                    </span>
                    {isBuiltIn && (
                      <span className="flex-shrink-0 text-[10px] font-medium px-1.5 py-0.5 rounded bg-accent/10 text-accent border border-accent/20">
                        Built-in
                      </span>
                    )}
                  </div>

                  {/* Description */}
                  <p className="text-sm text-text-muted truncate">
                    {role.description ?? "\u2014"}
                  </p>

                  {/* Members count */}
                  <div className="flex items-center justify-center gap-1 text-xs text-text-muted">
                    <Users size={12} />
                    {role.memberCount}
                  </div>

                  {/* Teams count */}
                  <div className="flex items-center justify-center gap-1 text-xs text-text-muted">
                    <UsersRound size={12} />
                    {role.teamCount}
                  </div>

                  {/* Actions */}
                  <div className="flex items-center justify-end gap-1">
                    {isOwner ? (
                      <span className="text-[10px] text-text-muted">
                        No actions
                      </span>
                    ) : (
                      <>
                        <button
                          onClick={() =>
                            router.push(
                              `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/settings/roles/${role.id}`,
                            )
                          }
                          className="p-1.5 rounded-md text-text-muted hover:text-text hover:bg-surface-2 transition-colors"
                          title="Edit role"
                          aria-label={`Edit role ${role.name}`}
                        >
                          <Edit size={14} />
                        </button>
                        {!isBuiltIn && (
                          <>
                            {isConfirming ? (
                              <div className="flex items-center gap-1">
                                <button
                                  onClick={() => handleDelete(role.id)}
                                  disabled={deleteMutation.isPending}
                                  aria-label={`Delete role ${role.name}`}
                                  aria-describedby={isUsed ? `delete-role-${role.id}` : undefined}
                                  className="px-2 py-1 text-[10px] font-medium text-white bg-danger rounded hover:bg-danger/80 transition-colors disabled:opacity-50"
                                >
                                  {deleteMutation.isPending ? (
                                    <Loader2
                                      size={10}
                                      className="animate-spin"
                                    />
                                  ) : (
                                    "Delete"
                                  )}
                                </button>
                                <button
                                  onClick={() => setConfirmDeleteId(null)}
                                  className="px-2 py-1 text-[10px] text-text-muted hover:text-text transition-colors"
                                >
                                  Cancel
                                </button>
                              </div>
                            ) : (
                              <button
                                onClick={() => setConfirmDeleteId(role.id)}
                                className="p-1.5 rounded-md text-text-muted hover:text-danger hover:bg-danger/10 transition-colors"
                                title="Delete role"
                                aria-label={`Delete role ${role.name}…`}
                              >
                                <Trash2 size={14} />
                              </button>
                            )}
                          </>
                        )}
                      </>
                    )}
                  </div>

                  {/* The overview of the server shows losses only; the role they get can also open projects (spec 086). */}
                  {isConfirming && isUsed && (
                    <p id={`delete-role-${role.id}`} role="status" className="col-span-full mt-2 text-xs text-text-muted">
                      People and teams with this role get the role Member and see the projects it shows. Guests get the role Guest.
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {deleteError && (
          <p role="alert" className="mt-3 text-xs text-danger">
            {deleteError}
          </p>
        )}
      </div>
    </div>
  );
}
