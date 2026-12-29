"use client";

import { useState, use } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Plus, ListChecks, Play, Trash2, Loader2 } from "lucide-react";
import { useWorkspaceBySlug } from "../../../../src/hooks/useWorkspace";
import {
  useChecklistTemplates,
  useCreateChecklistTemplate,
  useDeleteChecklistTemplate,
  useStartChecklistRun,
} from "../../../../src/hooks/useProcessChecklists";
import { useCompanySlug } from "../../../../src/hooks/useCompanySlug";
import { useMyCapabilities, useReach } from "../../../../src/hooks/useCapabilities";
import { Refused } from "../../../../src/components/access/ViewOnly";
import { errorText } from "../../../../src/lib/api-client";
import { NO_NEW_RUNS } from "../../../../src/lib/right-reasons";

export default function ProcessChecklistsPage(props: { params: Promise<{ workspaceSlug: string }> }) {
  const params = use(props.params);
  const companySlug = useCompanySlug();
  const router = useRouter();
  const { data: workspace } = useWorkspaceBySlug(params.workspaceSlug);
  const workspaceId = workspace?.id;
  const { data: templates, isLoading } = useChecklistTemplates(workspaceId);
  const { hasCapability, isSuccess: isRightsKnown } = useMyCapabilities(workspaceId);
  const runRefused = isRightsKnown && !hasCapability("trigger_processes") ? NO_NEW_RUNS : undefined;
  const canCreate = hasCapability("edit_processes");
  const deleteRefusal = useReach(workspaceId, "delete_processes", "checklists");
  const createMut = useCreateChecklistTemplate(workspaceId ?? "");
  const [createError, setCreateError] = useState<string | null>(null);
  const deleteMut = useDeleteChecklistTemplate(workspaceId ?? "");
  const startRun = useStartChecklistRun();
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");

  const handleCreate = async () => {
    if (!name.trim() || !workspaceId) return;
    setCreateError(null);
    try {
      const r = await createMut.mutateAsync({ name: name.trim(), items: [] });
      setName("");
      setCreating(false);
      router.push(`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/process-checklists/${r.id}`);
    } catch (e) {
      setCreateError(e instanceof Error ? e.message : "Could not create checklist");
    }
  };

  const handleStart = async (templateId: string) => {
    try {
      const r = await startRun.mutateAsync(templateId);
      router.push(`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/process-checklist-runs/${r.runId}`);
    } catch {
      // Shown above the list.
    }
  };

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="max-w-5xl mx-auto px-6 py-8 space-y-6">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="text-2xl font-semibold text-text">Process Checklists</h1>
            <p className="text-sm text-text-muted mt-1">
              Tree-of-tasks processes with assignees, durations, and dependencies. Items get notified
              automatically when their dependencies complete.
            </p>
          </div>
          {canCreate && creating ? (
            <div className="flex flex-col items-end gap-1">
            <div className="flex items-center gap-2">
              <input
                autoFocus
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") void handleCreate();
                  if (e.key === "Escape") setCreating(false);
                }}
                placeholder="Checklist name"
                className="px-2 py-1.5 text-sm bg-bg border border-border rounded text-text"
              />
              <button
                onClick={() => void handleCreate()}
                disabled={createMut.isPending}
                className="px-3 py-1.5 text-xs rounded bg-accent text-white hover:bg-accent-hover disabled:opacity-50"
              >
                Create
              </button>
              <button
                onClick={() => setCreating(false)}
                className="px-3 py-1.5 text-xs rounded text-text-muted hover:bg-surface-2"
              >
                Cancel
              </button>
            </div>
            {createError && <p className="text-xs text-danger max-w-xs text-right">{createError}</p>}
            </div>
          ) : canCreate ? (
            <button
              onClick={() => { setCreateError(null); setCreating(true); }}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-accent text-white text-sm hover:bg-accent-hover"
            >
              <Plus size={14} /> New checklist
            </button>
          ) : null}
        </div>

        {(deleteMut.error ?? startRun.error) && (
          <p role="alert" className="text-sm text-danger">{errorText(deleteMut.error ?? startRun.error, "That did not work. Try again.")}</p>
        )}

        {isLoading ? (
          <div className="flex items-center justify-center py-12 text-sm text-text-muted">
            <Loader2 className="animate-spin mr-2" size={14} /> Loading templates…
          </div>
        ) : !templates || templates.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 text-center">
            <div className="w-12 h-12 rounded-full bg-surface-2 flex items-center justify-center mb-4">
              <ListChecks size={24} className="text-text-muted" />
            </div>
            <h3 className="text-sm font-medium text-text mb-1">No checklists yet</h3>
            <p className="text-sm text-text-muted">Create one to define a tree of tasks with dependencies.</p>
          </div>
        ) : (
          <div className="grid gap-3">
            {templates.map((t) => (
              <div
                key={t.id}
                className="flex items-center gap-3 p-4 border border-border rounded-lg bg-surface hover:bg-surface-2/50"
              >
                <Link href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/process-checklists/${t.id}`} className="flex-1 min-w-0">
                  <div className="text-sm font-medium text-text">{t.name}</div>
                  {t.description && <div className="text-xs text-text-muted mt-0.5">{t.description}</div>}
                  <div className="text-xs text-text-muted mt-1">
                    {t._count.items} item{t._count.items === 1 ? "" : "s"} · {t._count.runs} run
                    {t._count.runs === 1 ? "" : "s"}
                  </div>
                </Link>
                <Refused reason={runRefused}><button
                  onClick={() => void handleStart(t.id)}
                  disabled={startRun.isPending || t._count.items === 0 || runRefused !== undefined}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs rounded border border-accent/40 text-accent hover:bg-accent/10 disabled:opacity-40"
                  title={runRefused ?? (t._count.items === 0 ? "Add at least one item before running" : "Start a new run")}
                >
                  <Play size={12} /> Start run
                </button></Refused>
                {deleteRefusal(t.createdById) === undefined && (
                  <button
                    type="button"
                    aria-label={`Delete ${t.name}`}
                    onClick={() => {
                      if (confirm(`Delete "${t.name}"? Active runs are kept.`))
                        deleteMut.mutate(t.id);
                    }}
                    className="text-text-muted hover:text-danger p-1.5"
                  >
                    <Trash2 size={14} />
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
