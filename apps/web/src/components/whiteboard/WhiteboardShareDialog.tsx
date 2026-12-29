"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { useMemo, useState } from "react";
import Link from "next/link";
import { Check, Copy, Globe, Lock, X, Trash2, UserPlus, Users } from "lucide-react";
import type { Whiteboard, WhiteboardPermLevel, WhiteboardPermSubjectType } from "@axon/shared-types";
import { personName } from "../../lib/person-name";
import {
  useWhiteboardPermissions,
  useGrantPermission,
  useRevokePermission,
} from "../../hooks/useWhiteboards";
import { useWorkspaceMembers } from "../../hooks/useWorkspace";
import { useTeams } from "../../hooks/useTeams";

/**
 * Subset of Whiteboard fields the dialog actually reads. Allows callers
 * that only have a WhiteboardSummary (plus workspaceId from context) to
 * open the dialog without first fetching the full record.
 */
type ShareableWhiteboard = Pick<
  Whiteboard,
  "id" | "workspaceId" | "kind" | "title" | "homePageId" | "ownerId" | "callerAccess"
>;

type Props = {
  whiteboard: ShareableWhiteboard;
  open: boolean;
  onClose: () => void;
};

const KIND_LABELS = {
  whiteboard: "whiteboard",
  diagram: "diagram",
} as const;

