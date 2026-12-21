"use client";

/**
 * Read-only detail page for a FormProcessTemplate.
 *
 * Authors land here when they want to review what they built — no editing on
 * this page (template editing is via MCP / spec-from-JSON for now). The
 * visualization is the centerpiece; the surrounding metadata is here so
 * "what does this template do?" is answerable without leaving the page.
 */

import Link from "next/link";
import { useMemo } from "react";
import { useParams, useRouter } from "next/navigation";
import { ArrowLeft, Workflow, Clock, Hourglass, FileText, AlertTriangle, Pencil, Copy, Table as TableIcon, Loader2 } from "lucide-react";
import {
  useFormProcessTemplate,
  useSetFormProcessTemplateStatus,
  useCloneFormProcessTemplate,
  usePublishFormProcessTemplate,
} from "../../../../../../src/hooks/useFormProcess";
import { useForms } from "../../../../../../src/hooks/useForms";
import { useMe, useMemberNames, useWorkspaceBySlug } from "../../../../../../src/hooks/useWorkspace";
import { useChecklistTemplates } from "../../../../../../src/hooks/useProcessChecklists";
import { useProcessTemplates } from "../../../../../../src/hooks/useProcessTemplates";
import { useMyCapabilities } from "../../../../../../src/hooks/useCapabilities";
import { ProcessDagViz } from "../../../../../../src/components/form-process/ProcessDagViz";

type FormProcessTemplate = {
  createdById?: string | null;
  id: string;
  workspaceId: string;
  name: string;
  nameAr?: string | null;
  description?: string | null;
  status: "DRAFT" | "PUBLISHED" | "ARCHIVED";
  version?: number;
  triggerFormId: string;
  triggerFormRef: string;
  masterTableId: string;
  slaHours: number;
  nameTemplate?: string | null;
  slaPolicy?: unknown;
  nodes: any[];
  edges: any[];
  instanceCount: number;
  createdAt: string;
  updatedAt: string;
};

const STATUS_BADGES: Record<string, string> = {
  DRAFT: "bg-surface-2 text-text-muted border-border",
  PUBLISHED: "bg-success/10 text-success border-success/30",
  ARCHIVED: "bg-warning/10 text-warning border-warning/30",
};

