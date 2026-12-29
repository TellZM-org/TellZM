"use client";

import { useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X, Search, UserPlus, Users, Loader2, AlertTriangle } from "lucide-react";
import { personName } from "../../lib/person-name";
import { useWorkspaceMembers } from "../../hooks/useWorkspace";
import { useTeams } from "../../hooks/useTeams";
import { useSetSpaceRole } from "../../hooks/useSpaces";

type Props = {
  workspaceId: string;
  spaceId: string;
  /** Subjects that already have a role on this space, so we hide them. */
  existing: Array<{ subjectType: "user" | "team"; subjectId: string }>;
  open: boolean;
  onClose: () => void;
};

type Tab = "people" | "teams";
type Role = "viewer" | "contributor" | "manager";

export function AddSpaceMemberDialog({ workspaceId, spaceId, existing, open, onClose }: Props) {
  const [tab, setTab] = useState<Tab>("people");
  const [search, setSearch] = useState("");
  const [role, setRole] = useState<Role>("contributor");
  const [err, setErr] = useState<string | null>(null);

  const { data: members, isLoading: loadingMembers } = useWorkspaceMembers(workspaceId);
  const { data: teams, isLoading: loadingTeams } = useTeams(workspaceId);
  const setRoleMut = useSetSpaceRole(spaceId);

  const existingUserIds = useMemo(
    () => new Set(existing.filter((e) => e.subjectType === "user").map((e) => e.subjectId)),
    [existing],
  );
  const existingTeamIds = useMemo(
    () => new Set(existing.filter((e) => e.subjectType === "team").map((e) => e.subjectId)),
    [existing],
  );

  const filteredMembers = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = (members ?? []) as Array<{
      userId: string;
      isActive: boolean;
      user: { id: string; name: string | null; email: string };
    }>;
    return list
      .filter((m) => m.isActive)
      .filter((m) => !existingUserIds.has(m.userId))
      .filter((m) =>
        q
          ? (m.user.name ?? "").toLowerCase().includes(q) || m.user.email.toLowerCase().includes(q)
          : true,
      );
  }, [members, search, existingUserIds]);

  const filteredTeams = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = (teams ?? []) as Array<{ id: string; name: string; color: string | null; memberCount: number }>;
    return list
      .filter((t) => !existingTeamIds.has(t.id))
      .filter((t) => (q ? t.name.toLowerCase().includes(q) : true));
  }, [teams, search, existingTeamIds]);

  const add = async (subjectType: "user" | "team", subjectId: string) => {
    setErr(null);
    try {
      await setRoleMut.mutateAsync({ subjectType, subjectId, role });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Failed to add member");
    }
  };

  const close = () => {
    if (setRoleMut.isPending) return;
    setSearch("");
    setRole("contributor");
    setTab("people");
    setErr(null);
    onClose();
  };

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && close()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/60 z-50" />
        <Dialog.Content className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-full max-w-md bg-surface border border-border rounded-lg shadow-2xl z-50">
          <div className="px-4 py-3 border-b border-border flex items-center justify-between">
            <Dialog.Title className="inline-flex items-center gap-2 text-sm font-semibold text-text">
              <UserPlus size={14} className="text-accent" /> Add to space
            </Dialog.Title>
            <button onClick={close} className="text-text-muted hover:text-text">
              <X size={16} />
            </button>
          </div>

          <div className="px-4 pt-3 flex items-center gap-1 border-b border-border">
            <TabButton active={tab === "people"} onClick={() => setTab("people")} icon={<UserPlus size={12} />}>
              People
            </TabButton>
            <TabButton active={tab === "teams"} onClick={() => setTab("teams")} icon={<Users size={12} />}>
              Teams
            </TabButton>
          </div>

          <div className="p-4 space-y-3">
            {err && (
              <div className="flex items-start gap-2 text-xs text-danger bg-danger/10 border border-danger/30 rounded p-2">
                <AlertTriangle size={14} className="shrink-0 mt-0.5" />
                <span>{err}</span>
              </div>
            )}

            <div className="flex items-center gap-2">
              <div className="flex-1 relative">
                <Search size={12} className="absolute left-2 top-1/2 -translate-y-1/2 text-text-muted" />
                <input
                  autoFocus
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={tab === "people" ? "Search by name or email..." : "Search teams..."}
                  className="w-full pl-7 pr-2 py-1.5 text-xs bg-surface-2 border border-border rounded-md text-text placeholder:text-text-muted focus:outline-none focus:border-accent"
                />
              </div>
              <select
                value={role}
                onChange={(e) => setRole(e.target.value as Role)}
                className="text-xs bg-surface-2 border border-border rounded-md px-2 py-1.5 text-text focus:outline-none focus:border-accent"
              >
                <option value="viewer">Viewer</option>
                <option value="contributor">Contributor</option>
                <option value="manager">Manager</option>
              </select>
            </div>

            <div className="max-h-72 overflow-y-auto -mx-2">
              {tab === "people" ? (
                loadingMembers ? (
                  <div className="flex justify-center py-6 text-text-muted">
                    <Loader2 size={16} className="animate-spin" />
                  </div>
                ) : filteredMembers.length === 0 ? (
                  <p className="px-2 py-3 text-xs text-text-muted">
                    {search ? "No matching workspace members." : "Everyone is already a member."}
                  </p>
                ) : (
                  <ul className="px-2 space-y-0.5">
                    {filteredMembers.map((m) => (
                      <li key={m.userId}>
                        <button
                          disabled={setRoleMut.isPending}
                          onClick={() => add("user", m.userId)}
                          className="w-full flex items-center gap-2 px-2 py-1.5 text-xs rounded-md hover:bg-surface-2 disabled:opacity-50 disabled:cursor-not-allowed"
                        >
                          <div className="w-6 h-6 rounded-full bg-accent/20 flex items-center justify-center text-accent text-[10px] font-bold shrink-0">
                            {personName(m.user)[0]?.toUpperCase()}
                          </div>
                          <div className="flex-1 min-w-0 text-left">
                            <div className="text-text truncate">{personName(m.user)}</div>
                            {m.user.name && <div className="text-[10px] text-text-muted truncate">{m.user.email}</div>}
                          </div>
                        </button>
                      </li>
                    ))}
                  </ul>
                )
              ) : loadingTeams ? (
                <div className="flex justify-center py-6 text-text-muted">
                  <Loader2 size={16} className="animate-spin" />
                </div>
              ) : filteredTeams.length === 0 ? (
                <p className="px-2 py-3 text-xs text-text-muted">
                  {search ? "No matching teams." : "All teams are already added (or none exist)."}
                </p>
              ) : (
                <ul className="px-2 space-y-0.5">
                  {filteredTeams.map((t) => (
                    <li key={t.id}>
                      <button
                        disabled={setRoleMut.isPending}
                        onClick={() => add("team", t.id)}
                        className="w-full flex items-center gap-2 px-2 py-1.5 text-xs rounded-md hover:bg-surface-2 disabled:opacity-50 disabled:cursor-not-allowed"
                      >
                        <div
                          className="w-6 h-6 rounded-full flex items-center justify-center text-white text-[10px] font-bold shrink-0"
                          style={{ background: t.color ?? "var(--color-accent)" }}
                        >
                          <Users size={12} />
                        </div>
                        <div className="flex-1 min-w-0 text-left">
                          <div className="text-text truncate">{t.name}</div>
                          <div className="text-[10px] text-text-muted">{t.memberCount} member{t.memberCount === 1 ? "" : "s"}</div>
                        </div>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function TabButton({
  active,
  onClick,
  icon,
  children,
}: {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <button
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded-t-md border-b-2 transition-colors ${
        active
          ? "border-accent text-text"
          : "border-transparent text-text-muted hover:text-text"
      }`}
    >
      {icon}
      {children}
    </button>
  );
}
