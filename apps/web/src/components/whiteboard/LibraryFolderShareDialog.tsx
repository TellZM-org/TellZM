"use client";

import { useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X, Search, Users, UserPlus, Trash2, Loader2 } from "lucide-react";
import { personName } from "../../lib/person-name";
import {
  useFolderPermissions,
  useGrantFolderPermission,
  useRevokeFolderPermission,
  type FolderKind,
  type LibraryFolderDTO,
} from "../../hooks/useLibraryFolders";
import { useWorkspaceMembers } from "../../hooks/useWorkspace";
import { useTeams } from "../../hooks/useTeams";

type Props = {
  workspaceId: string;
  kind: FolderKind;
  folder: LibraryFolderDTO;
  open: boolean;
  onClose: () => void;
};

type Tab = "people" | "teams";

export function LibraryFolderShareDialog({ workspaceId, kind, folder, open, onClose }: Props) {
  const [tab, setTab] = useState<Tab>("people");
  const [search, setSearch] = useState("");
  const [level, setLevel] = useState<"FOLDER_ACCESS" | "VIEW" | "EDIT">("VIEW");

  const { data: grants, isLoading: grantsLoading } = useFolderPermissions(kind, folder.id);
  const grantMut = useGrantFolderPermission(kind, folder.id);
  const revokeMut = useRevokeFolderPermission(kind, folder.id);

  const { data: members } = useWorkspaceMembers(workspaceId);
  const { data: teams } = useTeams(workspaceId);

  const existingUserIds = useMemo(
    () => new Set((grants ?? []).filter((g) => g.subjectType === "USER").map((g) => g.subjectId)),
    [grants],
  );
  const existingTeamIds = useMemo(
    () => new Set((grants ?? []).filter((g) => g.subjectType === "TEAM").map((g) => g.subjectId)),
    [grants],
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
    return list.filter((t) => !existingTeamIds.has(t.id)).filter((t) => (q ? t.name.toLowerCase().includes(q) : true));
  }, [teams, search, existingTeamIds]);

  const grant = (subjectType: "USER" | "TEAM", subjectId: string) =>
    grantMut.mutate({ subjectType, subjectId, level });

  const labelFor = (g: { subjectType: string; subjectId: string }) => {
    if (g.subjectType === "USER") {
      const m = (members ?? []).find((x) => x.userId === g.subjectId);
      return m ? personName(m.user) : "Somebody";
    }
    if (g.subjectType === "TEAM") {
      const t = (teams ?? []).find((x) => x.id === g.subjectId);
      return t?.name ?? g.subjectId;
    }
    return "Everyone in workspace";
  };

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/60 z-50" />
        <Dialog.Content className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-full max-w-md max-h-[85vh] bg-surface border border-border rounded-lg shadow-2xl z-50 flex flex-col">
          <div className="px-4 py-3 border-b border-border flex items-center justify-between gap-2">
            <div className="min-w-0">
              <Dialog.Title className="text-sm font-semibold text-text inline-flex items-center gap-2 truncate">
                <Users size={14} className="text-accent" /> Share &quot;{folder.name}&quot;
              </Dialog.Title>
              <p className="text-[10px] text-text-muted mt-0.5">
                Access inherits to every sub-folder and {kind === "diagram" ? "diagram" : "whiteboard"} under this folder.
              </p>
            </div>
            <button onClick={onClose} className="text-text-muted hover:text-text">
              <X size={16} />
            </button>
          </div>

          {/* Current grants */}
          <div className="px-4 pt-3 pb-2 border-b border-border">
            <div className="text-[10px] uppercase tracking-wide text-text-muted font-medium mb-1.5">Has access</div>
            {grantsLoading && (
              <div className="text-[10px] text-text-muted">Loading…</div>
            )}
            {(grants ?? []).length === 0 && !grantsLoading && (
              <p className="text-[10px] text-text-muted italic">Only the folder owner has access.</p>
            )}
            <ul className="space-y-1">
              {(grants ?? []).map((g) => (
                <li key={g.id} className="flex items-center gap-2 px-2 py-1 bg-surface-2/40 rounded">
                  <span className="text-xs text-text flex-1 truncate">{labelFor(g)}</span>
                  <select
                    value={g.level}
                    onChange={(e) => {
                      const next = e.target.value as "FOLDER_ACCESS" | "VIEW" | "EDIT";
                      if (next === g.level) return;
                      // Upsert via grant — endpoint replaces level for the same subject.
                      grantMut.mutate({ subjectType: g.subjectType, subjectId: g.subjectId, level: next });
                    }}
                    disabled={grantMut.isPending}
                    className="bg-bg border border-border rounded text-[10px] px-1 py-0.5 text-text"
                  >
                    <option value="FOLDER_ACCESS">Folder access</option>
                    <option value="VIEW">Viewer</option>
                    <option value="EDIT">Editor</option>
                  </select>
                  <button
                    type="button"
                    onClick={() => revokeMut.mutate(g.id)}
                    disabled={revokeMut.isPending}
                    title="Revoke access"
                    className="p-0.5 text-text-muted hover:text-danger"
                  >
                    <Trash2 size={11} />
                  </button>
                </li>
              ))}
            </ul>
          </div>

          {/* Add grant — tabs */}
          <div className="px-4 pt-2 flex items-center gap-1 border-b border-border">
            <TabButton active={tab === "people"} onClick={() => setTab("people")} icon={<UserPlus size={11} />}>
              People
            </TabButton>
            <TabButton active={tab === "teams"} onClick={() => setTab("teams")} icon={<Users size={11} />}>
              Teams
            </TabButton>
          </div>

          <div className="p-4 space-y-2 flex-1 overflow-y-auto">
            <div className="flex items-center gap-2">
              <div className="relative flex-1">
                <Search size={11} className="absolute left-2 top-1/2 -translate-y-1/2 text-text-muted" />
                <input
                  autoFocus
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={tab === "people" ? "Search by name or email…" : "Search teams…"}
                  className="w-full pl-7 pr-2 py-1.5 text-xs bg-surface-2 border border-border rounded-md text-text placeholder:text-text-muted focus:outline-none focus:border-accent"
                />
              </div>
              <select
                value={level}
                onChange={(e) => setLevel(e.target.value as "FOLDER_ACCESS" | "VIEW" | "EDIT")}
                title={
                  level === "FOLDER_ACCESS"
                    ? "Can open the folder and create new items, but can't see other people's items."
                    : level === "VIEW"
                    ? "Can see every item in the folder; can't edit."
                    : "Can see, edit, and re-share every item in the folder."
                }
                className="text-xs bg-surface-2 border border-border rounded-md px-2 py-1.5 text-text focus:outline-none focus:border-accent"
              >
                <option value="FOLDER_ACCESS">Folder access</option>
                <option value="VIEW">Viewer</option>
                <option value="EDIT">Editor</option>
              </select>
            </div>

            {tab === "people" ? (
              filteredMembers.length === 0 ? (
                <p className="text-[10px] text-text-muted italic">
                  {search ? "No matching workspace members." : "All workspace members already have access."}
                </p>
              ) : (
                <ul className="space-y-0.5">
                  {filteredMembers.map((m) => (
                    <li key={m.userId}>
                      <button
                        type="button"
                        disabled={grantMut.isPending}
                        onClick={() => grant("USER", m.userId)}
                        className="w-full flex items-center gap-2 px-2 py-1.5 text-xs rounded-md hover:bg-surface-2 disabled:opacity-50"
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
            ) : filteredTeams.length === 0 ? (
              <p className="text-[10px] text-text-muted italic">
                {search ? "No matching teams." : "All teams already have access (or none exist)."}
              </p>
            ) : (
              <ul className="space-y-0.5">
                {filteredTeams.map((t) => (
                  <li key={t.id}>
                    <button
                      type="button"
                      disabled={grantMut.isPending}
                      onClick={() => grant("TEAM", t.id)}
                      className="w-full flex items-center gap-2 px-2 py-1.5 text-xs rounded-md hover:bg-surface-2 disabled:opacity-50"
                    >
                      <div
                        className="w-6 h-6 rounded-full flex items-center justify-center text-white text-[10px] font-bold shrink-0"
                        style={{ background: t.color ?? "var(--color-accent)" }}
                      >
                        <Users size={11} />
                      </div>
                      <div className="flex-1 min-w-0 text-left">
                        <div className="text-text truncate">{t.name}</div>
                        <div className="text-[10px] text-text-muted">
                          {t.memberCount} member{t.memberCount === 1 ? "" : "s"}
                        </div>
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {grantMut.isPending && (
              <div className="flex items-center gap-2 text-[10px] text-text-muted">
                <Loader2 size={11} className="animate-spin" /> Saving…
              </div>
            )}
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
      className={`inline-flex items-center gap-1 px-3 py-1.5 text-xs rounded-t-md border-b-2 transition-colors ${
        active ? "border-accent text-text" : "border-transparent text-text-muted hover:text-text"
      }`}
    >
      {icon}
      {children}
    </button>
  );
}
