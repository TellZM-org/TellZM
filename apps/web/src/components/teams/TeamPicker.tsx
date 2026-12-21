"use client";

import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { Users } from "lucide-react";
import { api } from "../../lib/api-client";

type Team = { id: string; name: string; color: string | null };

type Props = {
  workspaceId: string;
  entityType: "task" | "project" | "section" | "routine";
  entityId: string;
  currentTeamId: string | null;
  compact?: boolean;
};

const ENDPOINTS: Record<string, string> = {
  task: "/tasks",
  project: "/projects",
  section: "/sections",
  routine: "/routines",
};

export function TeamPicker({ workspaceId, entityType, entityId, currentTeamId, compact }: Props) {
  const qc = useQueryClient();

  const { data: teams = [] } = useQuery({
    queryKey: ["teams", workspaceId],
    queryFn: () => api.get<Team[]>(`/workspaces/${workspaceId}/teams`),
    enabled: !!workspaceId,
  });

  const assignMutation = useMutation({
    mutationFn: (teamId: string | null) =>
      api.patch(`${ENDPOINTS[entityType]}/${entityId}`, { teamId }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: [entityType, entityId] });
      void qc.invalidateQueries({ queryKey: ["all-work"] });
    },
  });

  const currentTeam = teams.find((t) => t.id === currentTeamId);

  if (compact) {
    return (
      <select
        value={currentTeamId ?? ""}
        onChange={(e) => assignMutation.mutate(e.target.value || null)}
        className="px-1.5 py-0.5 text-[11px] bg-surface-2 border border-border rounded text-text outline-none focus:border-accent"
        title="Assign team"
      >
        <option value="">No team</option>
        {teams.map((t) => (
          <option key={t.id} value={t.id}>{t.name}</option>
        ))}
      </select>
    );
  }

  return (
    <div className="flex items-center gap-2">
      <Users size={13} className="text-text-muted flex-shrink-0" />
      <select
        value={currentTeamId ?? ""}
        onChange={(e) => assignMutation.mutate(e.target.value || null)}
        className="px-2 py-1 text-xs bg-surface-2 border border-border rounded-md text-text outline-none focus:border-accent flex-1"
      >
        <option value="">No team</option>
        {teams.map((t) => (
          <option key={t.id} value={t.id}>{t.name}</option>
        ))}
      </select>
    </div>
  );
}
