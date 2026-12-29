"use client";

import { useState, useMemo, useRef, useEffect, useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import {
  LayoutGrid,
  ChevronDown,
  ChevronRight,
  CheckSquare,
  Folder,
  Users,
  Calendar,
  Tag,
  Layers,
  Search,
  X,
  ListChecks,
} from "lucide-react";
import { personName } from "../../lib/person-name";
import { useAllWork } from "../../hooks/useAllWork";
import { useBuckets } from "../../hooks/useBuckets";
import { useGtd } from "../../hooks/useGtd";
import { useMe, useWorkspaceMembers } from "../../hooks/useWorkspace";
import { api, errorText } from "../../lib/api-client";
import type { TaskNode, ProjectNode } from "@axon/shared-types";
import { taskPath } from "@axon/shared-types";
import { useCompanySlug } from "../../hooks/useCompanySlug";
import { useToast } from "../ui/Toast";
import { useWorkRights, type TaskOwners } from "../../hooks/useWorkRights";
import { useNoProjectsText } from "../access/NoProjects";

// ─── Types ──────────────────────────────────────────────────

type GroupBy = "buckets" | "projects" | "sections" | "teams" | "thisWeek" | "thisMonth";
type DataSource = "all" | "tasks" | "projects" | "gtd" | "sections";
type DateRange = "all" | "today" | "thisWeek" | "thisMonth" | "next2Weeks" | "next30Days";

type Panel = {
  id: string;
  title: string;
  color: string | null;
  items: FlatItem[];
};

type FlatItem = {
  id: string;
  title: string;
  status: string;
  priority: string;
  dueDate: string | null;
  assigneeName: string | null;
  assigneeAvatarUrl: string | null;
  projectName: string;
  projectSlug: string;
  source: "task" | "project" | "gtd" | "section";
  bucketId?: string | null;
  /** Of a task: whose it is. */
  owners?: TaskOwners;
};

type Props = {
  workspaceId: string;
  workspaceSlug: string;
};

// ─── Constants ──────────────────────────────────────────────

const GROUP_OPTIONS: Array<{ value: GroupBy; label: string; icon: typeof Tag }> = [
  { value: "buckets", label: "Buckets", icon: Tag },
  { value: "projects", label: "Projects", icon: Folder },
  { value: "sections", label: "Sections", icon: Layers },
  { value: "thisWeek", label: "This Week", icon: Calendar },
  { value: "thisMonth", label: "This Month", icon: Calendar },
  { value: "teams", label: "Teams", icon: Users },
];

const SOURCE_OPTIONS: Array<{ value: DataSource; label: string }> = [
  { value: "all", label: "All" },
  { value: "tasks", label: "Tasks" },
  { value: "projects", label: "Projects" },
  { value: "gtd", label: "GTD" },
  { value: "sections", label: "Sections" },
];

const DATE_RANGE_OPTIONS: Array<{ value: DateRange; label: string }> = [
  { value: "all", label: "All time" },
  { value: "today", label: "Today" },
  { value: "thisWeek", label: "This week" },
  { value: "next2Weeks", label: "Next 2 weeks" },
  { value: "next30Days", label: "Next 30 days" },
  { value: "thisMonth", label: "This month" },
];

const PRIORITY_DOT: Record<string, string> = {
  URGENT: "bg-priority-urgent", HIGH: "bg-priority-high",
  MEDIUM: "bg-priority-medium", LOW: "bg-priority-low", NONE: "bg-priority-none",
};

const SOURCE_ICON: Record<string, typeof CheckSquare> = {
  task: CheckSquare, project: Folder, gtd: ListChecks, section: Layers,
};

const DONE = new Set(["done", "completed"]);

// ─── Helpers ────────────────────────────────────────────────

function flattenTasks(projects: ProjectNode[]): Array<TaskNode & { projectSlug: string }> {
  const tasks: Array<TaskNode & { projectSlug: string }> = [];
  const seen = new Set<string>();
  for (const proj of projects) {
    const add = (t: TaskNode) => { if (!seen.has(t.id)) { seen.add(t.id); tasks.push({ ...t, projectSlug: proj.slug }); } };
    for (const t of proj.rootTasks ?? []) add(t);
    for (const s of proj.sections ?? []) {
      for (const t of s.tasks ?? []) add(t);
      for (const ss of s.subSections ?? []) { for (const t of ss.tasks ?? []) add(t); }
    }
  }
  return tasks;
}

function formatRelDate(d: string | null): string | null {
  if (!d) return null;
  const date = new Date(d);
  const diff = Math.ceil((date.getTime() - Date.now()) / 86400000);
  if (diff < 0) return `${Math.abs(diff)}d overdue`;
  if (diff === 0) return "Today";
  if (diff === 1) return "Tomorrow";
  if (diff <= 7) return `${diff}d`;
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function dateInRange(dueDate: string | null, range: DateRange): boolean {
  if (range === "all") return true;
  if (!dueDate) return false;
  const d = new Date(dueDate);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const todayEnd = new Date(today); todayEnd.setDate(todayEnd.getDate() + 1);
  switch (range) {
    case "today": return d >= today && d < todayEnd;
    case "thisWeek": { const end = new Date(today); end.setDate(end.getDate() + (7 - today.getDay())); return d >= today && d <= end; }
    case "next2Weeks": { const end = new Date(today); end.setDate(end.getDate() + 14); return d >= today && d <= end; }
    case "next30Days": { const end = new Date(today); end.setDate(end.getDate() + 30); return d >= today && d <= end; }
    case "thisMonth": { const end = new Date(now.getFullYear(), now.getMonth() + 1, 0); return d >= today && d <= end; }
    default: return true;
  }
}

// ─── Autocomplete dropdown ─────────────────────────────────

function AutocompleteSelect({ label, options, value, onChange, placeholder }: {
  label: string;
  options: Array<{ id: string; name: string; color?: string | null }>;
  value: string;
  onChange: (id: string) => void;
  placeholder: string;
}) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState("");
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handler = (e: MouseEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  const filtered = options.filter((o) => o.name.toLowerCase().includes(search.toLowerCase()));
  const selected = options.find((o) => o.id === value);

  return (
    <div className="relative" ref={ref}>
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1.5 px-2 py-1 text-xs bg-surface-2 border border-border rounded-md text-text hover:border-accent/50 transition-colors max-w-[160px]"
      >
        {selected?.color && <span className="w-2 h-2 rounded-sm flex-shrink-0" style={{ backgroundColor: selected.color }} />}
        <span className="truncate">{selected?.name ?? placeholder}</span>
        <ChevronDown size={10} className="text-text-muted flex-shrink-0" />
      </button>
      {open && (
        <div className="absolute top-full left-0 mt-1 z-50 w-52 bg-surface border border-border rounded-lg shadow-xl py-1">
          <div className="px-2 py-1">
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={`Search ${label.toLowerCase()}...`}
              className="w-full px-2 py-1 text-xs bg-surface-2 border border-border rounded text-text outline-none focus:border-accent"
              autoFocus
            />
          </div>
          <div className="max-h-48 overflow-y-auto">
            <button
              type="button"
              onClick={() => { onChange(""); setOpen(false); setSearch(""); }}
              className={`w-full text-left px-3 py-1.5 text-xs hover:bg-surface-2 transition-colors ${!value ? "text-accent" : "text-text-muted"}`}
            >
              All {label}
            </button>
            {filtered.map((o) => (
              <button
                key={o.id}
                type="button"
                onClick={() => { onChange(o.id); setOpen(false); setSearch(""); }}
                className={`w-full flex items-center gap-2 text-left px-3 py-1.5 text-xs hover:bg-surface-2 transition-colors ${value === o.id ? "text-accent" : "text-text"}`}
              >
                {o.color && <span className="w-2 h-2 rounded-sm flex-shrink-0" style={{ backgroundColor: o.color }} />}
                <span className="truncate">{o.name}</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ─── Main component ─────────────────────────────────────────

export function DashboardGridView({ workspaceId, workspaceSlug }: Props) {
  const companySlug = useCompanySlug();
  const [groupBy, setGroupBy] = useState<GroupBy>("buckets");
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(new Set());

  // Current user
  const { data: me } = useMe();

  // Filters
  const [dataSource, setDataSource] = useState<DataSource>("all");
  const [userFilter, setUserFilter] = useState<string>("__me__"); // sentinel for "current user"
  const [teamFilter, setTeamFilter] = useState("");
  const [projectFilter, setProjectFilter] = useState("");
  const [dateRange, setDateRange] = useState<DateRange>("thisWeek");

  // Resolve user filter — "__me__" = current user, "" = all users
  const effectiveUserFilter = userFilter === "__me__" ? (me?.id ?? null) : (userFilter || null);

  // Data
  const { data: allWorkTree } = useAllWork(workspaceId);
  const { data: teams = [] } = useQuery({
    queryKey: ["teams", workspaceId],
    queryFn: () => api.get<Array<{ id: string; name: string; color: string | null }>>(`/workspaces/${workspaceId}/teams`),
    enabled: !!workspaceId,
  });
  const teamMap = useMemo(() => new Map(teams.map((t) => [t.id, t])), [teams]);
  const { data: wsMembers = [] } = useWorkspaceMembers(workspaceId);
  const memberOptions = useMemo(() =>
    wsMembers.map((m: { userId: string; user: { name: string | null; email: string } }) => ({
      id: m.userId,
      name: personName(m.user),
    })),
    [wsMembers],
  );
  // Fetch all bucket assignments to map items → buckets
  const { data: bucketAssignments = [] } = useQuery({
    queryKey: ["bucketAssignments"],
    queryFn: () => api.get<Array<{ bucketId: string; entityType: string; entityId: string }>>("/buckets/assignments"),
    staleTime: 30_000,
  });
  const assignmentMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const a of bucketAssignments) m.set(a.entityId, a.bucketId);
    return m;
  }, [bucketAssignments]);
  const { data: buckets } = useBuckets();
  const { data: gtd } = useGtd();

  // GTD records
  const { data: gtdRecords = [] } = useQuery({
    queryKey: ["gtdRecords", gtd?.tableId],
    queryFn: async () => {
      if (!gtd) return [];
      const table = await api.get<{ fields: Array<{ id: string; name: string }> }>(`/base-tables/${gtd.tableId}`);
      const page = await api.get<{ items: Array<{ id: string; values: Record<string, unknown> }> }>(`/base-tables/${gtd.tableId}/records?limit=200`);
      const records = page.items ?? [];
      const fm = new Map(table.fields.map((f) => [f.name, f.id]));
      return records.map((r) => ({
        id: r.id,
        title: String(r.values[fm.get("Title") ?? ""] ?? ""),
        status: String(r.values[fm.get("Status") ?? ""] ?? "todo"),
        priority: String(r.values[fm.get("Priority") ?? ""] ?? "none"),
        dueDate: (r.values[fm.get("Due Date") ?? ""] as string) ?? null,
        bucketId: (r.values[fm.get("Bucket") ?? ""] as string) ?? null,
        projectId: (r.values[fm.get("Project") ?? ""] as string) ?? null,
        workspaceRefId: (r.values[fm.get("Workspace") ?? ""] as string) ?? null,
      }));
    },
    enabled: !!gtd?.tableId,
  });

  // Flatten all items with source tags
  const allItems = useMemo((): FlatItem[] => {
    const items: FlatItem[] = [];

    if (!allWorkTree) {
      // Even without allWorkTree, include GTD items
      if (dataSource === "all" || dataSource === "gtd") {
        for (const g of gtdRecords) {
          if (DONE.has(g.status)) continue;
          if (g.dueDate && !dateInRange(g.dueDate, dateRange)) continue;
          items.push({
            id: g.id, title: g.title, status: g.status, priority: g.priority,
            dueDate: g.dueDate, assigneeName: null, assigneeAvatarUrl: null,
            projectName: "GTD", projectSlug: `${workspaceSlug}/gtd`, source: "gtd", bucketId: g.bucketId,
          });
        }
      }
      return items;
    }

    // Tasks
    if (dataSource === "all" || dataSource === "tasks") {
      const tasks = flattenTasks(allWorkTree.projects);
      for (const t of tasks) {
        if (DONE.has(t.status)) continue;
        if (effectiveUserFilter !== null && t.assigneeId !== effectiveUserFilter) continue;
        if (teamFilter && allWorkTree.projects.find((p) => p.id === t.projectId)?.teamId !== teamFilter) continue;
        if (projectFilter && t.projectId !== projectFilter) continue;
        if (!dateInRange(t.dueDate, dateRange)) continue;
        items.push({ ...t, projectSlug: t.projectSlug, source: "task", owners: t, bucketId: assignmentMap.get(t.id) ?? null });
      }
    }

    // Build set of project IDs where the selected user has tasks (for filtering projects/sections)
    const allTasks = flattenTasks(allWorkTree.projects);
    const userProjectIds = effectiveUserFilter !== null
      ? new Set(allTasks.filter((t) => t.assigneeId === effectiveUserFilter).map((t) => t.projectId))
      : null;
    const userSectionIds = effectiveUserFilter !== null
      ? new Set(allTasks.filter((t) => t.assigneeId === effectiveUserFilter && t.sectionId).map((t) => t.sectionId!))
      : null;

    // Projects as items — only show if user has tasks in them (when user filter active)
    if (dataSource === "all" || dataSource === "projects") {
      for (const p of allWorkTree.projects) {
        if (p.slug === "") continue; // Closed: it is only the heading of assigned tasks.
        if (userProjectIds && !userProjectIds.has(p.id)) continue;
        if (teamFilter && p.teamId !== teamFilter) continue;
        if (projectFilter && p.id !== projectFilter) continue;
        const pct = p.totalTasks > 0 ? p.completedTasks / p.totalTasks : 0;
        if (pct >= 1) continue;
        items.push({
          id: p.id, title: p.name, status: `${Math.round(pct * 100)}%`, priority: "",
          dueDate: null, assigneeName: null, assigneeAvatarUrl: null,
          projectName: p.name, projectSlug: p.slug, source: "project", bucketId: assignmentMap.get(p.id) ?? null,
        });
      }
    }

    // Sections as items — only show if user has tasks in them (when user filter active)
    if (dataSource === "all" || dataSource === "sections") {
      for (const p of allWorkTree.projects) {
        if (userProjectIds && !userProjectIds.has(p.id)) continue;
        if (teamFilter && p.teamId !== teamFilter) continue;
        if (projectFilter && p.id !== projectFilter) continue;
        for (const s of p.sections ?? []) {
          if (s.totalTasks === 0) continue;
          if (userSectionIds && !userSectionIds.has(s.id)) continue;
          items.push({
            id: s.id, title: `${p.name} / ${s.name}`,
            status: `${s.completedTasks}/${s.totalTasks}`, priority: "",
            dueDate: null, assigneeName: null, assigneeAvatarUrl: null,
            projectName: p.name, projectSlug: p.slug, source: "section", bucketId: assignmentMap.get(s.id) ?? null,
          });
        }
      }
    }

    // GTD — only show for current user (GTD is personal)
    if (dataSource === "all" || dataSource === "gtd") {
      const isCurrentUser = effectiveUserFilter === null || effectiveUserFilter === me?.id;
      if (isCurrentUser) {
        for (const g of gtdRecords) {
          if (DONE.has(g.status)) continue;
          if (g.dueDate && !dateInRange(g.dueDate, dateRange)) continue;
        items.push({
          id: g.id, title: g.title, status: g.status, priority: g.priority,
          dueDate: g.dueDate, assigneeName: null, assigneeAvatarUrl: null,
          projectName: "GTD", projectSlug: `${workspaceSlug}/gtd`, source: "gtd", bucketId: g.bucketId,
        });
        }
      }
    }

    return items;
  }, [allWorkTree, gtdRecords, dataSource, effectiveUserFilter, me?.id, teamFilter, projectFilter, dateRange, workspaceSlug, assignmentMap]);

  // Build panels from filtered items
  const panels = useMemo((): Panel[] => {
    if (!allWorkTree && allItems.length === 0) return [];

    switch (groupBy) {
      case "buckets": {
        // Build bucket panels from allItems (which has all filters applied)
        const bucketList = buckets ?? [];
        const panelMap = new Map<string, Panel>();
        // Pre-create panels for each user bucket (preserves order even if empty)
        for (const b of bucketList) {
          panelMap.set(b.id, { id: b.id, title: b.name, color: (b as Record<string, unknown>).color as string | null ?? null, items: [] });
        }
        panelMap.set("unassigned", { id: "unassigned", title: "Unassigned", color: null, items: [] });

        for (const item of allItems) {
          const bid = item.bucketId;
          if (bid && panelMap.has(bid)) {
            panelMap.get(bid)!.items.push(item);
          } else {
            panelMap.get("unassigned")!.items.push(item);
          }
        }
        return Array.from(panelMap.values());
      }

      case "projects": {
        const byProject = new Map<string, Panel>();
        for (const item of allItems) {
          const key = item.projectName;
          if (!byProject.has(key)) byProject.set(key, { id: key, title: key, color: null, items: [] });
          byProject.get(key)!.items.push(item);
        }
        return Array.from(byProject.values()).filter((p) => p.items.length > 0);
      }

      case "sections": {
        if (!allWorkTree) return [];
        const result: Panel[] = [];
        for (const proj of allWorkTree.projects) {
          if (teamFilter && proj.teamId !== teamFilter) continue;
          if (projectFilter && proj.id !== projectFilter) continue;
          for (const s of proj.sections ?? []) {
            const sItems = allItems.filter((i) => i.source === "task" && allWorkTree.projects.some(
              (p) => p.sections?.some((sec) => sec.id === s.id && sec.tasks?.some((t) => t.id === i.id))
            ));
            if (sItems.length > 0) result.push({ id: s.id, title: `${proj.name} / ${s.name}`, color: s.color, items: sItems });
          }
        }
        return result;
      }

      case "thisWeek": {
        const now = new Date();
        const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
        const days: Panel[] = [];
        for (let i = 0; i < 7; i++) {
          const d = new Date(today); d.setDate(d.getDate() + i);
          const dateStr = d.toISOString().slice(0, 10);
          const label = i === 0 ? "Today" : i === 1 ? "Tomorrow" : d.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" });
          days.push({ id: dateStr, title: label, color: i === 0 ? "#FBBF24" : null, items: allItems.filter((t) => t.dueDate?.slice(0, 10) === dateStr) });
        }
        const noDue = allItems.filter((t) => !t.dueDate);
        if (noDue.length > 0) days.push({ id: "no-date", title: "No due date", color: null, items: noDue });
        return days;
      }

      case "thisMonth": {
        const now = new Date();
        const weeks: Panel[] = [];
        for (let w = 0; w < 4; w++) {
          const start = new Date(now.getFullYear(), now.getMonth(), now.getDate() + w * 7);
          const end = new Date(start); end.setDate(end.getDate() + 6);
          const label = w === 0 ? "This week" : `Week ${w + 1} (${start.toLocaleDateString("en-US", { month: "short", day: "numeric" })} – ${end.toLocaleDateString("en-US", { month: "short", day: "numeric" })})`;
          weeks.push({ id: `week-${w}`, title: label, color: w === 0 ? "#60A5FA" : null, items: allItems.filter((t) => { if (!t.dueDate) return false; const d = new Date(t.dueDate); return d >= start && d <= end; }) });
        }
        return weeks;
      }

      case "teams": {
        const byTeam = new Map<string, Panel>();
        if (!allWorkTree) return [];
        for (const proj of allWorkTree.projects) {
          const teamKey = proj.teamId ?? "unassigned";
          const team = proj.teamId ? teamMap.get(proj.teamId) : null;
          if (!byTeam.has(teamKey)) byTeam.set(teamKey, { id: teamKey, title: team?.name ?? "No Team", color: team?.color ?? null, items: [] });
          const projItems = allItems.filter((i) => i.projectName === proj.name);
          for (const item of projItems) byTeam.get(teamKey)!.items.push(item);
        }
        return Array.from(byTeam.values()).sort((a, b) => b.items.length - a.items.length);
      }

      default: return [];
    }
  }, [groupBy, allItems, allWorkTree, buckets, teamFilter, projectFilter, teamMap, dataSource]);

  // Mark item as done
  const qc = useQueryClient();
  const rights = useWorkRights(workspaceId);
  const { toast } = useToast();
  const noProjects = useNoProjectsText(workspaceId);
  const handleMarkDone = useCallback(async (item: FlatItem) => {
    try {
      if (item.source === "task") {
        const newStatus = DONE.has(item.status) ? "todo" : "done";
        await api.patch(`/tasks/${item.id}`, { status: newStatus });
        void qc.invalidateQueries({ queryKey: ["all-work"] });
      } else if (item.source === "gtd" && gtd?.tableId) {
        const table = await api.get<{ fields: Array<{ id: string; name: string }> }>(`/base-tables/${gtd.tableId}`);
        const statusFieldId = table.fields.find((f) => f.name === "Status")?.id;
        if (statusFieldId) {
          const newStatus = DONE.has(item.status) ? "todo" : "done";
          await api.patch(`/base-records/${item.id}`, { values: { [statusFieldId]: newStatus } });
          void qc.invalidateQueries({ queryKey: ["gtdRecords"] });
        }
      }
    } catch (err) {
      toast("error", errorText(err, "This could not be marked as done."));
    }
  }, [gtd, qc, toast]);

  const toggleCollapse = (id: string) => {
    setCollapsedIds((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  };

  const projectOptions = useMemo(() =>
    (allWorkTree?.projects ?? []).map((p) => ({ id: p.id, name: p.name, color: p.color })),
    [allWorkTree],
  );

  const hasActiveFilters = dataSource !== "all" || userFilter !== "__me__" || teamFilter || projectFilter || dateRange !== "thisWeek";
  const clearFilters = () => { setDataSource("all"); setUserFilter("__me__"); setTeamFilter(""); setProjectFilter(""); setDateRange("thisWeek"); };

  return (
    <div className="flex flex-col h-full">
      {/* Filter bar */}
      <div className="px-4 py-2 border-b border-border space-y-2">
        {/* Row 1: Group-by + Data source tabs */}
        <div className="flex items-center gap-3 flex-wrap">
          <div className="flex items-center gap-1.5">
            <LayoutGrid size={12} className="text-text-muted" />
            <span className="text-[10px] text-text-muted uppercase tracking-wider">Group</span>
          </div>
          <div className="flex items-center gap-0.5 bg-surface-2 rounded-md p-0.5">
            {GROUP_OPTIONS.map((opt) => {
              const isActive = groupBy === opt.value;
              const Icon = opt.icon;
              return (
                <button key={opt.value} type="button" onClick={() => setGroupBy(opt.value)}
                  className={`flex items-center gap-1 px-2 py-0.5 text-xs font-medium rounded transition-colors ${isActive ? "bg-accent text-white" : "text-text-muted hover:text-text"}`}
                >
                  <Icon size={11} />
                  {opt.label}
                </button>
              );
            })}
          </div>

          <div className="h-4 w-px bg-border" />

          <div className="flex items-center gap-0.5 bg-surface-2 rounded-md p-0.5">
            {SOURCE_OPTIONS.map((opt) => (
              <button key={opt.value} type="button" onClick={() => setDataSource(opt.value)}
                className={`px-2 py-0.5 text-xs font-medium rounded transition-colors ${dataSource === opt.value ? "bg-accent text-white" : "text-text-muted hover:text-text"}`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Row 2: User, Team, Project, Date range filters */}
        <div className="flex items-center gap-2 flex-wrap">
          <AutocompleteSelect
            label="Users"
            options={[{ id: "__me__", name: `Me${me?.name ? ` (${me.name})` : ""}` }, ...memberOptions.filter((m: {id: string}) => m.id !== me?.id)]}
            value={userFilter}
            onChange={setUserFilter}
            placeholder="All Users"
          />
          <AutocompleteSelect label="Teams" options={teams} value={teamFilter} onChange={setTeamFilter} placeholder="All Teams" />
          <AutocompleteSelect label="Projects" options={projectOptions} value={projectFilter} onChange={setProjectFilter} placeholder="All Projects" />

          <select
            value={dateRange}
            onChange={(e) => setDateRange(e.target.value as DateRange)}
            className="px-2 py-1 text-xs bg-surface-2 border border-border rounded-md text-text outline-none focus:border-accent"
          >
            {DATE_RANGE_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>

          {hasActiveFilters && (
            <button type="button" onClick={clearFilters} className="text-[11px] text-text-muted hover:text-text transition-colors">
              Reset
            </button>
          )}

          <span className="ml-auto text-[11px] text-text-muted">
            {allItems.length} item{allItems.length === 1 ? "" : "s"}
          </span>
        </div>
      </div>

      {/* Grid */}
      <div className="flex-1 overflow-y-auto p-4">
        {panels.length === 0 ? (
          <div className="flex items-center justify-center h-40 text-center text-sm text-text-muted">
            {noProjects ? `${noProjects.title}. ${noProjects.text}` : "No items to display"}
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            {panels.map((panel) => {
              const isCollapsed = collapsedIds.has(panel.id);
              return (
                <div key={panel.id} className="bg-surface border border-border rounded-lg overflow-hidden">
                  <button type="button" onClick={() => toggleCollapse(panel.id)}
                    className="w-full flex items-center gap-2 px-3 py-2 hover:bg-surface-2/50 transition-colors text-left"
                  >
                    {isCollapsed ? <ChevronRight size={12} className="text-text-muted" /> : <ChevronDown size={12} className="text-text-muted" />}
                    {panel.color && <div className="w-2 h-2 rounded-sm flex-shrink-0" style={{ backgroundColor: panel.color }} />}
                    <span className="text-xs font-medium text-text truncate">{panel.title}</span>
                    <span className="text-[10px] text-text-muted/60 ml-auto flex-shrink-0">{panel.items.length}</span>
                  </button>
                  {!isCollapsed && panel.items.length > 0 && (
                    <div className="divide-y divide-border/30 max-h-[250px] overflow-y-auto">
                      {panel.items.map((item) => {
                        const due = formatRelDate(item.dueDate);
                        const isOverdue = item.dueDate && new Date(item.dueDate) < new Date();
                        const SrcIcon = SOURCE_ICON[item.source] ?? CheckSquare;
                        const isDone = DONE.has(item.status);
                        const refusal = item.owners && rights.mayEditTask(item.owners).reason;
                        const prefix = `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}`;
                        const href =
                          item.source === "gtd"
                            ? `${prefix}/gtd`
                            : item.source === "task"
                              ? taskPath(workspaceSlug, item.id, companySlug)
                              : `${prefix}/projects/${item.projectSlug}/board`;
                        return (
                          <div key={item.id} className="flex items-center gap-2 px-3 py-1.5 hover:bg-surface-2/50 transition-colors group">
                            {/* Done checkbox */}
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                void handleMarkDone(item);
                              }}
                              className={`flex-shrink-0 w-4 h-4 rounded border transition-colors ${
                                isDone
                                  ? "bg-success border-success text-bg"
                                  : "border-border hover:border-accent"
                              } flex items-center justify-center`}
                              title={isDone ? "Completed" : (refusal ?? "Mark as done")}
                              aria-label={isDone ? "Completed" : refusal ? `Not done. ${refusal}` : "Mark as done"}
                              disabled={refusal !== undefined}
                            >
                              {isDone && (
                                <svg width="10" height="10" viewBox="0 0 10 10" fill="none">
                                  <path d="M2 5L4 7L8 3" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
                                </svg>
                              )}
                            </button>

                            <SrcIcon size={11} className="text-text-muted/50 flex-shrink-0" />
                            <span className={`w-1.5 h-1.5 rounded-full flex-shrink-0 ${PRIORITY_DOT[item.priority] ?? "bg-priority-none"}`} />
                            <Link
                              href={href}
                              className={`text-xs truncate flex-1 no-underline transition-colors ${
                                isDone ? "line-through text-text-muted" : "text-text group-hover:text-accent"
                              }`}
                            >
                              {item.title}
                            </Link>
                            {item.assigneeName && (
                              <span className="flex items-center flex-shrink-0">
                                {item.assigneeAvatarUrl ? (
                                  <img src={item.assigneeAvatarUrl} alt="" className="w-3.5 h-3.5 rounded-full" />
                                ) : (
                                  <span className="w-3.5 h-3.5 rounded-full bg-surface-2 flex items-center justify-center text-[8px] text-text-muted">
                                    {item.assigneeName[0]?.toUpperCase()}
                                  </span>
                                )}
                              </span>
                            )}
                            {due && <span className={`text-[10px] flex-shrink-0 ${isOverdue ? "text-danger" : "text-text-muted"}`}>{due}</span>}
                            <span className="text-[10px] text-text-muted/40 truncate max-w-[60px] flex-shrink-0 hidden md:inline">{item.projectName}</span>
                          </div>
                        );
                      })}
                    </div>
                  )}
                  {!isCollapsed && panel.items.length === 0 && (
                    <div className="px-3 py-4 text-center text-xs text-text-muted">No items</div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
