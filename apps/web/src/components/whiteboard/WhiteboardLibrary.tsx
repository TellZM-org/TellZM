"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { Plus, Search, FolderInput, Folder as FolderIcon, MoreHorizontal, Share2, UserCheck, X } from "lucide-react";
import type { TransferRootType, WhiteboardKind, WhiteboardLibraryQuery, WhiteboardSummary } from "@axon/shared-types";
import { useLibraryWhiteboards, useCreateLibraryWhiteboard } from "../../hooks/useWhiteboards";
import {
  useLibraryFolders,
  useMoveWhiteboardToFolder,
  type LibraryFolderDTO,
} from "../../hooks/useLibraryFolders";
import { WhiteboardThumbnail } from "./WhiteboardThumbnail";
import { LibraryFolderTree } from "./LibraryFolderTree";
import { LibraryFolderShareDialog } from "./LibraryFolderShareDialog";
import { WhiteboardShareDialog } from "./WhiteboardShareDialog";
import { useIsGuest } from "../../hooks/useWorkspace";
import { useCompanySlug } from "../../hooks/useCompanySlug";
import { TransferOwnershipDialog } from "./TransferOwnershipDialog";

type Props = { workspaceId: string; workspaceSlug: string; kind: WhiteboardKind };

const TITLES: Record<WhiteboardKind, string> = {
  whiteboard: "Whiteboards",
  diagram: "Diagrams",
};
const NEW_LABELS: Record<WhiteboardKind, string> = {
  whiteboard: "New whiteboard",
  diagram: "New diagram",
};
const DEFAULT_TITLES: Record<WhiteboardKind, string> = {
  whiteboard: "Untitled whiteboard",
  diagram: "Untitled diagram",
};

