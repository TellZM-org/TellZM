"use client";

import { useState } from "react";
import { Loader2, Plus, Trash2, Users, User as UserIcon } from "lucide-react";
import type { SubCalendarAccessLevel } from "@axon/shared-types";
import { personName } from "../../lib/person-name";
import {
  useSubCalendarAccess,
  useGrantSubCalendarAccess,
  useRevokeSubCalendarAccess,
} from "../../hooks/useSubCalendarAccess";
import { useTeams } from "../../hooks/useTeams";
import { useWorkspaceMembers } from "../../hooks/useWorkspace";

/**
 * Shows the user/team grant list for a sub-calendar with scope=TEAMS_AND_USERS.
 * Embedded inside SubCalendarDialog.
 */
export function SubCalendarAccessPanel({
  workspaceId,
  subCalendarId,
  canManage,
}: {
  workspaceId: string;
  subCalendarId: string;
  canManage: boolean;
}) {
  const { data: grants, isLoading } = useSubCalendarAccess(subCalendarId);
  const { data: teams } = useTeams(canManage ? workspaceId : undefined);
  const { data: members } = useWorkspaceMembers(canManage ? workspaceId : undefined);
  const grant = useGrantSubCalendarAccess(subCalendarId);
  const revoke = useRevokeSubCalendarAccess(subCalendarId);

  const [adding, setAdding] = useState(false);
  const [addKind, setAddKind] = useState<"user" | "team">("user");
  const [selectedId, setSelectedId] = useState<string>("");
  const [level, setLevel] = useState<SubCalendarAccessLevel>("VIEW");
  const [error, setError] = useState<string | null>(null);

  const grantedSubjectKey = (g: { subjectKind: "user" | "team"; userId: string | null; teamId: string | null }) =>
    g.subjectKind === "user" ? `user:${g.userId}` : `team:${g.teamId}`;
  const grantedKeys = new Set((grants ?? []).map(grantedSubjectKey));

  const memberOptions = (members ?? []).filter(
    (m) => !grantedKeys.has(`user:${m.user.id}`) && m.isActive,
  );
  const teamOptions = (teams ?? []).filter((t) => !grantedKeys.has(`team:${t.id}`));

  const submit = async () => {
    if (!selectedId) {
      setError("Pick a user or a team");
      return;
    }
    setError(null);
    try {
      if (addKind === "user") {
        await grant.mutateAsync({ userId: selectedId, level });
      } else {
        await grant.mutateAsync({ teamId: selectedId, level });
      }
      setAdding(false);
      setSelectedId("");
      setLevel("VIEW");
    } catch (e) {
      setError((e as Error).message ?? "Grant failed");
    }
  };

  return (
    <div className="border-t border-[var(--color-border)] pt-3 mt-1">
      <div className="flex items-center justify-between mb-2">
        <label className="text-xs uppercase tracking-wide text-[var(--color-text-muted)]">
          Access ({grants?.length ?? 0})
        </label>
        {canManage && !adding && (
          <button
            type="button"
            onClick={() => {
              setAdding(true);
              setError(null);
            }}
            className="flex items-center gap-1 text-xs text-[var(--color-accent)] hover:underline"
          >
            <Plus size={11} />
            Grant access
          </button>
        )}
      </div>

      {isLoading && (
        <div className="flex items-center justify-center h-12">
          <Loader2 size={14} className="animate-spin text-[var(--color-text-muted)]" />
        </div>
      )}

      {!isLoading && (grants?.length ?? 0) === 0 && !adding && (
        <div className="text-xs text-[var(--color-text-muted)] italic px-1 py-2">
          No grants yet — only the creator and workspace admins can see this calendar.
        </div>
      )}

      {!isLoading && (grants?.length ?? 0) > 0 && (
        <div className="flex flex-col gap-1.5">
          {grants!.map((g) => (
            <div
              key={g.id}
              className="flex items-center justify-between gap-2 px-2 py-1.5 rounded border border-[var(--color-border)] bg-[var(--color-bg)]"
            >
              <div className="flex items-center gap-2 min-w-0">
                {g.subjectKind === "team" ? (
                  <Users size={12} className="text-[var(--color-text-muted)] shrink-0" />
                ) : (
                  <UserIcon size={12} className="text-[var(--color-text-muted)] shrink-0" />
                )}
                <span className="text-sm truncate">{g.subjectName}</span>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <span className={`text-[10px] px-1.5 py-0.5 rounded uppercase tracking-wider ${
                  g.level === "EDIT" ? "bg-[var(--color-accent)]/15 text-[var(--color-accent)]" : "bg-[var(--color-surface-2)] text-[var(--color-text-muted)]"
                }`}>
                  {g.level}
                </span>
                {canManage && (
                  <button
                    type="button"
                    onClick={() => revoke.mutate(g.id)}
                    title="Revoke"
                    className="text-[var(--color-text-muted)] hover:text-[var(--color-danger)]"
                  >
                    <Trash2 size={12} />
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {adding && canManage && (
        <div className="mt-3 p-3 rounded border border-[var(--color-border)] bg-[var(--color-bg)] flex flex-col gap-2">
          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => {
                setAddKind("user");
                setSelectedId("");
              }}
              className={`flex-1 px-2 py-1 text-xs rounded border ${
                addKind === "user"
                  ? "bg-[var(--color-accent)]/15 border-[var(--color-accent)]"
                  : "border-[var(--color-border)] text-[var(--color-text-muted)]"
              }`}
            >
              <UserIcon size={11} className="inline mr-1" />User
            </button>
            <button
              type="button"
              onClick={() => {
                setAddKind("team");
                setSelectedId("");
              }}
              className={`flex-1 px-2 py-1 text-xs rounded border ${
                addKind === "team"
                  ? "bg-[var(--color-accent)]/15 border-[var(--color-accent)]"
                  : "border-[var(--color-border)] text-[var(--color-text-muted)]"
              }`}
            >
              <Users size={11} className="inline mr-1" />Team
            </button>
          </div>

          <select
            value={selectedId}
            onChange={(e) => setSelectedId(e.target.value)}
            className="w-full px-2 py-1.5 text-sm bg-[var(--color-surface)] border border-[var(--color-border)] rounded"
          >
            <option value="">— Select {addKind} —</option>
            {addKind === "user"
              ? memberOptions.map((m) => (
                  <option key={m.user.id} value={m.user.id}>
                    {personName(m.user)}
                  </option>
                ))
              : teamOptions.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
          </select>

          <div className="flex gap-2">
            <button
              type="button"
              onClick={() => setLevel("VIEW")}
              className={`flex-1 px-2 py-1 text-xs rounded border ${
                level === "VIEW"
                  ? "bg-[var(--color-accent)]/15 border-[var(--color-accent)]"
                  : "border-[var(--color-border)] text-[var(--color-text-muted)]"
              }`}
            >
              View only
            </button>
            <button
              type="button"
              onClick={() => setLevel("EDIT")}
              className={`flex-1 px-2 py-1 text-xs rounded border ${
                level === "EDIT"
                  ? "bg-[var(--color-accent)]/15 border-[var(--color-accent)]"
                  : "border-[var(--color-border)] text-[var(--color-text-muted)]"
              }`}
            >
              Can edit
            </button>
          </div>

          {error && (
            <div className="text-xs text-[var(--color-danger)]">{error}</div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => {
                setAdding(false);
                setError(null);
              }}
              className="px-3 py-1 text-xs rounded border border-[var(--color-border)]"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={submit}
              disabled={grant.isPending || !selectedId}
              className="px-3 py-1 text-xs bg-[var(--color-accent)] text-white rounded hover:bg-[var(--color-accent-hover)] disabled:opacity-50"
            >
              {grant.isPending ? "Granting…" : "Grant"}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
