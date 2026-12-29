"use client";

import { Suspense, useEffect, useMemo, useRef, useState, useCallback, use } from "react";
import Link from "next/link";
import { useSearchParams, useRouter, usePathname } from "next/navigation";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Inbox,
  CheckCircle2,
  Clock,
  Loader2,
  ListChecks,
  ClipboardList,
  Briefcase,
  AlertTriangle,
  Radio,
  Layers,
  Tag,
  Settings2,
  X,
} from "lucide-react";
import { taskPath, type AllWorkPreference } from "@axon/shared-types";
import { useMe, useWorkspaceBySlug } from "../../../../src/hooks/useWorkspace";
import { useWorkRights } from "../../../../src/hooks/useWorkRights";
import { useAllWork, useInvalidateAllWork } from "../../../../src/hooks/useAllWork";
import { useAllWorkStore } from "../../../../src/stores/all-work.store";
import { useUserPreference, useSetUserPreference } from "../../../../src/hooks/useUserPreference";
import { useDebounce } from "../../../../src/hooks/useDebounce";
import { api } from "../../../../src/lib/api-client";
import { RadarView } from "../../../../src/components/radar/RadarView";
import { CombinedListView } from "../../../../src/components/all-work/CombinedListView";
import { HierarchyToggleBar } from "../../../../src/components/all-work/HierarchyToggleBar";
import { AllWorkFilters } from "../../../../src/components/all-work/AllWorkFilters";
import { AllWorkSortMenu } from "../../../../src/components/all-work/AllWorkSortMenu";
import { TaskDetailPanel } from "../../../../src/components/tasks/TaskDetailPanel";
import { MyActivitiesView } from "../../../../src/components/my-activities/MyActivitiesView";
import { BucketManager } from "../../../../src/components/buckets/BucketManager";
import {
  BucketGridView,
  type BucketGridFiltersState,
} from "../../../../src/components/my-work/BucketGridView";
import { NoProjects } from "../../../../src/components/access/NoProjects";
import { useMyCapabilities } from "../../../../src/hooks/useCapabilities";
import { useCompanySlug } from "../../../../src/hooks/useCompanySlug";

type Tab = "radar" | "items" | "activities" | "buckets" | "all";

const TABS: Array<{ key: Tab; label: string; icon: typeof Radio }> = [
  { key: "radar", label: "Radar", icon: Radio },
  { key: "items", label: "Items", icon: Inbox },
  { key: "activities", label: "Activities", icon: Briefcase },
  { key: "buckets", label: "Buckets", icon: Tag },
  { key: "all", label: "All work", icon: Layers },
];

