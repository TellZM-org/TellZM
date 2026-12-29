"use client";

import { useState, useRef } from "react";
import { useRouter } from "next/navigation";
import { personName } from "../../lib/person-name";
import {
  useTeam,
  useUpdateTeam,
  useAddTeamMember,
  useRemoveTeamMember,
} from "../../hooks/useTeams";
import { useMe, useWorkspaceMembers } from "../../hooks/useWorkspace";
import { useMyCapabilities } from "../../hooks/useCapabilities";
import {
  ArrowLeft,
  Loader2,
  Users,
  UserPlus,
  X,
  Crown,
  ChevronDown,
  Shield,
} from "lucide-react";
import RoleAssigner from "../roles/RoleAssigner";
import { useAssignTeamRole } from "../../hooks/useRoles";
import { changeErrorText } from "../../lib/access-loss";
import { useCompanySlug } from "../../hooks/useCompanySlug";

type TeamDetailProps = {
  teamId: string;
  workspaceId: string;
  workspaceSlug: string;
};

export default function TeamDetail({
  teamId,
  workspaceId,
  workspaceSlug,
}: TeamDetailProps) {
  const companySlug = useCompanySlug();
  const router = useRouter();
  const { data: team, isLoading } = useTeam(teamId);
  const { data: wsMembers } = useWorkspaceMembers(workspaceId);
  const { data: me } = useMe();
  // The lead changes the own team; its role needs the right.
  const mayManageTeams = useMyCapabilities(workspaceId).hasCapability("manage_teams");
  const mayChangeTeam = mayManageTeams || (!!me && team?.lead?.id === me.id);
  const updateMutation = useUpdateTeam(teamId, workspaceId);
  const addMemberMutation = useAddTeamMember(teamId, workspaceId);
  const removeMemberMutation = useRemoveTeamMember(teamId, workspaceId);

  const assignRoleMutation = useAssignTeamRole(workspaceId, teamId);
  const changeError =
    changeErrorText(assignRoleMutation.error, "The role could not be changed.") ??
    changeErrorText(removeMemberMutation.error, "The person could not be removed.") ??
    changeErrorText(addMemberMutation.error, "The team could not be changed.") ??
    changeErrorText(updateMutation.error, "The team could not be changed.");

  const [editingName, setEditingName] = useState(false);
  const [editingDesc, setEditingDesc] = useState(false);
  const [nameValue, setNameValue] = useState("");
  const [descValue, setDescValue] = useState("");
  const [showAddMember, setShowAddMember] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const descRef = useRef<HTMLTextAreaElement>(null);

  const teamMemberIds = new Set(team?.members?.map((m) => m.userId) ?? []);
  const availableMembers =
    wsMembers?.filter((m) => !teamMemberIds.has(m.userId)) ?? [];

  const handleSaveName = () => {
    if (nameValue.trim() && nameValue.trim() !== team?.name) {
      updateMutation.mutate({ name: nameValue.trim() });
    }
    setEditingName(false);
  };

  const handleSaveDesc = () => {
    if (descValue !== (team?.description ?? "")) {
      updateMutation.mutate({
        description: descValue.trim() || undefined,
      });
    }
    setEditingDesc(false);
  };

  const handleAddMember = (userId: string) => {
    addMemberMutation.mutate({ userId, role: "MEMBER" });
    setShowAddMember(false);
  };

  const handleRemoveMember = (userId: string) => {
    const m = team?.members?.find((x) => x.userId === userId);
    const who = m ? personName(m.user) : "this person";
    if (!window.confirm(`Remove ${who} from ${team?.name ?? "this team"}?`)) return;
    removeMemberMutation.mutate(userId);
  };

  const handleSetLead = (userId: string) => {
    updateMutation.mutate({ leadId: userId });
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 size={24} className="animate-spin text-text-muted" />
      </div>
    );
  }

  if (!team) {
    return (
      <div className="flex items-center justify-center h-full">
        <p className="text-text-muted">Team not found</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center gap-3 px-6 py-4 border-b border-border">
        <button
          onClick={() =>
            router.push(`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/settings/teams`)
          }
          className="p-1 text-text-muted hover:text-text transition-colors"
        >
          <ArrowLeft size={18} />
        </button>
        <div
          className="w-3 h-3 rounded-full flex-shrink-0"
          style={{ backgroundColor: team.color ?? "#7C6FF7" }}
        />

        {/* Editable name */}
        {editingName ? (
          <input
            ref={nameRef}
            autoFocus
            value={nameValue}
            onChange={(e) => setNameValue(e.target.value)}
            onBlur={handleSaveName}
            onKeyDown={(e) => {
              if (e.key === "Enter") handleSaveName();
              if (e.key === "Escape") setEditingName(false);
            }}
            className="text-lg font-semibold text-text bg-transparent border-b border-accent outline-none"
          />
        ) : (
          <h1
            onClick={mayChangeTeam ? () => {
              setNameValue(team.name);
              setEditingName(true);
            } : undefined}
            className={`text-lg font-semibold text-text ${mayChangeTeam ? "cursor-pointer hover:text-accent-hover transition-colors" : ""}`}
          >
            {team.name}
          </h1>
        )}
      </div>

      <div className="flex-1 overflow-y-auto p-6 space-y-6">
        {changeError && (
          <p role="alert" className="text-sm text-danger">
            {changeError}
          </p>
        )}
        {/* Description */}
        <div>
          <label className="text-xs font-medium text-text-muted uppercase tracking-wider mb-2 block">
            Description
          </label>
          {editingDesc ? (
            <textarea
              ref={descRef}
              autoFocus
              value={descValue}
              onChange={(e) => setDescValue(e.target.value)}
              onBlur={handleSaveDesc}
              onKeyDown={(e) => {
                if (e.key === "Escape") setEditingDesc(false);
              }}
              rows={3}
              className="w-full bg-surface-2 text-text text-sm rounded-md border border-border p-3 outline-none focus:border-accent resize-none"
            />
          ) : (
            <p
              onClick={mayChangeTeam ? () => {
                setDescValue(team.description ?? "");
                setEditingDesc(true);
              } : undefined}
              className={`text-sm text-text-muted p-3 bg-surface-2 rounded-md border border-border min-h-[60px] ${mayChangeTeam ? "cursor-pointer hover:text-text transition-colors" : ""}`}
            >
              {team.description || (mayChangeTeam ? "Click to add a description..." : "No description")}
            </p>
          )}
        </div>

        {/* Team Role */}
        <div>
          <label className="text-xs font-medium text-text-muted uppercase tracking-wider mb-2 flex items-center gap-2">
            <Shield size={14} />
            Team Role
          </label>
          <div className="flex items-center gap-3 p-3 bg-surface-2 rounded-md border border-border">
            <span className="text-sm text-text-muted">
              {team.roleName ?? "No role assigned"}
            </span>
            {mayManageTeams && (
              <RoleAssigner
                workspaceId={workspaceId}
                currentRoleId={team.roleId ?? null}
                onAssign={(roleId) => assignRoleMutation.mutate(roleId)}
                allowNull
              />
            )}
          </div>
        </div>

        {/* Members */}
        <div>
          <div className="flex items-center justify-between mb-3">
            <label className="text-xs font-medium text-text-muted uppercase tracking-wider flex items-center gap-2">
              <Users size={14} />
              Members ({team.members?.length ?? 0})
            </label>

            {mayChangeTeam && <div className="relative">
              <button
                onClick={() => setShowAddMember(!showAddMember)}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-text bg-surface-2 hover:bg-border border border-border rounded-md transition-colors"
              >
                <UserPlus size={12} />
                Add Member
                <ChevronDown size={12} />
              </button>

              {showAddMember && (
                <div className="absolute right-0 top-full mt-1 bg-surface border border-border rounded-lg shadow-xl z-20 py-1 min-w-[240px] max-h-[240px] overflow-y-auto">
                  {availableMembers.length === 0 ? (
                    <p className="px-3 py-2 text-xs text-text-muted">
                      All workspace members are already in this team.
                    </p>
                  ) : (
                    availableMembers.map((member) => (
                      <button
                        key={member.userId}
                        onClick={() =>
                          handleAddMember(member.userId)
                        }
                        className="flex items-center gap-2 w-full px-3 py-2 text-xs text-text hover:bg-surface-2 transition-colors"
                      >
                        <div className="w-6 h-6 rounded-full bg-accent/20 text-accent flex items-center justify-center text-[10px] font-medium flex-shrink-0">
                          {personName(member.user)[0]?.toUpperCase()}
                        </div>
                        <div className="text-left min-w-0">
                          <div className="truncate">
                            {personName(member.user)}
                          </div>
                          {member.user.name && (
                            <div className="text-text-muted truncate">
                              {member.user.email}
                            </div>
                          )}
                        </div>
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>}
          </div>

          <div className="space-y-1">
            {team.members?.map((member) => (
              <div
                key={member.id}
                className="flex items-center gap-3 p-3 bg-surface border border-border rounded-lg group"
              >
                {/* Avatar */}
                <div className="w-8 h-8 rounded-full bg-accent/20 text-accent flex items-center justify-center text-sm font-medium flex-shrink-0">
                  {personName(member.user)[0]?.toUpperCase()}
                </div>

                {/* Info */}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm text-text truncate">
                      {personName(member.user)}
                    </span>
                    {member.role === "LEAD" && (
                      <span className="flex items-center gap-1 text-[10px] px-1.5 py-0.5 bg-warning/10 text-warning rounded font-medium">
                        <Crown size={10} />
                        Lead
                      </span>
                    )}
                    {member.role === "MEMBER" && (
                      <span className="text-[10px] px-1.5 py-0.5 bg-surface-2 text-text-muted rounded">
                        Member
                      </span>
                    )}
                  </div>
                  <div className="text-xs text-text-muted truncate">
                    {member.user.email}
                  </div>
                </div>

                {/* Actions */}
                {mayChangeTeam && <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                  {member.userId !== team.lead?.id && (
                    <button
                      onClick={() => handleSetLead(member.userId)}
                      className="px-2 py-1 text-[10px] text-warning hover:bg-warning/10 rounded transition-colors"
                      title="Set as Lead"
                      aria-label={`Set ${personName(member.user)} as lead`}
                    >
                      <Crown size={12} />
                    </button>
                  )}
                  {(team.members?.length ?? 0) > 1 && (
                    <button
                      onClick={() =>
                        handleRemoveMember(member.userId)
                      }
                      className="p-1 text-danger hover:bg-danger/10 rounded transition-colors"
                      title="Remove member"
                    >
                      <X size={14} />
                    </button>
                  )}
                </div>}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
