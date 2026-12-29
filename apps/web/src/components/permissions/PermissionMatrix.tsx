"use client";

import { usePermissions, useGrantPermission } from "../../hooks/usePermissions";
import { useTeams } from "../../hooks/useTeams";
import { Loader2, Shield } from "lucide-react";

const RESOURCE_TYPES = [
  "Projects",
  "Routines",
  "Templates",
  "Workflows",
  "Integrations",
  "Teams",
] as const;

const PERMISSION_LEVELS = [
  "None",
  "View",
  "Create",
  "Edit",
  "Delete",
  "Manage",
] as const;

type PermissionMatrixProps = {
  workspaceId: string;
};

export default function PermissionMatrix({
  workspaceId,
}: PermissionMatrixProps) {
  const { data: permissions, isLoading: loadingPerms } =
    usePermissions(workspaceId);
  const { data: teams, isLoading: loadingTeams } = useTeams(workspaceId);
  const grantMutation = useGrantPermission(workspaceId);

  const getPermissionLevel = (
    subjectId: string,
    resourceType: string,
  ): string => {
    const perm = permissions?.find(
      (p) =>
        p.subjectId === subjectId &&
        p.resourceType === resourceType &&
        p.resourceId === null &&
        // About one project that is closed to the reader, not about all of them.
        !p.closed,
    );
    return perm?.level ?? "None";
  };

  const handleChange = (
    subjectId: string,
    resourceType: string,
    level: string,
  ) => {
    grantMutation.mutate({
      subjectType: "TEAM",
      subjectId,
      resourceType,
      resourceId: null,
      level,
    });
  };

  if (loadingPerms || loadingTeams) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 size={24} className="animate-spin text-text-muted" />
      </div>
    );
  }

  if (!teams || teams.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-12 text-center">
        <Shield size={48} className="text-text-muted/30 mb-4" />
        <h2 className="text-lg font-medium text-text mb-1">
          No teams to configure
        </h2>
        <p className="text-sm text-text-muted">
          Create teams first to assign permissions.
        </p>
      </div>
    );
  }

  return (
    <div className="overflow-x-auto">
      <p className="mb-3 text-sm text-text-muted">
        What people may change comes from their role. A permission here opens an area to a team, and does not add rights to change it.
      </p>
      <table className="w-full border-collapse">
        <thead>
          <tr>
            <th className="text-left text-xs font-medium text-text-muted uppercase tracking-wider p-3 border-b border-border bg-bg sticky left-0 z-10 min-w-[180px]">
              Team
            </th>
            {RESOURCE_TYPES.map((rt) => (
              <th
                key={rt}
                className="text-left text-xs font-medium text-text-muted uppercase tracking-wider p-3 border-b border-border min-w-[130px]"
              >
                {rt}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {teams.map((team) => (
            <tr
              key={team.id}
              className="hover:bg-surface/50 transition-colors"
            >
              <td className="p-3 border-b border-border bg-bg sticky left-0 z-10">
                <div className="flex items-center gap-2">
                  <div
                    className="w-2.5 h-2.5 rounded-full flex-shrink-0"
                    style={{
                      backgroundColor: team.color ?? "#7C6FF7",
                    }}
                  />
                  <span className="text-sm text-text font-medium truncate">
                    {team.name}
                  </span>
                  <span className="text-[10px] text-text-muted flex-shrink-0">
                    {team.memberCount}
                  </span>
                </div>
              </td>
              {RESOURCE_TYPES.map((rt) => (
                <td
                  key={rt}
                  className="p-3 border-b border-border"
                >
                  <select
                    value={getPermissionLevel(team.id, rt)}
                    onChange={(e) =>
                      handleChange(team.id, rt, e.target.value)
                    }
                    disabled={grantMutation.isPending}
                    className="w-full text-xs bg-surface-2 text-text border border-border rounded px-2 py-1.5 outline-none focus:border-accent cursor-pointer appearance-none disabled:opacity-50"
                  >
                    {PERMISSION_LEVELS.map((level) => (
                      <option key={level} value={level}>
                        {level}
                      </option>
                    ))}
                  </select>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
