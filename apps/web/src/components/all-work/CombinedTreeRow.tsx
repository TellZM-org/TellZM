"use client";

import Link from "next/link";
import {
  ChevronDown,
  ChevronRight,
  ExternalLink,
  Circle,
  CheckCircle2,
  Clock,
} from "lucide-react";
import type { RowDescriptor, ProjectNode, SectionNode, SubSectionNode, TaskNode } from "@axon/shared-types";
import { useCompanySlug } from "../../hooks/useCompanySlug";

type TreeRowProps = {
  row: RowDescriptor;
  workspaceSlug: string;
  isCollapsed: boolean;
  onToggleCollapse: () => void;
  onClickTask: (taskId: string) => void;
};

const STATUS_ICONS: Record<string, { icon: typeof Circle; className: string }> = {
  todo: { icon: Circle, className: "text-text-muted" },
  in_progress: { icon: Clock, className: "text-info" },
  in_review: { icon: Clock, className: "text-warning" },
  done: { icon: CheckCircle2, className: "text-success" },
  completed: { icon: CheckCircle2, className: "text-success" },
};

const PRIORITY_COLORS: Record<string, string> = {
  URGENT: "bg-priority-urgent",
  HIGH: "bg-priority-high",
  MEDIUM: "bg-priority-medium",
  LOW: "bg-priority-low",
  NONE: "bg-priority-none",
};

export function CombinedTreeRow({
  row,
  workspaceSlug,
  isCollapsed,
  onToggleCollapse,
  onClickTask,
}: TreeRowProps) {
  const companySlug = useCompanySlug();
  const indent = row.depth * 20;

  if (row.kind === "project") return (
    <ProjectRow
      node={row.node}
      workspaceSlug={workspaceSlug}
      isCollapsed={isCollapsed}
      onToggleCollapse={onToggleCollapse}
      indent={indent}
    />
  );

  if (row.kind === "section") return (
    <SectionRow
      node={row.node}
      workspaceSlug={workspaceSlug}
      projectId={row.projectId}
      isCollapsed={isCollapsed}
      onToggleCollapse={onToggleCollapse}
      indent={indent}
    />
  );

  if (row.kind === "subSection") return (
    <SubSectionRow
      node={row.node}
      isCollapsed={isCollapsed}
      onToggleCollapse={onToggleCollapse}
      indent={indent}
    />
  );

  return <TaskRow node={row.node} onClick={() => onClickTask(row.node.id)} indent={indent} />;
}

