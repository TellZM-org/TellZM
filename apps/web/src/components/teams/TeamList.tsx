"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { personName } from "../../lib/person-name";
import { useTeams, useCreateTeam, useDeleteTeam } from "../../hooks/useTeams";
import {
  Plus,
  Loader2,
  Users,
  MoreHorizontal,
  Trash2,
  X,
  UserCircle,
} from "lucide-react";
import { useMyCapabilities } from "../../hooks/useCapabilities";
import { useCompanySlug } from "../../hooks/useCompanySlug";
import { changeErrorText } from "../../lib/access-loss";

type TeamListProps = {
  workspaceId: string;
  workspaceSlug: string;
};

export default function TeamList({ workspaceId, workspaceSlug }: TeamListProps) {
  const companySlug = useCompanySlug();
  const router = useRouter();
  // The lead of a team changes it, but only this right makes and deletes teams.
  const mayManageTeams = useMyCapabilities(workspaceId).hasCapability("manage_teams");
  const { data: teams, isLoading } = useTeams(workspaceId);
  const createMutation = useCreateTeam(workspaceId);
  const deleteMutation = useDeleteTeam(workspaceId);

  const deleteError = changeErrorText(deleteMutation.error, "The team could not be deleted.");

  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState("");
  const [menuOpen, setMenuOpen] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const handleCreate = () => {
    if (!newName.trim()) return;
    createMutation.mutate(
      { name: newName.trim() },
      {
        onSuccess: () => {
          setNewName("");
          setShowCreate(false);
        },
      },
    );
  };

  const handleDelete = (teamId: string) => {
    deleteMutation.mutate(teamId, {
      onSuccess: () => {
        setConfirmDelete(null);
        setMenuOpen(null);
      },
    });
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 size={24} className="animate-spin text-text-muted" />
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-6 py-4 border-b border-border">
        <div className="flex items-center gap-2">
          <Users size={20} className="text-accent" />
          <h1 className="text-lg font-semibold text-text">Teams</h1>
          {teams && (
            <span className="text-xs text-text-muted bg-surface-2 px-2 py-0.5 rounded-full">
              {teams.length}
            </span>
          )}
        </div>
        {mayManageTeams && (
          <button
            onClick={() => setShowCreate(true)}
            className="flex items-center gap-2 px-3 py-1.5 text-sm font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors"
          >
            <Plus size={14} />
            New Team
          </button>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-6">
        {deleteError && (
          <p role="alert" className="mb-4 text-sm text-danger">
            {deleteError}
          </p>
        )}
        {/* Inline create form */}
        {showCreate && (
          <div className="flex items-center gap-2 mb-4 p-3 bg-surface border border-border rounded-lg">
            <input
              autoFocus
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") handleCreate();
                if (e.key === "Escape") {
                  setShowCreate(false);
                  setNewName("");
                }
              }}
              placeholder="Team name..."
              className="flex-1 bg-transparent text-text text-sm placeholder-text-muted outline-none"
            />
            <button
              onClick={handleCreate}
              disabled={!newName.trim() || createMutation.isPending}
              className="px-3 py-1 text-xs font-medium text-white bg-accent hover:bg-accent-hover rounded transition-colors disabled:opacity-50"
            >
              {createMutation.isPending ? (
                <Loader2 size={12} className="animate-spin" />
              ) : (
                "Create"
              )}
            </button>
            <button
              onClick={() => {
                setShowCreate(false);
                setNewName("");
              }}
              className="p-1 text-text-muted hover:text-text transition-colors"
            >
              <X size={14} />
            </button>
          </div>
        )}

        {/* Empty state */}
        {!teams || teams.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-64 text-center">
            <Users size={48} className="text-text-muted/30 mb-4" />
            <h2 className="text-lg font-medium text-text mb-1">
              No teams yet
            </h2>
            <p className="text-sm text-text-muted mb-4">
              {mayManageTeams
                ? "Create a team to organize your workspace members and manage permissions."
                : "Somebody who manages teams can create one."}
            </p>
            {showCreate ? (
              <div className="flex items-center gap-2 w-full max-w-sm p-3 bg-surface border border-border rounded-lg">
                <input
                  autoFocus
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") handleCreate();
                    if (e.key === "Escape") { setShowCreate(false); setNewName(""); }
                  }}
                  placeholder="Team name..."
                  className="flex-1 bg-transparent text-text text-sm placeholder-text-muted outline-none"
                />
                <button
                  onClick={handleCreate}
                  disabled={!newName.trim() || createMutation.isPending}
                  className="px-3 py-1 text-xs font-medium text-white bg-accent hover:bg-accent-hover rounded transition-colors disabled:opacity-50"
                >
                  {createMutation.isPending ? <Loader2 size={12} className="animate-spin" /> : "Create"}
                </button>
                <button
                  onClick={() => { setShowCreate(false); setNewName(""); }}
                  className="p-1 text-text-muted hover:text-text transition-colors"
                >
                  <X size={14} />
                </button>
              </div>
            ) : mayManageTeams && (
              <button
                onClick={() => setShowCreate(true)}
                className="flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors"
              >
                <Plus size={14} />
                Create your first team
              </button>
            )}
            {createMutation.isError && (
              <p className="mt-2 text-xs text-danger">
                Failed to create the team.
              </p>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {teams.map((team) => (
              <div
                key={team.id}
                onClick={() =>
                  router.push(
                    `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/settings/teams/${team.id}`,
                  )
                }
                className="relative p-4 bg-surface border border-border rounded-lg hover:border-accent/30 cursor-pointer transition-colors group"
              >
                {/* Header */}
                <div className="flex items-start justify-between mb-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <div
                      className="w-3 h-3 rounded-full flex-shrink-0"
                      style={{
                        backgroundColor: team.color ?? "#7C6FF7",
                      }}
                    />
                    <h3 className="font-medium text-text truncate">
                      {team.name}
                    </h3>
                  </div>

                  {/* Menu */}
                  {mayManageTeams && <div
                    className="relative"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <button
                      onClick={() =>
                        setMenuOpen(
                          menuOpen === team.id ? null : team.id,
                        )
                      }
                      className="p-1 rounded opacity-0 group-hover:opacity-100 text-text-muted hover:text-text hover:bg-surface-2 transition-all"
                    >
                      <MoreHorizontal size={16} />
                    </button>
                    {menuOpen === team.id && (
                      <div className="absolute right-0 top-full mt-1 bg-surface border border-border rounded-lg shadow-xl z-10 py-1 min-w-[140px]">
                        {confirmDelete === team.id ? (
                          <div className="px-3 py-2">
                            <p className="text-xs text-danger mb-2">
                              Delete this team?
                            </p>
                            <div className="flex gap-2">
                              <button
                                onClick={() => handleDelete(team.id)}
                                disabled={deleteMutation.isPending}
                                className="px-2 py-1 text-xs text-white bg-danger rounded transition-colors hover:bg-danger/80 disabled:opacity-50"
                              >
                                Delete
                              </button>
                              <button
                                onClick={() =>
                                  setConfirmDelete(null)
                                }
                                className="px-2 py-1 text-xs text-text-muted hover:text-text transition-colors"
                              >
                                Cancel
                              </button>
                            </div>
                          </div>
                        ) : (
                          <button
                            onClick={() =>
                              setConfirmDelete(team.id)
                            }
                            className="flex items-center gap-2 w-full px-3 py-1.5 text-xs text-danger hover:bg-danger/10 transition-colors"
                          >
                            <Trash2 size={12} />
                            Delete
                          </button>
                        )}
                      </div>
                    )}
                  </div>}
                </div>

                {/* Description */}
                {team.description && (
                  <p className="text-xs text-text-muted mb-3 line-clamp-2">
                    {team.description}
                  </p>
                )}

                {/* Footer */}
                <div className="flex items-center gap-3 mt-2 text-xs text-text-muted">
                  <span className="flex items-center gap-1">
                    <Users size={11} />
                    {team.memberCount} member
                    {team.memberCount !== 1 ? "s" : ""}
                  </span>
                  {team.lead && (
                    <span className="flex items-center gap-1">
                      <UserCircle size={11} />
                      {personName(team.lead)}
                    </span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
