"use client";

import { useMemo, useState } from "react";
import { ChevronRight, ChevronDown, FolderPlus, MoreHorizontal, Pencil, Trash2, Share2, UserCheck, Folder, Inbox } from "lucide-react";
import {
  useLibraryFolders,
  useCreateLibraryFolder,
  useUpdateLibraryFolder,
  useDeleteLibraryFolder,
  type FolderKind,
  type LibraryFolderDTO,
} from "../../hooks/useLibraryFolders";

type Props = {
  workspaceId: string;
  kind: FolderKind;
  selectedFolderId: string | null;
  onSelect: (folderId: string | null) => void;
  onShareFolder: (folder: LibraryFolderDTO) => void;
  /** 063 FR-016 — transferring a folder is offered where folders are managed,
   *  not from a settings screen. Its whole tree moves with it. */
  onTransferFolder: (folder: LibraryFolderDTO) => void;
};

type FolderNode = LibraryFolderDTO & { children: FolderNode[] };

function buildTree(folders: LibraryFolderDTO[]): FolderNode[] {
  const byId = new Map<string, FolderNode>();
  for (const f of folders) byId.set(f.id, { ...f, children: [] });
  const roots: FolderNode[] = [];
  for (const node of byId.values()) {
    if (node.parentId && byId.has(node.parentId)) {
      byId.get(node.parentId)!.children.push(node);
    } else {
      roots.push(node);
    }
  }
  const sortNodes = (list: FolderNode[]) => {
    list.sort((a, b) => a.name.localeCompare(b.name));
    for (const n of list) sortNodes(n.children);
  };
  sortNodes(roots);
  return roots;
}

export function LibraryFolderTree({ workspaceId, kind, selectedFolderId, onSelect, onShareFolder, onTransferFolder }: Props) {
  const { data: folders, isLoading } = useLibraryFolders(workspaceId, kind);
  const createMut = useCreateLibraryFolder(workspaceId, kind);
  const tree = useMemo(() => (folders ? buildTree(folders) : []), [folders]);

  const createRoot = async () => {
    const name = window.prompt(`New ${kind} folder name?`, "New folder");
    if (!name?.trim()) return;
    await createMut.mutateAsync({ name: name.trim(), parentId: null });
  };

  return (
    <aside className="w-56 shrink-0 border-r border-border bg-surface flex flex-col">
      <div className="px-3 py-2 flex items-center justify-between border-b border-border">
        <span className="text-[10px] uppercase tracking-wide text-text-muted font-medium">Folders</span>
        <button
          type="button"
          onClick={() => void createRoot()}
          title="New top-level folder"
          className="p-1 text-text-muted hover:text-accent rounded hover:bg-surface-2"
        >
          <FolderPlus size={12} />
        </button>
      </div>
      <div className="flex-1 overflow-y-auto py-1">
        <FolderRow
          icon={<Inbox size={12} />}
          label="All"
          depth={0}
          active={selectedFolderId === null}
          onClick={() => onSelect(null)}
        />
        {isLoading && (
          <div className="px-3 py-2 text-[10px] text-text-muted">Loading…</div>
        )}
        {tree.map((node) => (
          <TreeNode
            key={node.id}
            node={node}
            depth={0}
            workspaceId={workspaceId}
            kind={kind}
            selectedFolderId={selectedFolderId}
            onSelect={onSelect}
            onShareFolder={onShareFolder}
            onTransferFolder={onTransferFolder}
          />
        ))}
      </div>
    </aside>
  );
}