export default function FormProcessTemplateDetailPage() {
  const params = useParams<{ workspaceSlug: string; templateId: string }>();
  const router = useRouter();
  const { data: workspace } = useWorkspaceBySlug(params?.workspaceSlug);
  const { data: tpl, isLoading } = useFormProcessTemplate(params?.templateId);
  const caps = useMyCapabilities(workspace?.id);
  const { data: me } = useMe();
  // "own" reaches only processes the person made (spec 081); the server asks the same.
  const canEditProcess = caps.mayChange("edit_processes", (tpl as FormProcessTemplate | undefined)?.createdById, me?.id);
  const canManageStatus = caps.mayChange("manage_process_status", (tpl as FormProcessTemplate | undefined)?.createdById, me?.id);
  const canCreateProcess = caps.hasCapability("create_processes");
  const canTrigger = caps.hasCapability("trigger_processes");
  const setStatusMutation = useSetFormProcessTemplateStatus(params?.templateId);
  const publishMutation = usePublishFormProcessTemplate(params?.templateId);
  const cloneMutation = useCloneFormProcessTemplate(params?.templateId);
  const { data: forms } = useForms(workspace?.id);
  const { data: checklistTemplates } = useChecklistTemplates(workspace?.id);
  // A step's processTemplateId names a project process template, as in the editor.
  const { data: processTemplates } = useProcessTemplates(workspace?.id);
  const names = useMemberNames(workspace?.id);

  const formsById = useMemo(() => {
    const m = new Map<string, { id: string; name: string }>();
    for (const f of (forms ?? []) as { id: string; name: string }[]) {
      m.set(f.id, { id: f.id, name: f.name });
    }
    return m;
  }, [forms]);

  const checklistsById = useMemo(() => {
    const m = new Map<string, { id: string; name: string }>();
    for (const c of checklistTemplates ?? []) {
      m.set(c.id, { id: c.id, name: c.name });
    }
    return m;
  }, [checklistTemplates]);

  const processTemplatesById = useMemo(() => {
    const m = new Map<string, { id: string; name: string }>();
    for (const pt of processTemplates ?? []) m.set(pt.id, { id: pt.id, name: pt.project?.name ?? pt.id });
    return m;
  }, [processTemplates]);

  if (isLoading) {
    return <div className="p-6 text-sm text-text-muted">Loading template…</div>;
  }
  if (!tpl) {
    return <div className="p-6 text-sm text-danger">Template not found.</div>;
  }
  const t = tpl as FormProcessTemplate;

  const triggerForm = formsById.get(t.triggerFormId);

  return (
    <div className="h-full overflow-y-auto">
      <div className="max-w-6xl mx-auto p-6 space-y-6">
        {/* Back nav */}
        <Link
          href={`/${params?.workspaceSlug}/processes`}
          className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-text"
        >
          <ArrowLeft size={14} /> Processes
        </Link>

        {/* Header */}
        <div className="border border-border rounded-xl bg-surface p-5">
          <div className="flex items-start justify-between gap-4 flex-wrap">
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <Workflow size={18} className="text-accent" />
                <h1 className="text-lg font-semibold text-text">{t.name}</h1>
                <span className={`inline-flex items-center text-[10px] px-1.5 py-0.5 rounded border ${STATUS_BADGES[t.status] ?? ""}`}>
                  {t.status}
                </span>
                <span className="inline-flex items-center text-[10px] px-1.5 py-0.5 rounded bg-surface-2 text-text-muted" title="Template version — bumps on every edit">
                  v{t.version ?? 1}
                </span>
              </div>
              {t.nameAr && (
                <p className="text-sm text-text-muted mt-0.5" dir="rtl">{t.nameAr}</p>
              )}
              {t.description && (
                <p className="text-sm text-text-muted mt-2 max-w-3xl">{t.description}</p>
              )}
            </div>
            <div className="text-xs text-text-muted text-right space-y-0.5">
              <div className="flex items-center gap-1 justify-end"><Clock size={11} /> SLA {t.slaHours}h</div>
              <div className="flex items-center gap-1 justify-end"><Hourglass size={11} /> {t.instanceCount} instance(s)</div>
              <div>updated {new Date(t.updatedAt).toLocaleDateString()}</div>
              <div className="pt-2 flex items-center gap-1.5 justify-end flex-wrap">
                {t.status === "PUBLISHED" && canTrigger && (
                  <Link
                    href={`/${params?.workspaceSlug}/processes/templates/${t.id}/trigger`}
                    className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded border border-accent bg-accent/10 text-accent hover:bg-accent/20"
                    title="Launch a new instance from this template"
                  >
                    <Workflow size={11} /> Trigger instance
                  </Link>
                )}
                <Link
                  href={`/${params?.workspaceSlug}/processes/templates/${t.id}/instances/table`}
                  className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded border border-border bg-surface-2 text-text hover:border-accent/40"
                  title="Open the cross-instance grid for this template"
                >
                  <TableIcon size={11} /> View as table
                </Link>
                <Link
                  href={`/${params?.workspaceSlug}/processes/templates/${t.id}/review`}
                  className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded border border-border bg-surface-2 text-text hover:border-accent/40"
                  title="One-page A4 review document"
                >
                  <FileText size={11} /> Review document
                </Link>
                {canEditProcess && (
                  <Link
                    href={`/${params?.workspaceSlug}/processes/templates/${t.id}/edit`}
                    className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded border border-accent bg-accent/10 text-accent hover:bg-accent/20"
                    title={
                      t.status === "DRAFT"
                        ? "Edit this draft"
                        : "Edit in place — saving bumps the template version. In-flight instances are unaffected."
                    }
                  >
                    <Pencil size={11} /> Edit
                  </Link>
                )}
                {canCreateProcess && (
                  <button
                    type="button"
                    onClick={async () => {
                      const r = await cloneMutation.mutateAsync({});
                      router.push(`/${params?.workspaceSlug}/processes/templates/${r.id}/edit`);
                    }}
                    disabled={cloneMutation.isPending}
                    title="Clone as a new DRAFT template — original is unchanged"
                    className="inline-flex items-center gap-1 text-xs px-2 py-1 rounded border border-border bg-surface-2 text-text hover:border-accent/40 disabled:opacity-50"
                  >
                    {cloneMutation.isPending ? <Loader2 size={11} className="animate-spin" /> : <Copy size={11} />}
                    Clone &amp; edit
                  </button>
                )}
                {canManageStatus ? (
                <select
                  value={t.status}
                  onChange={async (e) => {
                    const next = e.target.value as "DRAFT" | "PUBLISHED" | "ARCHIVED";
                    if (next === t.status) return;
                    if (next === "ARCHIVED" && !window.confirm("Archive this template? New instances cannot be triggered until you re-open it.")) {
                      return;
                    }
                    if (next === "DRAFT" && t.status === "PUBLISHED" && !window.confirm("Revert to DRAFT? Trigger pages will block new instances until you publish again.")) {
                      return;
                    }
                    try {
                      await setStatusMutation.mutateAsync(next);
                    } catch (err) {
                      window.alert((err as Error).message);
                    }
                  }}
                  disabled={setStatusMutation.isPending}
                  className="text-xs px-1.5 py-1 rounded border border-border bg-surface-2 text-text focus:outline-none focus:border-accent disabled:opacity-50"
                  title="Change template status"
                >
                  <option value="DRAFT">Draft</option>
                  <option value="PUBLISHED">Published</option>
                  <option value="ARCHIVED">Archived</option>
                </select>
                ) : (
                  <span className="text-[10px] text-text-muted px-1.5 py-1">{t.status}</span>
                )}
              </div>
            </div>
          </div>

          {/* Spec-derived facts that authors usually want to confirm at a glance */}
          <div className="mt-4 grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
            <SpecFact label="Trigger form">
              {triggerForm
                ? <Link href={`/${params?.workspaceSlug}/forms`} className="text-accent hover:underline">{triggerForm.name}</Link>
                : <span className="text-text-muted">{t.triggerFormId.slice(0, 12)}…</span>}
            </SpecFact>
            <SpecFact label="Stages">{t.nodes.length} ({t.nodes.filter(n => n.isTerminal).length} terminal)</SpecFact>
            <SpecFact label="Edges">
              {t.edges.length} ({t.edges.filter(e => e.kind === "back").length} back · {t.edges.filter(e => e.kind === "skip").length} skip)
            </SpecFact>
            {t.nameTemplate && (
              <SpecFact label="Master record name">
                <code className="text-[11px] bg-surface-2 px-1 py-0.5 rounded border border-border">{t.nameTemplate}</code>
              </SpecFact>
            )}
            {t.slaPolicy != null && (
              <SpecFact label="SLA policy">
                <span className="text-text-muted">overridden</span>
              </SpecFact>
            )}
          </div>

          {t.status === "DRAFT" && (
            <div className="mt-4 flex flex-wrap items-start gap-3 text-xs text-warning border border-warning/30 bg-warning/5 rounded-md px-3 py-2">
              <AlertTriangle size={14} className="shrink-0 mt-px" />
              <div className="flex-1 min-w-[200px]">
                This template is still a draft. People cannot start it until it is published.
              </div>
              {canManageStatus && (
                <button
                  type="button"
                  disabled={publishMutation.isPending}
                  onClick={() => publishMutation.mutate()}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-warning/50 bg-warning/10 text-warning hover:bg-warning/20 disabled:opacity-50"
                >
                  {publishMutation.isPending ? <Loader2 size={12} className="animate-spin" /> : null}
                  Publish template
                </button>
              )}
              {publishMutation.isError && (
                <p role="alert" className="w-full text-danger">{(publishMutation.error as Error).message}</p>
              )}
            </div>
          )}
        </div>

        {/* Visualisation */}
        <div className="border border-border rounded-xl bg-surface overflow-hidden">
          <div className="px-5 py-3 border-b border-border flex items-center justify-between">
            <div>
              <h2 className="text-sm font-medium text-text">Flow diagram</h2>
              <p className="text-[11px] text-text-muted mt-0.5">
                Auto-laid out left-to-right. Drag to pan, scroll to zoom.
              </p>
            </div>
          </div>
          <ProcessDagViz
            nodes={t.nodes}
            edges={t.edges}
            triggerNodeRef={t.triggerFormRef}
            formsById={formsById}
            checklistsById={checklistsById}
            processTemplatesById={processTemplatesById}
            names={names}
            height={560}
          />
        </div>
      </div>
    </div>
  );
}

function SpecFact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="border border-border rounded-md bg-surface-2 px-3 py-2">
      <div className="text-[10px] uppercase tracking-wide text-text-muted">{label}</div>
      <div className="text-text mt-0.5">{children}</div>
    </div>
  );
}
