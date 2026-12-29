"use client";

import { useState, useCallback, useRef, useEffect } from "react";
import { useRouter } from "next/navigation";
import {
  Share2, History, MoreHorizontal, Copy, FolderInput, Trash2,
  Download, ChevronRight, Globe, Lock, Archive, Users, Shield, X, Settings,
} from "lucide-react";
import { personName } from "../../lib/person-name";
import { useUpdatePage, useDeletePage, useDuplicatePage, useMovePage, usePages, usePagePermissions, useGrantPermission, useRevokePermission } from "../../hooks/usePages";
import { useIsGuest, useMe, useWorkspaceBySlug, useWorkspaceMembers } from "../../hooks/useWorkspace";
import { EntitySettingsDialog } from "../ui/EntitySettingsDialog";
import { AssignedToCard } from "../assignments/AssignedToCard";
import { useDebounce } from "../../hooks/useDebounce";
import { PagePlaces } from "./PagePlaces";
import { PageSubscribeButton } from "./PageSubscribeButton";
import { PageExportMenu as ExportMenu } from "./PageExportMenu";
import { useVersionsStore } from "../../stores/versions.store";
import type { PageDTO } from "@axon/shared-types";
import { SaveStatus } from "./doc/SaveStatus";
import type { SaveState } from "./doc/SaveStatus";
import type { LivePeer } from "./doc/PageLiveProvider";
import { PagePresence } from "./doc/PagePresence";
import { useCompanySlug } from "../../hooks/useCompanySlug";
import { product } from "@edition/product";

type Props = {
  page: PageDTO;
  workspaceSlug: string;
  breadcrumbs?: { label: string; href?: string }[];
  readOnly?: boolean;
  /** The editor's save status (spec 079): saving is automatic, so there is no Edit button. */
  saveState?: SaveState;
  /** Who else has the page open live (spec 079 T043). */
  peers?: LivePeer[];
};

const STATUS_OPTIONS = [
  { value: "draft", label: "Draft", icon: Lock, color: "text-text-muted" },
  { value: "published", label: "Published", icon: Globe, color: "text-success" },
  { value: "archived", label: "Archived", icon: Archive, color: "text-warning" },
];

const PERMISSION_LEVELS = [
  { value: "view", label: "Can view" },
  { value: "comment", label: "Can comment" },
  { value: "edit", label: "Can edit" },
  { value: "full", label: "Full access" },
];

/** The address stands there only for people who may see it. */
function withAddress(user: { name: string | null; email: string }): string {
  return user.name?.trim() && user.email ? `${user.name.trim()} (${user.email})` : personName(user);
}