function TreeNode({
  node,
  depth,
  workspaceId,
  kind,
  selectedFolderId,
  onSelect,
  onShareFolder,
  onTransferFolder,
}: {
  node: FolderNode;
  depth: number;
  workspaceId: string;
  kind: FolderKind;
  selectedFolderId: string | null;
  onSelect: (id: string | null) => void;
  onShareFolder: (folder: LibraryFolderDTO) => void;
  onTransferFolder: (folder: LibraryFolderDTO) => void;
}) {
  const [expanded, setExpanded] = useState(true);
  const [menu, setMenu] = useState(false);
  const createMut = useCreateLibraryFolder(workspaceId, kind);
  const updateMut = useUpdateLibraryFolder(workspaceId, kind);
  const deleteMut = useDeleteLibraryFolder(workspaceId, kind);

  const hasChildren = node.children.length > 0;
  const isActive = selectedFolderId === node.id;

  const addSubfolder = async () => {
    setMenu(false);
    const name = window.prompt(`New subfolder under ${node.name}?`, "New folder");
    if (!name?.trim()) return;
    await createMut.mutateAsync({ name: name.trim(), parentId: node.id });
    setExpanded(true);
  };
  const rename = async () => {
    setMenu(false);
    const name = window.prompt(`Rename folder?`, node.name);
    if (!name?.trim() || name.trim() === node.name) return;
    await updateMut.mutateAsync({ folderId: node.id, patch: { name: name.trim() } });
  };
  const remove = async () => {
    setMenu(false);
    if (!window.confirm(`Delete folder "${node.name}"? Sub-folders stay in place and items move to library root.`)) return;
    await deleteMut.mutateAsync(node.id);
    if (selectedFolderId === node.id) onSelect(null);
  };

  return (
    <div className="select-none">
      <FolderRow
        icon={<Folder size={12} />}
        label={node.name}
        depth={depth}
        active={isActive}
        onClick={() => onSelect(node.id)}
        leading={
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setExpanded((v) => !v);
            }}
            className={`p-0.5 text-text-muted hover:text-text ${hasChildren ? "" : "opacity-30"}`}
          >
            {expanded ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
          </button>
        }
        trailing={
          <div className="relative">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setMenu((v) => !v);
              }}
              className="p-1 text-text-muted hover:text-text rounded hover:bg-surface-2 opacity-0 group-hover/folder-row:opacity-100"
            >
              <MoreHorizontal size={12} />
            </button>
            {menu && (
              <div
                className="absolute right-0 top-6 z-30 bg-surface border border-border rounded-md shadow-lg py-1 min-w-[160px]"
                onClick={(e) => e.stopPropagation()}
                onMouseLeave={() => setMenu(false)}
              >
                <MenuItem icon={<FolderPlus size={11} />} label="New subfolder" onClick={() => void addSubfolder()} />
                <MenuItem icon={<Pencil size={11} />} label="Rename" onClick={() => void rename()} />
                <MenuItem icon={<Share2 size={11} />} label="Share" onClick={() => { setMenu(false); onShareFolder(node); }} />
                <MenuItem icon={<UserCheck size={11} />} label="Transfer ownership" onClick={() => { setMenu(false); onTransferFolder(node); }} />
                <MenuItem icon={<Trash2 size={11} />} label="Delete" danger onClick={() => void remove()} />
              </div>
            )}
          </div>
        }
      />
      {expanded && hasChildren && (
        <div>
          {node.children.map((child) => (
            <TreeNode
              key={child.id}
              node={child}
              depth={depth + 1}
              workspaceId={workspaceId}
              kind={kind}
              selectedFolderId={selectedFolderId}
              onSelect={onSelect}
              onShareFolder={onShareFolder}
              onTransferFolder={onTransferFolder}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function FolderRow({
  icon,
  label,
  depth,
  active,
  onClick,
  leading,
  trailing,
}: {
  icon: React.ReactNode;
  label: string;
  depth: number;
  active: boolean;
  onClick: () => void;
  leading?: React.ReactNode;
  trailing?: React.ReactNode;
}) {
  return (
    <div
      onClick={onClick}
      className={`group/folder-row flex items-center gap-1 px-2 py-1 cursor-pointer ${
        active ? "bg-accent/10 text-accent" : "text-text hover:bg-surface-2"
      }`}
      style={{ paddingLeft: 8 + depth * 12 }}
    >
      {leading}
      <span className={`shrink-0 ${active ? "text-accent" : "text-text-muted"}`}>{icon}</span>
      <span className="flex-1 text-xs truncate">{label}</span>
      {trailing}
    </div>
  );
}

function MenuItem({
  icon,
  label,
  onClick,
  danger,
}: {
  icon: React.ReactNode;
  label: string;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`w-full flex items-center gap-2 px-2.5 py-1 text-xs ${
        danger ? "text-danger hover:bg-danger/10" : "text-text hover:bg-surface-2"
      }`}
    >
      {icon}
      {label}
    </button>
  );
}
