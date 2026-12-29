"use client";

import { useMemo, use } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  Loader2,
  CheckCircle2,
  Circle,
  Lock,
  Play,
  SkipForward,
  Clock,
  ChevronRight,
} from "lucide-react";
import { personName } from "../../../../../src/lib/person-name";
import {
  useChecklistRun,
  useSetChecklistItemStatus,
  type ChecklistRunItem,
} from "../../../../../src/hooks/useProcessChecklists";
import { Refused } from "../../../../../src/components/access/ViewOnly";
import { useReach } from "../../../../../src/hooks/useCapabilities";
import { useMe } from "../../../../../src/hooks/useWorkspace";
import { useCompanySlug } from "../../../../../src/hooks/useCompanySlug";

const STATUS_STYLES: Record<ChecklistRunItem["status"], { label: string; cls: string; Icon: typeof Circle }> = {
  blocked:     { label: "Blocked",     cls: "text-text-muted bg-surface-2",        Icon: Lock },
  ready:       { label: "Ready",       cls: "text-info bg-info/10",                Icon: Play },
  in_progress: { label: "In progress", cls: "text-warning bg-warning/10",          Icon: Play },
  completed:   { label: "Completed",   cls: "text-success bg-success/10",          Icon: CheckCircle2 },
  skipped:     { label: "Skipped",     cls: "text-text-muted bg-surface-2",        Icon: SkipForward },
};

export default function ChecklistRunPage(props: { params: Promise<{ workspaceSlug: string; runId: string }> }) {
  const params = use(props.params);
  const companySlug = useCompanySlug();
  const { data: run, isLoading } = useChecklistRun(params.runId);
  const setStatus = useSetChecklistItemStatus(params.runId);
  const { data: me } = useMe();
  const refusalFor = useReach(run?.workspaceId, "act_on_process_stages", "items");
  /** As the server decides it (setRunItemStatus): who holds the item may always act, others as far as their role reaches. */
  const refusedItem = (ri: ChecklistRunItem): string | undefined => {
    const holder = ri.assigneeId ?? ri.item.assigneeId;
    return holder !== null && holder === me?.id ? undefined : refusalFor(holder ?? run?.startedById);
  };

  // Build a tree-ordered list with depth for indent rendering.
  const orderedWithDepth = useMemo(() => {
    if (!run) return [];
    const byParent = new Map<string | null, ChecklistRunItem[]>();
    for (const ri of run.items) {
      const key = ri.item.parentId ?? null;
      const arr = byParent.get(key) ?? [];
      arr.push(ri);
      byParent.set(key, arr);
    }
    const result: { ri: ChecklistRunItem; depth: number }[] = [];
    const walk = (parent: string | null, depth: number) => {
      const kids = byParent.get(parent) ?? [];
      for (const k of kids) {
        result.push({ ri: k, depth });
        walk(k.itemId, depth + 1);
      }
    };
    walk(null, 0);
    return result;
  }, [run]);

  const itemTitleById = useMemo(() => {
    if (!run) return new Map<string, string>();
    const m = new Map<string, string>();
    for (const ri of run.items) m.set(ri.itemId, ri.item.title);
    return m;
  }, [run]);

  if (isLoading || !run) {
    return (
      <div className="flex items-center justify-center h-full text-sm text-text-muted">
        <Loader2 className="animate-spin mr-2" size={14} /> Loading run…
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="max-w-4xl mx-auto px-6 py-8 space-y-6">
        <div className="flex items-center justify-between">
          <Link
            href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/process-checklists`}
            className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-text"
          >
            <ArrowLeft size={12} /> All checklists
          </Link>
          <span
            className={`text-xs px-2 py-0.5 rounded ${
              run.status === "ACTIVE"
                ? "bg-info/10 text-info"
                : run.status === "COMPLETED"
                  ? "bg-success/10 text-success"
                  : "bg-text-muted/10 text-text-muted"
            }`}
          >
            {run.status}
          </span>
        </div>

        <div>
          <h1 className="text-2xl font-semibold text-text">{run.template.name}</h1>
          <p className="text-xs text-text-muted mt-1">
            Started {new Date(run.startedAt).toLocaleString()}
            {run.completedAt && ` · Completed ${new Date(run.completedAt).toLocaleString()}`}
            {run.sourceFormProcessInstanceId && (
              <> · Spawned by FormProcess instance</>
            )}
          </p>
        </div>

        {setStatus.error && (
          <p role="alert" className="text-xs text-danger border border-danger/30 rounded px-3 py-2 bg-danger/5">
            {setStatus.error.message}
          </p>
        )}

        <div className="space-y-1">
          {orderedWithDepth.map(({ ri, depth }) => {
            const s = STATUS_STYLES[ri.status];
            const Icon = s.Icon;
            const blockingTitles = ri.item.outgoingDeps
              .map((d) => itemTitleById.get(d.dependsOnId))
              .filter(Boolean) as string[];
            return (
              <div
                key={ri.id}
                className="flex items-start gap-2 p-2.5 border border-border rounded bg-surface"
                style={{ marginLeft: depth * 24 }}
              >
                {depth > 0 && <ChevronRight size={12} className="text-text-muted mt-1.5" />}
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <Icon size={14} className={s.cls.split(" ")[0]} />
                    <span className="text-sm font-medium text-text truncate">{ri.item.title}</span>
                    <span className={`text-[10px] px-1.5 py-0.5 rounded ${s.cls}`}>{s.label}</span>
                  </div>
                  <div className="flex flex-wrap items-center gap-3 mt-1 text-[11px] text-text-muted">
                    {ri.assignee && (
                      <span>Assignee: <strong className="text-text">{personName(ri.assignee)}</strong></span>
                    )}
                    {ri.dueAt && (
                      <span className="inline-flex items-center gap-1">
                        <Clock size={10} /> due {new Date(ri.dueAt).toLocaleString()}
                      </span>
                    )}
                    {ri.status === "blocked" && blockingTitles.length > 0 && (
                      <span>Blocked by: {blockingTitles.join(", ")}</span>
                    )}
                  </div>
                </div>
                {run.status === "ACTIVE" && ri.status !== "completed" && ri.status !== "skipped" && (
                  <Refused reason={refusedItem(ri)}><fieldset disabled={refusedItem(ri) !== undefined} className="min-w-0 m-0 border-0 p-0 flex items-center gap-1 disabled:opacity-50">
                    {ri.status === "ready" && (
                      <button
                        onClick={() => setStatus.mutate({ runItemId: ri.id, status: "in_progress" })}
                        className="px-2 py-1 text-xs rounded border border-border text-text-muted hover:text-text hover:bg-surface-2"
                      >
                        Start
                      </button>
                    )}
                    {(ri.status === "ready" || ri.status === "in_progress") && (
                      <button
                        onClick={() => setStatus.mutate({ runItemId: ri.id, status: "completed" })}
                        className="px-2 py-1 text-xs rounded bg-success/10 text-success hover:bg-success/20"
                      >
                        Complete
                      </button>
                    )}
                    <button
                      onClick={() => setStatus.mutate({ runItemId: ri.id, status: "skipped" })}
                      className="px-2 py-1 text-xs rounded text-text-muted hover:text-text hover:bg-surface-2"
                    >
                      Skip
                    </button>
                  </fieldset></Refused>
                )}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