export function WhiteboardLibrary({ workspaceId, workspaceSlug, kind }: Props) {
  const companySlug = useCompanySlug();
  const router = useRouter();
  const isGuest = useIsGuest(workspaceId);
  const [filters, setFilters] = useState<WhiteboardLibraryQuery>({ location: "any", sort: "updated_desc", kind });
  const [selectedFolderId, setSelectedFolderId] = useState<string | null>(null);
  const [shareTarget, setShareTarget] = useState<LibraryFolderDTO | null>(null);
  const [shareItem, setShareItem] = useState<WhiteboardSummary | null>(null);

  const { data, isLoading } = useLibraryWhiteboards(workspaceId, filters);
  const createMutation = useCreateLibraryWhiteboard(workspaceId);
  const { data: folders } = useLibraryFolders(workspaceId, kind);
  // 063 FR-016 — reachable from the library, not only a settings screen.
  const [transferItem, setTransferItem] = useState<
    { id: string; title: string; ownerId?: string; kind: TransferRootType } | null
  >(null);
  const moveMutation = useMoveWhiteboardToFolder(workspaceId, kind);
  const [createOpen, setCreateOpen] = useState(false);
  const [createTitle, setCreateTitle] = useState("");

  const detailRoot = kind === "diagram" ? "diagrams" : "whiteboards";

  const folderById = useMemo(() => {
    const m = new Map<string, LibraryFolderDTO>();
    for (const f of folders ?? []) m.set(f.id, f);
    return m;
  }, [folders]);

  // Apply folder scope on top of the existing server-side filters. Library
  // location items only (page-anchored items live under their page, not a
  // folder).
  const items = useMemo(() => {
    const all = data?.items ?? [];
    if (selectedFolderId === null) return all;
    return all.filter((wb) => wb.location === "library" && wb.parentFolderId === selectedFolderId);
  }, [data, selectedFolderId]);

  const openCreateDialog = () => {
    setCreateTitle(DEFAULT_TITLES[kind]);
    setCreateOpen(true);
  };

  const onCreate = async () => {
    const title = createTitle.trim();
    if (!title) return;
    setCreateOpen(false);
    const result = await createMutation.mutateAsync({ title, kind });
    // If a folder is selected, drop the newly-created board there.
    if (selectedFolderId) {
      try {
        await moveMutation.mutateAsync({ whiteboardId: result.whiteboard.id, folderId: selectedFolderId });
      } catch {
        /* non-fatal — user can move manually */
      }
    }
    router.push(`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/${detailRoot}/${result.whiteboard.id}`);
  };

  const selectedFolder = selectedFolderId ? folderById.get(selectedFolderId) : null;

  return (
    <div className="flex h-full">
      <LibraryFolderTree
        workspaceId={workspaceId}
        kind={kind}
        selectedFolderId={selectedFolderId}
        onSelect={setSelectedFolderId}
        onShareFolder={(f) => setShareTarget(f)}
        onTransferFolder={(f) =>
          setTransferItem({
            id: f.id,
            title: f.name,
            ownerId: f.ownerId,
            // Folders DO live in two separate tables, so here the library's
            // kind decides which one — unlike boards above.
            kind: kind === "diagram" ? "diagram_folder" : "whiteboard_folder",
          })
        }
      />

      <div className="flex-1 overflow-y-auto p-6 space-y-4 min-w-0">
        <div className="flex items-center justify-between">
          <div className="min-w-0">
            <h1 className="text-xl font-semibold text-text truncate">
              {selectedFolder ? selectedFolder.name : TITLES[kind]}
            </h1>
            {selectedFolder && (
              <p className="text-xs text-text-muted mt-0.5">
                Items in this folder inherit its sharing settings.
              </p>
            )}
          </div>
          {!isGuest && (
            <button
              type="button"
              onClick={openCreateDialog}
              className="flex items-center gap-2 px-3 py-1.5 bg-accent text-white rounded-md hover:bg-accent-hover text-sm shrink-0"
            >
              <Plus size={14} /> {NEW_LABELS[kind]}
            </button>
          )}
        </div>

        <Dialog.Root open={createOpen} onOpenChange={setCreateOpen}>
          <Dialog.Portal>
            <Dialog.Overlay className="fixed inset-0 bg-black/60 z-40" />
            <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-full max-w-md -translate-x-1/2 -translate-y-1/2 rounded-lg border border-border bg-surface p-5 shadow-xl">
              <div className="flex items-center justify-between mb-4">
                <Dialog.Title className="text-base font-medium text-text">{NEW_LABELS[kind]}</Dialog.Title>
                <Dialog.Close asChild>
                  <button type="button" className="p-1 rounded hover:bg-surface-2" aria-label="Close">
                    <X size={16} />
                  </button>
                </Dialog.Close>
              </div>
              <label className="block text-sm text-text-muted mb-1" htmlFor="new-board-title">
                Name
              </label>
              <input
                id="new-board-title"
                type="text"
                value={createTitle}
                onChange={(e) => setCreateTitle(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void onCreate();
                }}
                className="w-full px-3 py-2 bg-surface-2 border border-border rounded-md text-sm text-text"
                autoFocus
              />
              <div className="mt-4 flex justify-end gap-2">
                <Dialog.Close asChild>
                  <button type="button" className="px-3 py-1.5 text-sm rounded-md border border-border text-text-muted hover:text-text hover:bg-surface-2">
                    Cancel
                  </button>
                </Dialog.Close>
                <button
                  type="button"
                  onClick={() => void onCreate()}
                  disabled={createMutation.isPending || createTitle.trim() === ""}
                  className="px-3 py-1.5 text-sm rounded-md bg-accent text-white hover:bg-accent-hover disabled:opacity-50"
                >
                  Create
                </button>
              </div>
            </Dialog.Content>
          </Dialog.Portal>
        </Dialog.Root>

        <div className="flex items-center gap-2">
          <div className="relative flex-1 max-w-md">
            <Search size={14} className="absolute left-2 top-2.5 text-text-muted" />
            <input
              type="text"
              placeholder="Search by title…"
              value={filters.q ?? ""}
              onChange={(e) => setFilters((f) => ({ ...f, q: e.target.value || undefined }))}
              className="w-full pl-8 pr-3 py-1.5 bg-surface-2 border border-border rounded-md text-sm text-text"
            />
          </div>
          {selectedFolderId === null && (
            <select
              value={filters.location ?? "any"}
              onChange={(e) => setFilters((f) => ({ ...f, location: e.target.value as WhiteboardLibraryQuery["location"] }))}
              className="px-2 py-1.5 bg-surface-2 border border-border rounded-md text-sm text-text"
            >
              <option value="any">All locations</option>
              <option value="page">Page-anchored</option>
              <option value="library">Library</option>
            </select>
          )}
          <select
            value={filters.sort ?? "updated_desc"}
            onChange={(e) => setFilters((f) => ({ ...f, sort: e.target.value as WhiteboardLibraryQuery["sort"] }))}
            className="px-2 py-1.5 bg-surface-2 border border-border rounded-md text-sm text-text"
          >
            <option value="updated_desc">Recently updated</option>
            <option value="created_desc">Recently created</option>
            <option value="title_asc">Title A→Z</option>
          </select>
        </div>

        {isLoading ? (
          <div className="text-sm text-text-muted">Loading library…</div>
        ) : items.length === 0 ? (
          <div className="text-sm text-text-muted text-center py-12">
            {selectedFolder
              ? `No items in this folder yet.`
              : `No ${kind === "diagram" ? "diagrams" : "whiteboards"} yet.${isGuest ? "" : ` Click "${NEW_LABELS[kind]}" to create one.`}`}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
            {items.map((wb) => (
              <LibraryCard
                key={wb.id}
                wb={wb}
                detailRoot={detailRoot}
                workspaceSlug={workspaceSlug}
                folders={folders ?? []}
                onMove={(folderId) =>
                  moveMutation.mutate({ whiteboardId: wb.id, folderId })
                }
                onShare={() => setShareItem(wb)}
                onTransfer={() =>
                  setTransferItem({
                    id: wb.id,
                    title: wb.title,
                    ownerId: wb.ownerId,
                    // Boards of BOTH kinds are rows in the same Whiteboard
                    // table, so the target kind is always "whiteboard".
                    kind: "whiteboard",
                  })
                }
                folderName={wb.parentFolderId ? folderById.get(wb.parentFolderId)?.name ?? null : null}
              />
            ))}
          </div>
        )}
      </div>

      {shareTarget && (
        <LibraryFolderShareDialog
          workspaceId={workspaceId}
          kind={kind === "diagram" ? "diagram" : "whiteboard"}
          folder={shareTarget}
          open={!!shareTarget}
          onClose={() => setShareTarget(null)}
        />
      )}

      {transferItem && (
        <TransferOwnershipDialog
          workspaceId={workspaceId}
          kind={transferItem.kind}
          id={transferItem.id}
          title={transferItem.title}
          currentOwnerId={transferItem.ownerId}
          onClose={() => setTransferItem(null)}
        />
      )}


      {shareItem && (
        <WhiteboardShareDialog
          whiteboard={{
            id: shareItem.id,
            workspaceId,
            kind: shareItem.kind,
            title: shareItem.title,
            homePageId: shareItem.homePageId,
            ownerId: shareItem.ownerId,
            callerAccess: shareItem.callerAccess,
          }}
          open={!!shareItem}
          onClose={() => setShareItem(null)}
        />
      )}
    </div>
  );
}

