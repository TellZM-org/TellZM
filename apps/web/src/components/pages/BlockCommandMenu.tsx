"use client";

import { useState, useMemo, useRef, useEffect } from "react";
import {
  Type, Heading, Quote, AlertCircle, List, ListOrdered, CheckSquare,
  Image, Video, FileIcon, Minus, ChevronDown, Columns,
  Table2, Code2, Calculator, ListTree, Database, Link2,
  MousePointerClick, ClipboardList, FileText, ListChecks,
  BarChart3, BookOpen, Shield, Milestone, Pen, GitBranch, LayoutGrid,
} from "lucide-react";

export type BlockTypeItem = {
  type: string;
  label: string;
  description: string;
  icon: React.ElementType;
  group: string;
};

/** Every block the slash menus offer (this menu and the page document editor's `SlashMenu`). */
export const BLOCK_ITEMS: BlockTypeItem[] = [
  { type: "paragraph", label: "Text", description: "Plain text block", icon: Type, group: "Basic" },
  { type: "heading", label: "Heading", description: "Section heading", icon: Heading, group: "Basic" },
  { type: "quote", label: "Quote", description: "Blockquote", icon: Quote, group: "Basic" },
  { type: "callout", label: "Callout", description: "Highlighted info box", icon: AlertCircle, group: "Basic" },
  { type: "divider", label: "Divider", description: "Horizontal separator", icon: Minus, group: "Basic" },
  { type: "bulletListItem", label: "Bullet List", description: "Unordered list", icon: List, group: "Lists" },
  { type: "numberedListItem", label: "Numbered List", description: "Ordered list", icon: ListOrdered, group: "Lists" },
  { type: "checkListItem", label: "Checklist", description: "To-do items with checkboxes", icon: CheckSquare, group: "Lists" },
  { type: "table", label: "Table", description: "Rows and columns of data", icon: Table2, group: "Layout" },
  { type: "columnList", label: "Columns", description: "Side-by-side layout", icon: Columns, group: "Layout" },
  { type: "toggle", label: "Toggle", description: "Expandable/collapsible section", icon: ChevronDown, group: "Layout" },
  { type: "embed", label: "Embed Data", description: "Live data table, project, or report", icon: Database, group: "Data" },
  { type: "form", label: "Form", description: "Collect submissions into a data table", icon: ClipboardList, group: "Data" },
  { type: "formula", label: "Formula", description: "Embed a saved Jinja formula output", icon: Calculator, group: "Data" },
  { type: "button", label: "Button", description: "Trigger actions on click", icon: MousePointerClick, group: "Data" },
  { type: "image", label: "Image", description: "Upload or paste an image", icon: Image, group: "Media" },
  { type: "video", label: "Video", description: "Embed a video", icon: Video, group: "Media" },
  { type: "file", label: "File", description: "Attach a file", icon: FileIcon, group: "Media" },
  { type: "bookmark", label: "Bookmark", description: "Link preview card", icon: Link2, group: "Media" },
  { type: "progress", label: "Progress", description: "Multi-phase progress tracker", icon: Milestone, group: "Data" },
  { type: "scorecard", label: "Scorecard", description: "Scoring grid with verdicts", icon: BarChart3, group: "Data" },
  { type: "guidance", label: "Guidance", description: "Recipe, notes, decision tree", icon: BookOpen, group: "Data" },
  { type: "gate", label: "Gate Check", description: "Mandatory requirements gate", icon: Shield, group: "Data" },
  { type: "codeBlock", label: "Code", description: "Syntax-highlighted code", icon: Code2, group: "Advanced" },
  { type: "equation", label: "Equation", description: "Math formula", icon: Calculator, group: "Advanced" },
  { type: "tableOfContents", label: "Table of Contents", description: "Auto-generated from headings", icon: ListTree, group: "Advanced" },
  { type: "pageMention", label: "Page Link", description: "Link to another page", icon: FileText, group: "Advanced" },
  { type: "taskMention", label: "Task Link", description: "Link to a task", icon: ListChecks, group: "Advanced" },
  { type: "whiteboard", label: "Whiteboard", description: "Excalidraw freeform canvas", icon: Pen, group: "Whiteboards" },
  { type: "whiteboard_embed", label: "Whiteboard Embed", description: "Embed an existing whiteboard", icon: LayoutGrid, group: "Whiteboards" },
  { type: "diagram_embed", label: "Diagram Embed", description: "Embed a diagram from the workspace library (view-only)", icon: GitBranch, group: "Diagrams" },
];