export default function WorkInboxPage(props: { params: Promise<{ workspaceSlug: string }> }) {
  const params = use(props.params);
  const companySlug = useCompanySlug();
  const sp = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const tabParam = (sp?.get("tab") ?? "radar") as Tab;
  const tab = (TABS.some((t) => t.key === tabParam) ? tabParam : "radar") as Tab;

  const setTab = (next: Tab) => {
    const params = new URLSearchParams(sp?.toString() ?? "");
    if (next === "radar") params.delete("tab");
    else params.set("tab", next);
    router.replace(`${pathname}${params.toString() ? `?${params.toString()}` : ""}`);
  };

  const { data: workspace } = useWorkspaceBySlug(params.workspaceSlug);
  const workspaceId = workspace?.id;

  return (
    <div className="flex-1 overflow-hidden flex flex-col">
      <header className="px-6 pt-5">
        <div className="flex items-start gap-3 mb-3">
          <div className="w-10 h-10 rounded-lg bg-accent/10 flex items-center justify-center shrink-0">
            <Inbox size={20} className="text-accent" />
          </div>
          <div>
            <h1 className="text-2xl font-semibold text-text">Your work</h1>
            <p className="text-sm text-text-muted mt-0.5">
              Radar, your inbox of items, the processes you're part of, and the workspace's full
              work tree — all in one place.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-1 border-b border-border">
          {TABS.map((t) => {
            const Icon = t.icon;
            const isActive = tab === t.key;
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => setTab(t.key)}
                className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border-b-2 -mb-px transition-colors ${
                  isActive
                    ? "border-accent text-text"
                    : "border-transparent text-text-muted hover:text-text"
                }`}
              >
                <Icon size={12} />
                {t.label}
              </button>
            );
          })}
        </div>
      </header>

      <div className="flex-1 overflow-hidden flex flex-col">
        {tab === "radar" && workspaceId && (
          <RadarView workspaceId={workspaceId} workspaceSlug={params.workspaceSlug} />
        )}
        {tab === "items" && (
          <ItemsTab workspaceId={workspaceId} workspaceSlug={params.workspaceSlug} />
        )}
        {tab === "activities" && (
          <div className="flex-1 overflow-y-auto px-6 py-4">
            <MyActivitiesView
              workspaceId={workspaceId}
              workspaceSlug={params.workspaceSlug}
              showHeader={false}
            />
          </div>
        )}
        {tab === "buckets" && workspaceId && (
          <BucketsTab workspaceId={workspaceId} />
        )}
        {tab === "all" && workspaceId && (
          <AllWorkTab workspaceId={workspaceId} workspaceSlug={params.workspaceSlug} />
        )}
      </div>
    </div>
  );
}

// ─── Items tab — the unified inbox ───────────────────────────

type WorkItem = {
  id: string;
  type: "task" | "checklist_item" | "form_stage";
  title: string;
  parentName: string;
  parentHref: string;
  status: "waiting" | "ready" | "in_progress" | "done";
  dueAt: string | null;
  priority: string | null;
  completeAction: string;
};

const STATUS_BADGE: Record<WorkItem["status"], { label: string; cls: string }> = {
  waiting: { label: "Waiting", cls: "text-text-muted bg-surface-2" },
  ready: { label: "Ready", cls: "text-info bg-info/10" },
  in_progress: { label: "In progress", cls: "text-warning bg-warning/10" },
  done: { label: "Done", cls: "text-success bg-success/10" },
};

const TYPE_META: Record<
  WorkItem["type"],
  { icon: typeof Inbox; label: string; tint: string }
> = {
  task: { icon: Briefcase, label: "Task", tint: "text-accent" },
  checklist_item: { icon: ListChecks, label: "Checklist", tint: "text-warning" },
  form_stage: { icon: ClipboardList, label: "Form stage", tint: "text-info" },
};

function ItemsTab({
  workspaceId,
  workspaceSlug,
}: {
  workspaceId: string | undefined;
  workspaceSlug: string;
}) {
  const companySlug = useCompanySlug();
  const qc = useQueryClient();
  const { data, isLoading } = useQuery({
    queryKey: ["work-feed", workspaceId ?? ""],
    queryFn: () => api.get<{ items: WorkItem[] }>(`/workspaces/${workspaceId}/work-feed`),
    enabled: !!workspaceId,
    refetchInterval: 30000,
  });
  const items = data?.items ?? [];
  const { hasOpenProjects } = useMyCapabilities(workspaceId);
  // The tasks here are assigned to me.
  const { data: me } = useMe();
  const mayCompleteTasks = useWorkRights(workspaceId).mayEditTask({ assigneeId: me?.id }).allowed;

  const [filter, setFilter] = useState<"all" | WorkItem["type"]>("all");
  const filtered = useMemo(
    () => (filter === "all" ? items : items.filter((i) => i.type === filter)),
    [items, filter],
  );

  const groups = useMemo(() => {
    const map = new Map<string, WorkItem[]>();
    for (const it of filtered) {
      const key = `${it.parentName}::${it.parentHref}`;
      const arr = map.get(key) ?? [];
      arr.push(it);
      map.set(key, arr);
    }
    return Array.from(map.entries()).map(([k, arr]) => {
      const [name, href] = k.split("::");
      return { name, href: href ?? "", items: arr };
    });
  }, [filtered]);

  const completeMut = useMutation({
    mutationFn: async (item: WorkItem) => {
      if (!item.completeAction) throw new Error("Open the row to fill in details.");
      if (item.type === "task") return api.patch(item.completeAction, { status: "done" });
      if (item.type === "checklist_item")
        return api.patch(item.completeAction, { status: "completed" });
      throw new Error("Unsupported one-click complete for this item type");
    },
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["work-feed", workspaceId ?? ""] });
    },
  });

  const counts = {
    all: items.length,
    task: items.filter((i) => i.type === "task").length,
    checklist_item: items.filter((i) => i.type === "checklist_item").length,
    form_stage: items.filter((i) => i.type === "form_stage").length,
  };

  return (
    <div className="flex-1 overflow-y-auto px-6 py-4">
      <div className="max-w-4xl mx-auto space-y-4">
        <div className="flex items-center gap-2 border-b border-border">
          {(
            [
              { key: "all", label: "All", count: counts.all },
              { key: "task", label: "Tasks", count: counts.task },
              { key: "checklist_item", label: "Checklist items", count: counts.checklist_item },
              { key: "form_stage", label: "Form stages", count: counts.form_stage },
            ] as const
          ).map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setFilter(t.key)}
              className={`px-3 py-2 text-xs font-medium border-b-2 -mb-px transition-colors ${
                filter === t.key
                  ? "border-accent text-text"
                  : "border-transparent text-text-muted hover:text-text"
              }`}
            >
              {t.label}{" "}
              <span className="ml-1 inline-flex items-center justify-center min-w-[18px] h-[18px] px-1 rounded text-[10px] bg-surface-2 text-text-muted">
                {t.count}
              </span>
            </button>
          ))}
        </div>

        {isLoading ? (
          <div className="flex items-center justify-center py-16 text-sm text-text-muted">
            <Loader2 className="animate-spin mr-2" size={14} /> Loading your work…
          </div>
        ) : items.length === 0 && hasOpenProjects === false ? (
          <NoProjects workspaceId={workspaceId} />
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 text-center">
            <div className="w-12 h-12 rounded-full bg-surface-2 flex items-center justify-center mb-4">
              <CheckCircle2 size={24} className="text-success" />
            </div>
            <h3 className="text-sm font-medium text-text mb-1">All caught up</h3>
            <p className="text-sm text-text-muted">Nothing actionable assigned to you right now.</p>
          </div>
        ) : (
          <div className="space-y-5">
            {groups.map((g) => (
              <div key={g.name}>
                <div className="flex items-center justify-between mb-2 px-1">
                  {g.href ? (
                    <Link
                      href={g.href.replace("/__ws__/", `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/`)}
                      className="text-xs font-semibold text-text-muted hover:text-text"
                    >
                      {g.name}
                    </Link>
                  ) : (
                    <span className="text-xs font-semibold text-text-muted">{g.name}</span>
                  )}
                  <span className="text-[10px] text-text-muted">
                    {g.items.length} item{g.items.length === 1 ? "" : "s"}
                  </span>
                </div>
                <div className="border border-border rounded-lg bg-surface divide-y divide-border">
                  {g.items.map((item) => {
                    const TypeIcon = TYPE_META[item.type].icon;
                    const sb = STATUS_BADGE[item.status];
                    const completing =
                      completeMut.isPending && completeMut.variables?.id === item.id;
                    const detailHref =
                      item.type === "task"
                        ? taskPath(workspaceSlug, item.id, companySlug)
                        : item.parentHref.replace("/__ws__/", `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/`);
                    return (
                      <div
                        key={`${item.type}-${item.id}`}
                        className="flex items-center gap-3 px-3 py-2 hover:bg-surface-2/40"
                      >
                        <TypeIcon size={14} className={`${TYPE_META[item.type].tint} shrink-0`} />
                        <div className="flex-1 min-w-0">
                          {item.completeAction && item.type !== "task" ? (
                            <span className="text-sm text-text">{item.title}</span>
                          ) : (
                            <Link href={detailHref} className="text-sm text-text hover:text-accent">
                              {item.title}
                            </Link>
                          )}
                          <div className="flex items-center gap-2 mt-0.5 text-[10px] text-text-muted">
                            <span className={`px-1.5 py-0.5 rounded ${sb.cls}`}>{sb.label}</span>
                            {item.dueAt && (
                              <span className="inline-flex items-center gap-1">
                                <Clock size={9} /> {new Date(item.dueAt).toLocaleDateString()}
                              </span>
                            )}
                            {item.priority && item.priority !== "MEDIUM" && (
                              <span className="text-text">{item.priority.toLowerCase()}</span>
                            )}
                          </div>
                        </div>
                        {item.completeAction && (item.type !== "task" || mayCompleteTasks) ? (
                          <button
                            type="button"
                            onClick={() => completeMut.mutate(item)}
                            disabled={completing}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded bg-success/10 text-success hover:bg-success/20 disabled:opacity-50"
                          >
                            {completing ? (
                              <Loader2 size={12} className="animate-spin" />
                            ) : (
                              <CheckCircle2 size={12} />
                            )}
                            Complete
                          </button>
                        ) : (
                          <Link
                            href={detailHref}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs rounded border border-border text-text-muted hover:text-text hover:bg-surface-2"
                          >
                            Open
                          </Link>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
            ))}
          </div>
        )}

        {completeMut.isError && (
          <div className="mt-3 inline-flex items-center gap-2 text-xs text-danger bg-danger/10 border border-danger/30 rounded p-2">
            <AlertTriangle size={12} />
            <span>{(completeMut.error as Error).message}</span>
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Buckets tab — feature-039 two-column bucket grid (GTD) ─────

const BUCKET_ENTITY_TABS = [
  { key: "all", label: "All", value: undefined },
  { key: "TASK", label: "Tasks", value: "TASK" },
  { key: "PROJECT", label: "Projects", value: "PROJECT" },
  { key: "ROUTINE", label: "Routines", value: "ROUTINE" },
] as const;

function BucketsTab({ workspaceId }: { workspaceId: string }) {
  const [entityTab, setEntityTab] = useState<string>("all");
  const [columns, setColumns] = useState<1 | 2>(2);
  const [showManager, setShowManager] = useState(false);

  const filters: BucketGridFiltersState = useMemo(() => {
    const t = BUCKET_ENTITY_TABS.find((x) => x.key === entityTab);
    return {
      workspaceId,
      ...(t?.value ? { entityType: t.value } : {}),
    };
  }, [workspaceId, entityTab]);

  return (
    <div className="flex-1 overflow-hidden flex flex-col">
      <div className="px-6 pt-3 pb-2 border-b border-border flex items-center gap-3 flex-wrap">
        <div className="flex items-center gap-1 bg-surface-2 rounded-md p-0.5">
          {BUCKET_ENTITY_TABS.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => setEntityTab(t.key)}
              className={`px-3 py-1 text-xs rounded-md transition-colors ${
                entityTab === t.key
                  ? "bg-surface text-text font-medium shadow-sm"
                  : "text-text-muted hover:text-text"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-1 bg-surface-2 rounded-md p-0.5">
          <button
            type="button"
            onClick={() => setColumns(1)}
            title="Single column"
            className={`px-2 py-1 text-xs rounded-md transition-colors ${
              columns === 1
                ? "bg-surface text-text font-medium shadow-sm"
                : "text-text-muted hover:text-text"
            }`}
          >
            1 col
          </button>
          <button
            type="button"
            onClick={() => setColumns(2)}
            title="Two columns"
            className={`px-2 py-1 text-xs rounded-md transition-colors ${
              columns === 2
                ? "bg-surface text-text font-medium shadow-sm"
                : "text-text-muted hover:text-text"
            }`}
          >
            2 cols
          </button>
        </div>

        <div className="ml-auto">
          <button
            type="button"
            onClick={() => setShowManager((v) => !v)}
            className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-text-muted hover:text-text border border-border rounded-md hover:bg-surface-2 transition-colors"
          >
            <Settings2 size={12} />
            Manage Buckets
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-hidden flex">
        <div className="flex-1 overflow-y-auto">
          <BucketGridView filters={filters} columns={columns} />
        </div>
        {showManager && (
          <div className="w-[380px] max-h-full border-l border-border bg-surface overflow-y-auto p-4 shrink-0 flex flex-col min-h-0">
            <div className="flex items-center justify-between mb-4">
              <span className="text-sm font-medium text-text">Bucket manager</span>
              <button
                type="button"
                onClick={() => setShowManager(false)}
                className="p-1 rounded-md text-text-muted hover:text-text hover:bg-surface-2 transition-colors"
              >
                <X size={14} />
              </button>
            </div>
            <BucketManager />
          </div>
        )}
      </div>
    </div>
  );
}

// ─── All work tab — workspace-wide work tree (list) ──────────

function AllWorkTab({
  workspaceId,
  workspaceSlug,
}: {
  workspaceId: string;
  workspaceSlug: string;
}) {
  const filters = useAllWorkStore((s) => s.filters);
  const hydrate = useAllWorkStore((s) => s.hydrateFromPreference);
  const invalidate = useInvalidateAllWork(workspaceId);
  const { data: tree, isLoading } = useAllWork(workspaceId, {
    includeProcessTemplates: filters.showProcessTemplates,
  });

  // Hydrate the all-work store from saved user preference, save on change.
  const prefKey = workspaceId ? `all-work:${workspaceId}:list` : undefined;
  const { data: savedPref } = useUserPreference<AllWorkPreference>(prefKey);
  const setPref = useSetUserPreference();
  const hydratedRef = useRef(false);
  useEffect(() => {
    if (savedPref && !hydratedRef.current) {
      hydrate(savedPref);
      hydratedRef.current = true;
    }
  }, [savedPref, hydrate]);
  const savePref = useCallback(
    (pref: AllWorkPreference) => {
      if (!prefKey) return;
      setPref.mutate({ key: prefKey, value: pref });
    },
    [prefKey, setPref],
  );
  const debouncedSavePref = useDebounce(savePref, 800);
  useEffect(() => {
    if (!hydratedRef.current) return;
    const unsub = useAllWorkStore.subscribe(() => {
      debouncedSavePref(useAllWorkStore.getState().toPreference());
    });
    return unsub;
  }, [debouncedSavePref]);

  // Refresh the tree when tasks/projects mutate elsewhere in the app.
  useEffect(() => {
    const handler = () => invalidate();
    window.addEventListener("tellzm:task-mutated", handler);
    return () => window.removeEventListener("tellzm:task-mutated", handler);
  }, [invalidate]);

  return (
    <div className="flex-1 overflow-hidden flex flex-col">
      {/* Filter strip — same controls All work used to ship with */}
      <div className="px-6 pt-3 pb-2 border-b border-border">
        <div className="flex flex-wrap items-center gap-3">
          <HierarchyToggleBar />
          <div className="h-4 w-px bg-border" />
          <AllWorkSortMenu />
        </div>
        <div className="mt-2">
          <AllWorkFilters />
        </div>
      </div>

      <div className="flex-1 overflow-y-auto">
        <CombinedListView workspaceSlug={workspaceSlug} tree={tree} isLoading={isLoading} />
      </div>

      <Suspense>
        <TaskDetailPanel />
      </Suspense>
    </div>
  );
}