function ProjectRow({
  node,
  workspaceSlug,
  isCollapsed,
  onToggleCollapse,
  indent,
}: {
  node: ProjectNode;
  workspaceSlug: string;
  isCollapsed: boolean;
  onToggleCollapse: () => void;
  indent: number;
}) {
  const companySlug = useCompanySlug();
  const pct = node.totalTasks > 0 ? Math.round((node.completedTasks / node.totalTasks) * 100) : 0;
  return (
    <div
      className="flex items-center gap-2 px-3 py-2 border-b border-border bg-surface hover:bg-surface-2/50 cursor-pointer"
      style={{ paddingLeft: indent + 12 }}
      onClick={onToggleCollapse}
    >
      <button className="text-text-muted shrink-0">
        {isCollapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
      </button>
      <div
        className="w-3 h-3 rounded shrink-0"
        style={{ backgroundColor: node.color ?? "var(--color-accent)" }}
      />
      <span className="text-sm font-medium text-text flex-1 truncate">{node.name}</span>
      {node.isProcessTemplate && (
        <span className="text-[9px] uppercase tracking-wide text-accent bg-accent/10 border border-accent/30 px-1.5 py-0.5 rounded">
          Process
        </span>
      )}
      <span className="text-xs text-text-muted tabular-nums">
        {node.totalTasks} task{node.totalTasks === 1 ? "" : "s"}
      </span>
      <div className="w-10 h-1.5 bg-surface-2 rounded-full overflow-hidden">
        <div className="h-full bg-success" style={{ width: `${pct}%` }} />
      </div>
      <span className="text-[10px] text-text-muted tabular-nums w-7 text-right">{pct}%</span>
      {/* Without an address the project is closed: only the assigned tasks in it are here. */}
      {node.slug !== "" && (
        <Link
          href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/projects/${node.slug}`}
          onClick={(e) => e.stopPropagation()}
          className="opacity-0 group-hover:opacity-100 text-text-muted hover:text-accent"
          title="Open project"
        >
          <ExternalLink size={12} />
        </Link>
      )}
    </div>
  );
}

function SectionRow({
  node,
  workspaceSlug,
  projectId,
  isCollapsed,
  onToggleCollapse,
  indent,
}: {
  node: SectionNode;
  workspaceSlug: string;
  projectId: string;
  isCollapsed: boolean;
  onToggleCollapse: () => void;
  indent: number;
}) {
  const companySlug = useCompanySlug();
  const pct = node.totalTasks > 0 ? Math.round((node.completedTasks / node.totalTasks) * 100) : 0;
  return (
    <div
      className="flex items-center gap-2 px-3 py-1.5 border-b border-border/50 hover:bg-surface-2/30 cursor-pointer group"
      style={{ paddingLeft: indent + 12 }}
      onClick={onToggleCollapse}
    >
      <button className="text-text-muted shrink-0">
        {isCollapsed ? <ChevronRight size={12} /> : <ChevronDown size={12} />}
      </button>
      {node.color && (
        <div className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: node.color }} />
      )}
      <span className="text-xs font-medium text-text-muted flex-1 truncate uppercase tracking-wide">
        {node.name}
      </span>
      <span className="text-[10px] text-text-muted tabular-nums">
        {node.totalTasks} · {pct}%
      </span>
      <Link
        href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/projects/${projectId}/list`}
        onClick={(e) => e.stopPropagation()}
        className="opacity-0 group-hover:opacity-100 text-text-muted hover:text-accent"
        title="View in project"
      >
        <ExternalLink size={11} />
      </Link>
    </div>
  );
}

function SubSectionRow({
  node,
  isCollapsed,
  onToggleCollapse,
  indent,
}: {
  node: SubSectionNode;
  isCollapsed: boolean;
  onToggleCollapse: () => void;
  indent: number;
}) {
  const pct = node.totalTasks > 0 ? Math.round((node.completedTasks / node.totalTasks) * 100) : 0;
  return (
    <div
      className="flex items-center gap-2 px-3 py-1 border-b border-border/30 hover:bg-surface-2/20 cursor-pointer"
      style={{ paddingLeft: indent + 12 }}
      onClick={onToggleCollapse}
    >
      <button className="text-text-muted shrink-0">
        {isCollapsed ? <ChevronRight size={10} /> : <ChevronDown size={10} />}
      </button>
      <span className="text-[11px] text-text-muted flex-1 truncate">{node.name}</span>
      <span className="text-[10px] text-text-muted tabular-nums">{node.totalTasks} · {pct}%</span>
    </div>
  );
}

function TaskRow({
  node,
  onClick,
  indent,
}: {
  node: TaskNode;
  onClick: () => void;
  indent: number;
}) {
  const si = STATUS_ICONS[node.status] ?? STATUS_ICONS["todo"]!;
  const StatusIcon = si.icon;
  return (
    <div
      className="flex items-center gap-2 px-3 py-1.5 border-b border-border/20 hover:bg-surface-2/30 cursor-pointer group"
      style={{ paddingLeft: indent + 12 }}
      onClick={onClick}
    >
      <StatusIcon size={14} className={si.className} />
      <span className="text-sm text-text flex-1 truncate">{node.title}</span>
      {node.assigneeName && (
        <span className="text-[10px] text-text-muted truncate max-w-[80px]">{node.assigneeName}</span>
      )}
      {node.priority && node.priority !== "NONE" && (
        <div className={`w-2 h-2 rounded-full ${PRIORITY_COLORS[node.priority] ?? ""}`} />
      )}
      {node.dueDate && (
        <span className="text-[10px] text-text-muted tabular-nums">
          {new Date(node.dueDate).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
        </span>
      )}
      <span className="text-[10px] text-text-muted truncate max-w-[100px] opacity-0 group-hover:opacity-100">
        {node.projectName}
      </span>
    </div>
  );
}
