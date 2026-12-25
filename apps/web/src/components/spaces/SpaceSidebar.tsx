"use client";

import { useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ChevronLeft, ChevronRight, LayoutList, Pin, Activity, Users, Filter, Folder, FileText } from "lucide-react";
import type { SpaceDTO, SpaceContentTypeDTO } from "@axon/shared-types";

type Props = {
  space: SpaceDTO;
  contentTypeFilter: string | null;
  categoryFilter: string | null;
  onContentTypeFilter: (id: string | null) => void;
  onCategoryFilter: (id: string | null) => void;
};

export function SpaceSidebar({ space, contentTypeFilter, categoryFilter, onContentTypeFilter, onCategoryFilter }: Props) {
  const [collapsed, setCollapsed] = useState(false);
  const params = useParams<{ workspaceSlug: string; spaceId: string }>();
  const basePath = `/${params?.workspaceSlug}/spaces/${params?.spaceId}`;

  if (collapsed) {
    return (
      <div className="w-10 border-r border-border bg-surface flex flex-col items-center py-3 shrink-0">
        <button onClick={() => setCollapsed(false)} className="p-1 text-text-muted hover:text-text rounded">
          <ChevronRight size={14} />
        </button>
      </div>
    );
  }

  const contentTypes = space.contentTypes ?? [];
  const categories = space.categories ?? [];

  return (
    <div className="w-56 border-r border-border bg-surface flex flex-col shrink-0 overflow-y-auto">
      <div className="px-3 py-3 border-b border-border flex items-center justify-between">
        <div className="flex items-center gap-2 min-w-0">
          {space.color && <span className="w-2.5 h-2.5 rounded-full shrink-0" style={{ backgroundColor: space.color }} />}
          <span className="text-sm font-semibold text-text truncate">{space.name}</span>
        </div>
        <button onClick={() => setCollapsed(true)} className="p-1 text-text-muted hover:text-text rounded shrink-0">
          <ChevronLeft size={14} />
        </button>
      </div>

      <div className="p-2 space-y-1">
        <Link href={basePath} className="flex items-center gap-2 px-2 py-1.5 text-xs text-text hover:bg-surface-2 rounded no-underline">
          <LayoutList size={12} /> All Entries
        </Link>
        <Link href={`${basePath}/activity`} className="flex items-center gap-2 px-2 py-1.5 text-xs text-text-muted hover:bg-surface-2 rounded no-underline">
          <Activity size={12} /> Activity
        </Link>
        <Link href={`${basePath}/members`} className="flex items-center gap-2 px-2 py-1.5 text-xs text-text-muted hover:bg-surface-2 rounded no-underline">
          <Users size={12} /> Members
        </Link>
        <Link href={`${basePath}/projects`} className="flex items-center gap-2 px-2 py-1.5 text-xs text-text-muted hover:bg-surface-2 rounded no-underline">
          <Folder size={12} /> Projects
        </Link>
        <Link href={`${basePath}/pages`} className="flex items-center gap-2 px-2 py-1.5 text-xs text-text-muted hover:bg-surface-2 rounded no-underline">
          <FileText size={12} /> Pages
        </Link>
      </div>

      {contentTypes.length > 0 && (
        <div className="px-2 py-2 border-t border-border">
          <div className="text-[10px] uppercase tracking-wide text-text-muted font-medium px-2 mb-1">Types</div>
          <button onClick={() => onContentTypeFilter(null)} className={`w-full flex items-center gap-2 px-2 py-1 text-xs rounded ${!contentTypeFilter ? "bg-accent/10 text-accent" : "text-text-muted hover:bg-surface-2"}`}>
            All types
          </button>
          {contentTypes.map((ct: SpaceContentTypeDTO) => (
            <button key={ct.id} onClick={() => onContentTypeFilter(ct.id)} className={`w-full flex items-center gap-2 px-2 py-1 text-xs rounded ${contentTypeFilter === ct.id ? "bg-accent/10 text-accent" : "text-text-muted hover:bg-surface-2"}`}>
              {ct.color && <span className="w-2 h-2 rounded-full" style={{ backgroundColor: ct.color }} />}
              {ct.name}
            </button>
          ))}
        </div>
      )}

      {categories.length > 0 && (
        <div className="px-2 py-2 border-t border-border">
          <div className="text-[10px] uppercase tracking-wide text-text-muted font-medium px-2 mb-1">Categories</div>
          <button onClick={() => onCategoryFilter(null)} className={`w-full flex items-center gap-2 px-2 py-1 text-xs rounded ${!categoryFilter ? "bg-accent/10 text-accent" : "text-text-muted hover:bg-surface-2"}`}>
            All categories
          </button>
          {categories.map((cat) => (
            <button key={cat.id} onClick={() => onCategoryFilter(cat.id)} className={`w-full flex items-center gap-2 px-2 py-1 text-xs rounded ${categoryFilter === cat.id ? "bg-accent/10 text-accent" : "text-text-muted hover:bg-surface-2"}`}>
              {cat.color && <span className="w-2 h-2 rounded-full" style={{ backgroundColor: cat.color }} />}
              {cat.name}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