export const GROUPS = ["Basic", "Lists", "Layout", "Data", "Media", "Whiteboards", "Diagrams", "Advanced"];

type Props = {
  onSelect: (blockType: string) => void;
  onClose: () => void;
};

export function BlockCommandMenu({ onSelect, onClose }: Props) {
  const [search, setSearch] = useState("");
  const [selectedIdx, setSelectedIdx] = useState(0);
  const menuRef = useRef<HTMLDivElement>(null);

  const filtered = useMemo(() => {
    if (!search) return BLOCK_ITEMS;
    const q = search.toLowerCase();
    return BLOCK_ITEMS.filter(
      (i) => i.label.toLowerCase().includes(q) || i.description.toLowerCase().includes(q),
    );
  }, [search]);

  // Close on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) onClose();
    };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, [onClose]);

  // Keyboard navigation
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (e.key === "Escape") { onClose(); return; }
      if (e.key === "ArrowDown") { e.preventDefault(); setSelectedIdx((i) => Math.min(i + 1, filtered.length - 1)); }
      if (e.key === "ArrowUp") { e.preventDefault(); setSelectedIdx((i) => Math.max(i - 1, 0)); }
      if (e.key === "Enter" && filtered[selectedIdx]) { e.preventDefault(); onSelect(filtered[selectedIdx].type); }
    };
    document.addEventListener("keydown", handler);
    return () => document.removeEventListener("keydown", handler);
  }, [filtered, selectedIdx, onSelect, onClose]);

  useEffect(() => { setSelectedIdx(0); }, [search]);

  const groupedFiltered = useMemo(() => {
    const map = new Map<string, BlockTypeItem[]>();
    for (const item of filtered) {
      const existing = map.get(item.group) ?? [];
      existing.push(item);
      map.set(item.group, existing);
    }
    return map;
  }, [filtered]);

  let flatIdx = 0;

  return (
    <div ref={menuRef} className="absolute z-50 w-72 bg-surface border border-border rounded-lg shadow-lg overflow-hidden">
      <div className="p-2 border-b border-border">
        <input
          type="text"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          placeholder="Filter blocks..."
          className="w-full text-sm bg-surface-2 text-text outline-none px-2.5 py-1.5 rounded"
          autoFocus
        />
      </div>
      <div className="max-h-72 overflow-y-auto p-1">
        {filtered.length === 0 && (
          <p className="text-xs text-text-muted px-2 py-3 text-center">No blocks found</p>
        )}
        {GROUPS.map((group) => {
          const items = groupedFiltered.get(group);
          if (!items?.length) return null;
          return (
            <div key={group}>
              <p className="text-[10px] font-semibold uppercase tracking-wider text-text-muted px-2 pt-2 pb-1">
                {group}
              </p>
              {items.map((item) => {
                const idx = flatIdx++;
                return (
                  <button
                    key={item.type}
                    type="button"
                    onClick={() => onSelect(item.type)}
                    className={`flex items-center gap-3 w-full px-2 py-1.5 rounded text-left text-sm transition-colors ${
                      idx === selectedIdx ? "bg-accent/10 text-accent" : "text-text hover:bg-surface-2"
                    }`}
                  >
                    <item.icon size={16} className="flex-shrink-0 text-text-muted" />
                    <div className="min-w-0">
                      <span className="block text-sm">{item.label}</span>
                      <span className="block text-[11px] text-text-muted">{item.description}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
    </div>
  );
}