export function PageHeader({ page, workspaceSlug, breadcrumbs = [], readOnly, saveState, peers }: Props) {
  const router = useRouter();
  const companySlug = useCompanySlug();
  // A new page is stored as "Untitled": shown as the placeholder, or typing would add to the word.
  const [title, setTitle] = useState(page.title === "Untitled" ? "" : page.title);
  const [icon, setIcon] = useState(page.icon ?? "");
  const [showIconInput, setShowIconInput] = useState(false);
  const [showMenu, setShowMenu] = useState(false);
  const [showStatusMenu, setShowStatusMenu] = useState(false);
  const [showSharePanel, setShowSharePanel] = useState(false);
  const [shareQuery, setShareQuery] = useState("");
  const [shareUserId, setShareUserId] = useState<string | null>(null);
  const [shareLevel, setShareLevel] = useState("view");
  const menuRef = useRef<HTMLDivElement>(null);
  const statusRef = useRef<HTMLDivElement>(null);
  const [showSettings, setShowSettings] = useState(false);
  const { data: workspace } = useWorkspaceBySlug(workspaceSlug);
  const { data: workspaceMembers = [] } = useWorkspaceMembers(page.workspaceId);
  const { data: me } = useMe();

  const updatePage = useUpdatePage(page.id);
  const deletePage = useDeletePage(page.workspaceId);
  const duplicatePage = useDuplicatePage(page.id);
  const isGuest = useIsGuest(page.workspaceId);
  const movePage = useMovePage(page.id);
  const openVersions = useVersionsStore((s) => s.open);
  const { data: permissions = [] } = usePagePermissions(showSharePanel ? page.id : undefined);
  const grantPermission = useGrantPermission(page.id);
  const revokePermission = useRevokePermission(page.id);

  // "Move to..." picker state. Loads the workspace's full page list lazily —
  // only when the panel is opened, since most users won't move on every visit.
  const [showMovePanel, setShowMovePanel] = useState(false);
  const [moveSearch, setMoveSearch] = useState("");
  const { data: allPages = [] } = usePages(showMovePanel ? page.workspaceId : undefined);

  // Disallow moving a page under itself or any of its descendants.
  const disallowedIds = useState(() => new Set<string>())[0];
  if (showMovePanel) {
    disallowedIds.clear();
    disallowedIds.add(page.id);
    let frontier = [page.id];
    while (frontier.length > 0) {
      const next: string[] = [];
      for (const child of allPages) {
        if (child.parentPageId && frontier.includes(child.parentPageId) && !disallowedIds.has(child.id)) {
          disallowedIds.add(child.id);
          next.push(child.id);
        }
      }
      frontier = next;
    }
  }
  const moveCandidates = (allPages as PageDTO[])
    .filter((p) => !disallowedIds.has(p.id))
    .filter((p) =>
      moveSearch.trim() === ""
        ? true
        : p.title.toLowerCase().includes(moveSearch.trim().toLowerCase()),
    )
    .slice(0, 50);

  const currentStatus = STATUS_OPTIONS.find(s => s.value === page.status) ?? STATUS_OPTIONS[0]!;

  const debouncedUpdateTitle = useDebounce((val: string) => {
    updatePage.mutate({ title: val });
  }, 2000);

  const handleTitleChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setTitle(e.target.value);
      debouncedUpdateTitle(e.target.value);
    },
    [debouncedUpdateTitle],
  );

  const handleIconChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setIcon(e.target.value);
      updatePage.mutate({ icon: e.target.value || null });
    },
    [updatePage],
  );

  const handleStatusChange = useCallback((status: string) => {
    updatePage.mutate({ status: status as "draft" | "published" | "archived" });
    setShowStatusMenu(false);
  }, [updatePage]);

  const handleDelete = useCallback(() => {
    if (confirm("Delete this page?")) {
      deletePage.mutate(page.id, {
        onSuccess: () => {
          router.push(`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/pages`);
        },
      });
    }
    setShowMenu(false);
  }, [companySlug, deletePage, page.id, router, workspaceSlug]);

  const handleDuplicate = useCallback(() => {
    duplicatePage.mutate();
    setShowMenu(false);
  }, [duplicatePage]);

  const handleOpenMove = useCallback(() => {
    setMoveSearch("");
    setShowMovePanel(true);
    setShowMenu(false);
  }, []);

  const handleMoveTo = useCallback(
    (targetParentId: string | null) => {
      // Server move endpoint is stricter than PATCH — also resequences sortOrder.
      movePage.mutate(
        { parentPageId: targetParentId },
        {
          onSuccess: () => {
            setShowMovePanel(false);
          },
        },
      );
    },
    [movePage],
  );

  const shareCandidates = workspaceMembers
    .filter((m) => m.isActive !== false)
    .filter((m) => m.userId !== page.ownerId && m.userId !== me?.id)
    .filter((m) => {
      const q = shareQuery.trim().toLowerCase();
      if (!q) return true;
      const name = (m.user.name ?? "").toLowerCase();
      const email = m.user.email.toLowerCase();
      return name.includes(q) || email.includes(q);
    })
    .slice(0, 8);

  const handleGrantPermission = useCallback(() => {
    if (!shareUserId) return;
    grantPermission.mutate(
      {
        subjectType: "user" as const,
        subjectId: shareUserId,
        level: shareLevel as "view" | "comment" | "edit" | "full",
      },
      {
        onSuccess: () => {
          setShareQuery("");
          setShareUserId(null);
        },
      },
    );
  }, [grantPermission, shareUserId, shareLevel]);

  const memberLabel = useCallback(
    (userId: string) => {
      const m = workspaceMembers.find((row) => row.userId === userId);
      if (!m) return userId;
      return withAddress(m.user);
    },
    [workspaceMembers],
  );

  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (statusRef.current && !statusRef.current.contains(e.target as Node)) setShowStatusMenu(false);
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setShowMenu(false);
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const permList = permissions as { id: string; subjectType: string; subjectId: string; level: string }[];

  return (
    <div>
      {page.coverImageUrl && (
        <div className="relative group h-48 w-full overflow-hidden">
          <img src={page.coverImageUrl} alt="Cover" className="w-full h-full object-cover" />
          <div className="absolute bottom-2 right-2 opacity-0 group-hover:opacity-100 transition-opacity">
            <button type="button" onClick={() => updatePage.mutate({ coverImageUrl: null })} className="px-2 py-1 text-xs bg-bg/80 text-text rounded hover:bg-bg">Remove</button>
          </div>
        </div>
      )}

      <div className="w-full px-6 pt-6 pb-4">
        {breadcrumbs.length > 0 && (
          <nav className="flex items-center gap-1 text-xs text-text-muted mb-3">
            {breadcrumbs.map((bc, i) => (
              <span key={i} className="flex items-center gap-1">
                {i > 0 && <ChevronRight size={12} />}
                <span className="hover:text-text cursor-pointer">{bc.label}</span>
              </span>
            ))}
          </nav>
        )}

        <div className="flex items-start gap-3 mb-4">
          {readOnly ? (
            <span className="text-3xl mt-0.5">{icon || "📄"}</span>
          ) : (
            <button type="button" onClick={() => setShowIconInput(!showIconInput)} className="text-3xl mt-0.5 hover:opacity-70 transition-opacity" title="Change icon">
              {icon || "📄"}
            </button>
          )}
          {readOnly ? (
            <h1 className="flex-1 text-3xl font-bold text-text">{title || "Untitled"}</h1>
          ) : (
            <input type="text" value={title} onChange={handleTitleChange} placeholder="Untitled" className="flex-1 text-3xl font-bold bg-transparent text-text outline-none placeholder:text-text-muted/30" />
          )}
        </div>

        {!readOnly && showIconInput && (
          <div className="mb-3 ml-12">
            <input type="text" value={icon} onChange={handleIconChange} placeholder="Paste emoji..." maxLength={4} className="text-sm bg-surface-2 text-text outline-none px-2.5 py-1.5 rounded border border-border w-24" autoFocus onBlur={() => setShowIconInput(false)} />
          </div>
        )}

        <div className="flex items-center gap-2 text-text-muted">
          {page.ownerName && <span className="text-xs">by {page.ownerName}</span>}

          <div className="flex-1" />

          {/* Status dropdown */}
          <div className="relative" ref={statusRef}>
            <button
              type="button"
              onClick={() => setShowStatusMenu(!showStatusMenu)}
              className={`flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full border border-border hover:border-accent/50 transition-colors ${currentStatus.color}`}
            >
              <currentStatus.icon size={12} />
              {currentStatus.label}
            </button>
            {showStatusMenu && (
              <div className="absolute right-0 mt-1 w-40 bg-surface border border-border rounded-lg shadow-lg z-50 py-1">
                {STATUS_OPTIONS.map(opt => (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() => handleStatusChange(opt.value)}
                    className={`flex items-center gap-2 w-full px-3 py-1.5 text-sm hover:bg-surface-2 transition-colors ${page.status === opt.value ? "text-accent" : "text-text"}`}
                  >
                    <opt.icon size={14} className={opt.color} />
                    {opt.label}
                    {page.status === opt.value && <span className="ml-auto text-accent text-xs">current</span>}
                  </button>
                ))}
              </div>
            )}
          </div>

          {peers !== undefined && <PagePresence peers={peers} />}

          <PageSubscribeButton pageId={page.id} />

          {saveState !== undefined && (
            <span className="text-xs text-text-muted px-1">
              <SaveStatus state={saveState} />
            </span>
          )}

          <button type="button" onClick={() => setShowSharePanel(!showSharePanel)} className="flex items-center gap-1 px-2.5 py-1 text-xs rounded-md border border-border hover:border-accent/50 hover:bg-surface-2 transition-colors" title="Share & Permissions">
            <Share2 size={13} />
            Share
          </button>

          <button
            type="button"
            onClick={() => openVersions("PAGE", page.id)}
            title="Version history"
            aria-label="Open version history"
            className="p-1.5 rounded text-text-muted hover:text-text hover:bg-surface-2 transition-colors"
          >
            <History size={15} />
          </button>

          <ExportMenu pageId={page.id} pageTitle={page.title ?? "page"} />

          <div className="relative">
            <button type="button" onClick={() => setShowMenu(!showMenu)} className="p-1.5 rounded hover:bg-surface-2 transition-colors"><MoreHorizontal size={15} /></button>
            {showMenu && (
              <div ref={menuRef} className="absolute right-0 mt-1 w-44 bg-surface border border-border rounded-lg shadow-lg z-50 py-1">
                {!isGuest && (
                  <button type="button" onClick={handleDuplicate} className="flex items-center gap-2 w-full px-3 py-1.5 text-sm text-text hover:bg-surface-2"><Copy size={14} />Duplicate</button>
                )}
                <button type="button" className="flex items-center gap-2 w-full px-3 py-1.5 text-sm text-text hover:bg-surface-2" onClick={handleOpenMove}><FolderInput size={14} />Move to...</button>
                {product.severalCompanies ? (
                  <button type="button" className="flex items-center gap-2 w-full px-3 py-1.5 text-sm text-text hover:bg-surface-2" onClick={() => { setShowMenu(false); setShowSettings(true); }}><Settings size={14} />Settings…</button>
                ) : null}
                <div className="border-t border-border my-1" />
                <button type="button" onClick={handleDelete} className="flex items-center gap-2 w-full px-3 py-1.5 text-sm text-danger hover:bg-danger/10"><Trash2 size={14} />Delete</button>
              </div>
            )}
          </div>
        </div>

        <PagePlaces page={page} workspaceSlug={workspaceSlug} readOnly={readOnly === true} isGuest={isGuest} />

        {/* Move-to picker */}
        {showMovePanel && (
          <div className="mt-4 border border-border rounded-xl bg-surface p-4">
            <div className="flex items-center justify-between mb-3">
              <div className="flex items-center gap-2">
                <FolderInput size={16} className="text-accent" />
                <h3 className="text-sm font-semibold text-text">Move page</h3>
              </div>
              <button
                type="button"
                onClick={() => setShowMovePanel(false)}
                className="p-1 rounded hover:bg-surface-2 text-text-muted"
              >
                <X size={14} />
              </button>
            </div>
            <p className="text-xs text-text-muted mb-3">
              Pick a new parent page, or send this page to the top level. Self and descendants are
              hidden to keep the tree consistent. Below another page, it goes into the project of that page.
            </p>
            <input
              type="text"
              value={moveSearch}
              onChange={(e) => setMoveSearch(e.target.value)}
              placeholder="Search pages…"
              className="w-full mb-2 text-sm bg-bg border border-border rounded-lg px-3 py-2 text-text placeholder:text-text-muted focus:outline-none focus:border-accent"
            />
            <div className="max-h-72 overflow-y-auto space-y-0.5">
              <button
                type="button"
                onClick={() => handleMoveTo(null)}
                disabled={movePage.isPending || page.parentPageId === null}
                className="w-full flex items-center gap-2 px-3 py-1.5 text-sm rounded text-text hover:bg-surface-2 disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <FolderInput size={13} className="text-text-muted" />
                <span className="flex-1 text-left">Top level (no parent)</span>
                {page.parentPageId === null && (
                  <span className="text-[10px] text-text-muted">current</span>
                )}
              </button>
              <div className="border-t border-border my-1" />
              {moveCandidates.length === 0 ? (
                <p className="text-xs italic text-text-muted px-2 py-2">
                  No matching pages.
                </p>
              ) : (
                moveCandidates.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => handleMoveTo(p.id)}
                    disabled={movePage.isPending || page.parentPageId === p.id}
                    className="w-full flex items-center gap-2 px-3 py-1.5 text-sm rounded text-text hover:bg-surface-2 disabled:opacity-40 disabled:cursor-not-allowed"
                  >
                    {p.icon ? (
                      <span className="text-xs leading-none">{p.icon}</span>
                    ) : (
                      <ChevronRight size={12} className="text-text-muted" />
                    )}
                    <span className="flex-1 text-left truncate">{p.title || "Untitled"}</span>
                    {page.parentPageId === p.id && (
                      <span className="text-[10px] text-text-muted">current</span>
                    )}
                  </button>
                ))
              )}
            </div>
            {movePage.isError && (
              <p className="text-xs text-danger mt-2">
                {(movePage.error as Error | null)?.message ?? "Move failed"}
              </p>
            )}
          </div>
        )}

        {/* Share & Permissions Panel */}
        {showSharePanel && (
          <div className="mt-4 border border-border rounded-xl bg-surface p-4">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <Shield size={16} className="text-accent" />
                <h3 className="text-sm font-semibold text-text">Share & Permissions</h3>
              </div>
              <button type="button" onClick={() => setShowSharePanel(false)} className="p-1 rounded hover:bg-surface-2 text-text-muted"><X size={14} /></button>
            </div>

            {/* Add permission */}
            <div className="flex flex-col gap-2 mb-4">
              <div className="flex items-center gap-2">
                <input
                  type="text"
                  value={shareQuery}
                  onChange={(e) => {
                    setShareQuery(e.target.value);
                    setShareUserId(null);
                  }}
                  placeholder="Search members by name or email…"
                  className="flex-1 text-sm bg-bg border border-border rounded-lg px-3 py-2 text-text placeholder:text-text-muted focus:outline-none focus:border-accent"
                />
                <select
                  value={shareLevel}
                  onChange={(e) => setShareLevel(e.target.value)}
                  className="text-sm bg-bg border border-border rounded-lg px-3 py-2 text-text focus:outline-none focus:border-accent"
                >
                  {PERMISSION_LEVELS.map((l) => (
                    <option key={l.value} value={l.value}>
                      {l.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={handleGrantPermission}
                  disabled={!shareUserId || grantPermission.isPending}
                  className="px-3 py-2 text-sm bg-accent text-white rounded-lg hover:bg-accent-hover disabled:opacity-50"
                >
                  Add
                </button>
              </div>
              {shareQuery.trim() && (
                <div className="border border-border rounded-lg bg-bg max-h-40 overflow-y-auto">
                  {shareCandidates.length === 0 ? (
                    <p className="text-xs text-text-muted px-3 py-2">No matching members.</p>
                  ) : (
                    shareCandidates.map((m) => (
                      <button
                        key={m.userId}
                        type="button"
                        onClick={() => {
                          setShareUserId(m.userId);
                          setShareQuery(withAddress(m.user));
                        }}
                        className={`w-full text-left px-3 py-2 text-sm hover:bg-surface-2 ${
                          shareUserId === m.userId ? "bg-surface-2 text-accent" : "text-text"
                        }`}
                      >
                        <span className="block truncate">{personName(m.user)}</span>
                        {m.user.name && m.user.email && (
                          <span className="block text-xs text-text-muted truncate">{m.user.email}</span>
                        )}
                      </button>
                    ))
                  )}
                </div>
              )}
            </div>

            {/* Current permissions */}
            <div className="space-y-2">
              {/* Owner */}
              <div className="flex items-center gap-3 px-3 py-2 bg-surface-2 rounded-lg">
                <Users size={14} className="text-text-muted" />
                <span className="text-sm text-text flex-1">{page.ownerName ?? "Owner"}</span>
                <span className="text-xs text-text-muted bg-bg px-2 py-0.5 rounded-full">Owner</span>
              </div>

              {permList.map(perm => (
                <div key={perm.id} className="flex items-center gap-3 px-3 py-2 bg-surface-2 rounded-lg">
                  <Users size={14} className="text-text-muted" />
                  <span className="text-sm text-text flex-1 truncate">
                    {perm.subjectType === "user" ? memberLabel(perm.subjectId) : perm.subjectId}
                  </span>
                  <span className="text-xs text-text-muted capitalize">{perm.subjectType}</span>
                  <span className="text-xs bg-bg px-2 py-0.5 rounded-full capitalize">{perm.level}</span>
                  <button type="button" onClick={() => revokePermission.mutate(perm.id)} className="p-0.5 text-text-muted hover:text-danger rounded">
                    <X size={12} />
                  </button>
                </div>
              ))}

              {permList.length === 0 && (
                <p className="text-xs text-text-muted text-center py-3">
                  Not shared with anybody in particular.
                </p>
              )}
            </div>

            <div className="mt-3 pt-3 border-t border-border">
              <p className="text-[11px] text-text-muted">
                Every member of this workspace can <strong>view</strong> this page, also while it is a draft. Share it here to let
                somebody comment or edit. The owner of the page and the workspace&apos;s admins can always edit it.
                <strong> Archived</strong> pages are hidden from navigation.
              </p>
            </div>
          </div>
        )}
      </div>

      <EntitySettingsDialog
        title={`Page settings — ${page.title ?? "Untitled"}`}
        open={showSettings}
        onOpenChange={setShowSettings}
      >
        <AssignedToCard
          workspaceCompanyId={workspace?.companyId ?? null}
          value={page.assignedToCompanyId ?? null}
          onSave={async (next) => {
            await updatePage.mutateAsync({ assignedToCompanyId: next });
          }}
        />
      </EntitySettingsDialog>
    </div>
  );
}