export function WhiteboardShareDialog({ whiteboard, open, onClose }: Props) {
  const isLibrary = !whiteboard.homePageId;
  const { data: grants = [] } = useWhiteboardPermissions(isLibrary ? whiteboard.id : null);
  const grantMutation = useGrantPermission(whiteboard.id);
  const revokeMutation = useRevokePermission(whiteboard.id);
  const canEdit = whiteboard.callerAccess === "EDIT";

  const [copied, setCopied] = useState(false);
  const [pickerQuery, setPickerQuery] = useState("");
  const [pickerLevel, setPickerLevel] = useState<WhiteboardPermLevel>("VIEW");
  const { data: members = [] } = useWorkspaceMembers(open && isLibrary ? whiteboard.workspaceId : undefined);
  const { data: teams = [] } = useTeams(open && isLibrary ? whiteboard.workspaceId : undefined);

  // Subjects already granted access (skip them in the picker).
  const grantedSubjectIds = useMemo(() => new Set(grants.map((g) => `${g.subjectType}:${g.subjectId}`)), [grants]);

  type Suggestion = { type: "USER" | "TEAM"; id: string; label: string; sub: string };
  const suggestions: Suggestion[] = useMemo(() => {
    const q = pickerQuery.trim().toLowerCase();
    const out: Suggestion[] = [];
    for (const m of members) {
      if (!m.isActive) continue;
      if (m.userId === whiteboard.ownerId) continue;
      if (grantedSubjectIds.has(`USER:${m.userId}`)) continue;
      const label = personName(m.user);
      if (q && !label.toLowerCase().includes(q) && !m.user.email.toLowerCase().includes(q)) continue;
      out.push({ type: "USER", id: m.userId, label, sub: m.user.email });
    }
    for (const t of teams) {
      if (grantedSubjectIds.has(`TEAM:${t.id}`)) continue;
      if (q && !t.name.toLowerCase().includes(q)) continue;
      out.push({ type: "TEAM", id: t.id, label: t.name, sub: "Team" });
    }
    return out.slice(0, 12);
  }, [members, teams, pickerQuery, grantedSubjectIds, whiteboard.ownerId]);

  const url = typeof window !== "undefined" ? window.location.href : "";

  const handleCopy = async () => {
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // ignore
    }
  };

  const workspaceGrant = grants.find((g) => g.subjectType === "WORKSPACE");

  const setWorkspaceLevel = async (level: WhiteboardPermLevel | null) => {
    // Revoke existing workspace grant first if it doesn't match the desired level.
    if (workspaceGrant && workspaceGrant.level !== level) {
      await revokeMutation.mutateAsync(workspaceGrant.id);
    }
    if (level && (!workspaceGrant || workspaceGrant.level !== level)) {
      await grantMutation.mutateAsync({
        subjectType: "WORKSPACE",
        subjectId: whiteboard.workspaceId,
        level,
      });
    }
  };

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/50 z-50" />
        <Dialog.Content className="fixed left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 z-50 w-[480px] max-h-[80vh] bg-bg border border-border rounded-lg shadow-2xl flex flex-col">
          <div className="flex items-center justify-between px-4 py-3 border-b border-border">
            <Dialog.Title className="text-sm font-medium text-text">
              Share {KIND_LABELS[whiteboard.kind]} — {whiteboard.title}
            </Dialog.Title>
            <Dialog.Close asChild>
              <button type="button" className="p-1 rounded hover:bg-surface-2" aria-label="Close">
                <X size={16} />
              </button>
            </Dialog.Close>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {/* Copy link */}
            <section>
              <div className="text-xs font-semibold text-text-muted uppercase tracking-wide mb-2">Link</div>
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={url}
                  className="flex-1 px-2 py-1.5 bg-surface-2 border border-border rounded text-xs text-text-muted"
                  onFocus={(e) => e.currentTarget.select()}
                />
                <button
                  type="button"
                  onClick={handleCopy}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-accent text-white rounded text-xs hover:bg-accent-hover"
                >
                  {copied ? <Check size={12} /> : <Copy size={12} />}
                  {copied ? "Copied" : "Copy"}
                </button>
              </div>
              <p className="text-[11px] text-text-muted mt-1.5">
                Anyone with the link AND access can open this {KIND_LABELS[whiteboard.kind]}.
              </p>
            </section>

            {/* Permissions */}
            {!isLibrary && (
              <section>
                <div className="text-xs font-semibold text-text-muted uppercase tracking-wide mb-2">Access</div>
                <div className="px-3 py-2 bg-surface-2 border border-border rounded text-xs text-text-muted">
                  This {KIND_LABELS[whiteboard.kind]} inherits permissions from its home page.
                  {whiteboard.homePageId && (
                    <>
                      {" "}
                      <Link href={`/pages/${whiteboard.homePageId}`} className="text-accent">
                        Manage on the page
                      </Link>
                      .
                    </>
                  )}
                </div>
              </section>
            )}

            {isLibrary && (
              <section>
                <div className="text-xs font-semibold text-text-muted uppercase tracking-wide mb-2">Workspace access</div>
                <div className="space-y-2">
                  <label className="flex items-center justify-between px-3 py-2 bg-surface-2 border border-border rounded text-xs">
                    <span className="flex items-center gap-2 text-text">
                      <Globe size={14} className="text-text-muted" />
                      Anyone in workspace can view
                    </span>
                    <input
                      type="checkbox"
                      disabled={!canEdit}
                      checked={!!workspaceGrant}
                      onChange={(e) => void setWorkspaceLevel(e.target.checked ? "VIEW" : null)}
                      className="accent-accent"
                    />
                  </label>
                  <label className="flex items-center justify-between px-3 py-2 bg-surface-2 border border-border rounded text-xs">
                    <span className="flex items-center gap-2 text-text">
                      <Globe size={14} className="text-text-muted" />
                      Anyone in workspace can edit
                    </span>
                    <input
                      type="checkbox"
                      disabled={!canEdit}
                      checked={workspaceGrant?.level === "EDIT"}
                      onChange={(e) => void setWorkspaceLevel(e.target.checked ? "EDIT" : workspaceGrant ? "VIEW" : null)}
                      className="accent-accent"
                    />
                  </label>
                </div>
                <p className="text-[11px] text-text-muted mt-1.5 flex items-center gap-1">
                  <Lock size={11} /> Otherwise only the owner ({whiteboard.ownerId === whiteboard.workspaceId ? "you" : "creator"}) and explicit grantees can access this {KIND_LABELS[whiteboard.kind]}.
                </p>

                {/* Specific grants */}
                <div className="text-xs font-semibold text-text-muted uppercase tracking-wide mt-4 mb-2">Specific people & teams</div>

                {/* Picker — search workspace members + teams, choose level, click to add */}
                {canEdit && (
                  <div className="mb-2">
                    <div className="flex items-center gap-2 mb-1.5">
                      <input
                        type="text"
                        value={pickerQuery}
                        onChange={(e) => setPickerQuery(e.target.value)}
                        placeholder="Search people or teams…"
                        className="flex-1 px-2 py-1.5 bg-surface-2 border border-border rounded text-xs text-text"
                      />
                      <select
                        value={pickerLevel}
                        onChange={(e) => setPickerLevel(e.target.value as WhiteboardPermLevel)}
                        className="px-2 py-1.5 bg-surface-2 border border-border rounded text-xs text-text"
                        aria-label="Access level"
                      >
                        <option value="VIEW">View</option>
                        <option value="EDIT">Edit</option>
                      </select>
                    </div>
                    {suggestions.length > 0 && (
                      <ul className="max-h-40 overflow-y-auto border border-border rounded">
                        {suggestions.map((s) => (
                          <li key={`${s.type}:${s.id}`}>
                            <button
                              type="button"
                              onClick={async () => {
                                await grantMutation.mutateAsync({
                                  subjectType: s.type as WhiteboardPermSubjectType,
                                  subjectId: s.id,
                                  level: pickerLevel,
                                });
                                setPickerQuery("");
                              }}
                              className="w-full flex items-center gap-2 px-3 py-1.5 text-xs hover:bg-surface-2 text-left"
                            >
                              {s.type === "USER" ? <UserPlus size={12} className="text-text-muted shrink-0" /> : <Users size={12} className="text-text-muted shrink-0" />}
                              <span className="flex-1 min-w-0 truncate">
                                <span className="text-text">{s.label}</span>
                                <span className="text-text-muted ml-1.5 text-[10px]">{s.sub}</span>
                              </span>
                              <span className="text-[10px] uppercase tracking-wide text-text-muted">+ {pickerLevel}</span>
                            </button>
                          </li>
                        ))}
                      </ul>
                    )}
                    {pickerQuery && suggestions.length === 0 && (
                      <p className="text-[11px] text-text-muted px-1">
                        No matches in this workspace.
                      </p>
                    )}
                  </div>
                )}

                {/* Existing user/team grants */}
                {grants.filter((g) => g.subjectType !== "WORKSPACE").length === 0 ? (
                  <div className="text-[11px] text-text-muted px-3 py-2 bg-surface-2 border border-border rounded">
                    No individual grants yet. Pick a person or team above to share.
                  </div>
                ) : (
                  <ul className="space-y-1">
                    {grants
                      .filter((g) => g.subjectType !== "WORKSPACE")
                      .map((g) => {
                        const member = members.find((m) => m.userId === g.subjectId);
                        const team = teams.find((t) => t.id === g.subjectId);
                        const label =
                          g.subjectType === "USER"
                            ? personName(member?.user)
                            : g.subjectType === "TEAM"
                            ? team?.name ?? g.subjectId
                            : g.subjectId;
                        return (
                          <li key={g.id} className="flex items-center justify-between px-3 py-1.5 bg-surface-2 border border-border rounded text-xs">
                            <span className="flex items-center gap-2 text-text truncate min-w-0">
                              {g.subjectType === "USER" ? <UserPlus size={12} className="text-text-muted shrink-0" /> : <Users size={12} className="text-text-muted shrink-0" />}
                              <span className="truncate">{label}</span>
                            </span>
                            <span className="flex items-center gap-2 shrink-0">
                              <select
                                value={g.level}
                                disabled={!canEdit}
                                onChange={async (e) => {
                                  const newLevel = e.target.value as WhiteboardPermLevel;
                                  if (newLevel === g.level) return;
                                  // Revoke + grant for level change (no upsert endpoint).
                                  await revokeMutation.mutateAsync(g.id);
                                  await grantMutation.mutateAsync({
                                    subjectType: g.subjectType as WhiteboardPermSubjectType,
                                    subjectId: g.subjectId,
                                    level: newLevel,
                                  });
                                }}
                                className="bg-bg border border-border rounded text-[10px] px-1 py-0.5 text-text"
                              >
                                <option value="VIEW">View</option>
                                <option value="EDIT">Edit</option>
                              </select>
                              {canEdit && (
                                <button
                                  type="button"
                                  onClick={() => void revokeMutation.mutateAsync(g.id)}
                                  className="p-1 text-text-muted hover:text-danger rounded"
                                  aria-label="Revoke"
                                  title="Revoke"
                                >
                                  <Trash2 size={12} />
                                </button>
                              )}
                            </span>
                          </li>
                        );
                      })}
                  </ul>
                )}
              </section>
            )}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