function LibraryCard({
  wb,
  detailRoot,
  workspaceSlug,
  folders,
  onMove,
  onShare,
  onTransfer,
  folderName,
}: {
  wb: WhiteboardSummary;
  detailRoot: string;
  workspaceSlug: string;
  folders: LibraryFolderDTO[];
  onMove: (folderId: string | null) => void;
  onShare: () => void;
  onTransfer: () => void;
  folderName: string | null;
}) {
  const companySlug = useCompanySlug();
  const prefix = companySlug ? `/${companySlug}` : "";
  const [menu, setMenu] = useState(false);
  const href =
    wb.location === "library"
      ? `${prefix}/${workspaceSlug}/${detailRoot}/${wb.id}`
      : wb.homePageId
      ? `${prefix}/${workspaceSlug}/pages/${wb.homePageId}`
      : `${prefix}/${workspaceSlug}/${detailRoot}/${wb.id}`;
  return (
    <div className="relative group bg-surface border border-border rounded-lg overflow-hidden hover:border-accent transition-colors">
      <Link href={href} className="block no-underline">
        <WhiteboardThumbnail url={wb.thumbnailUrl} kind={wb.kind} className="w-full h-40" />
        <div className="p-3">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0 flex-1">
              <div className="text-sm font-medium text-text truncate">{wb.title}</div>
              <div className="text-xs text-text-muted mt-0.5 flex items-center gap-1">
                {wb.location === "library" ? (
                  folderName ? (
                    <>
                      <FolderIcon size={10} /> {folderName}
                    </>
                  ) : (
                    "Library"
                  )
                ) : (
                  `Page: ${wb.homePageTitle ?? wb.homePageId}`
                )}
              </div>
            </div>
            <span
              className={`text-[10px] uppercase tracking-wide px-1.5 py-0.5 rounded ${
                wb.callerAccess === "EDIT" ? "bg-success/20 text-success" : "bg-surface-2 text-text-muted"
              }`}
            >
              {wb.callerAccess}
            </span>
          </div>
          <div className="text-xs text-text-muted mt-2">
            Updated {new Date(wb.updatedAt).toLocaleDateString()} · {wb.ownerName ?? "Unknown owner"}
          </div>
        </div>
      </Link>
      {wb.location === "library" && (
        <div className="absolute top-2 right-2">
          <button
            type="button"
            onClick={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setMenu((v) => !v);
            }}
            className="p-1 bg-surface/80 backdrop-blur border border-border rounded text-text-muted hover:text-accent opacity-0 group-hover:opacity-100"
          >
            <MoreHorizontal size={12} />
          </button>
          {menu && (
            <div
              className="absolute right-0 top-7 z-20 bg-surface border border-border rounded-md shadow-lg py-1 min-w-[200px] max-h-[260px] overflow-y-auto"
              onMouseLeave={() => setMenu(false)}
            >
              <button
                type="button"
                onClick={() => {
                  setMenu(false);
                  onShare();
                }}
                className="w-full flex items-center gap-1.5 px-2.5 py-1 text-xs text-text hover:bg-surface-2"
              >
                <Share2 size={11} /> Share…
              </button>
              <button
                type="button"
                onClick={() => {
                  setMenu(false);
                  onTransfer();
                }}
                className="w-full flex items-center gap-1.5 px-2.5 py-1 text-xs text-text hover:bg-surface-2"
              >
                <UserCheck size={11} /> Transfer ownership…
              </button>
              <div className="my-1 border-t border-border" />
              <div className="px-2.5 py-1 text-[10px] uppercase tracking-wide text-text-muted">Move to folder</div>
              <button
                type="button"
                onClick={() => {
                  setMenu(false);
                  onMove(null);
                }}
                className="w-full flex items-center gap-1.5 px-2.5 py-1 text-xs text-text hover:bg-surface-2"
              >
                <FolderInput size={11} /> Library root
              </button>
              {folders.length === 0 && (
                <div className="px-2.5 py-1 text-[10px] text-text-muted italic">No folders yet.</div>
              )}
              {folders.map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => {
                    setMenu(false);
                    onMove(f.id);
                  }}
                  disabled={f.id === wb.parentFolderId}
                  className="w-full flex items-center gap-1.5 px-2.5 py-1 text-xs text-text hover:bg-surface-2 disabled:opacity-40 disabled:cursor-default"
                >
                  <FolderIcon size={11} /> {f.name}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
