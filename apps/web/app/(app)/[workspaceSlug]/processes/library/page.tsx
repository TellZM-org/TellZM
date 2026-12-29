"use client";

import { useState } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import {
  Plus,
  Workflow,
  Archive,
  ArchiveRestore,
  Copy,
  Trash2,
  AlertTriangle,
  Clock,
  Grid3x3,
  Briefcase,
  FileEdit,
} from "lucide-react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { useWorkspaceBySlug } from "../../../../../src/hooks/useWorkspace";
import {
  useProcessTemplates,
  useUpdateProcessTemplate,
  useDeleteProcessTemplate,
  useCloneProcessTemplate,
  type ProcessTemplateRow,
} from "../../../../../src/hooks/useProcessTemplates";
import { useFormProcessTemplates } from "../../../../../src/hooks/useFormProcess";
import { useChecklistTemplates, useStartChecklistRun } from "../../../../../src/hooks/useProcessChecklists";
import { useMyCapabilities } from "../../../../../src/hooks/useCapabilities";
import { Refused } from "../../../../../src/components/access/ViewOnly";
import { NO_NEW_PROJECTS, NO_NEW_RUNS } from "../../../../../src/lib/right-reasons";
import { ApiError } from "../../../../../src/lib/api-client";
import { useMe } from "../../../../../src/hooks/useWorkspace";
import { useProcessStore } from "../../../../../src/stores/process.store";
import { HealthIndicator } from "../../../../../src/components/process/HealthIndicator";
import { MarkAsProcessWizard } from "../../../../../src/components/process/MarkAsProcessWizard";
import { NewProcessDialog } from "../../../../../src/components/process/NewProcessDialog";
import { ProcessLibraryFilters } from "../../../../../src/components/process/ProcessLibraryFilters";
import { ListChecks, Play } from "lucide-react";
import { withAccess } from "../../../../../src/components/access/withAccess";

type FormProcessTemplateRow = {
  id: string;
  name: string;
  status: "DRAFT" | "PUBLISHED" | "ARCHIVED";
  slaHours: number;
  nodeCount: number;
  instanceCount: number;
};

const FP_STATUS_BADGES: Record<string, string> = {
  DRAFT: "bg-surface-2 text-text-muted border-border",
  PUBLISHED: "bg-success/10 text-success border-success/30",
  ARCHIVED: "bg-warning/10 text-warning border-warning/30",
};

function ProcessLibraryPage() {
  const params = useParams<{ workspaceSlug: string }>();
  const router = useRouter();
  const { data: workspace } = useWorkspaceBySlug(params?.workspaceSlug);
  const workspaceId = workspace?.id ?? "";
  const { hasCapability, mayCreateProjects, isSuccess: isRightsKnown } = useMyCapabilities(workspaceId || undefined);
  // Running a process copies its project; running a checklist starts a process.
  const cloneRefused = isRightsKnown && !mayCreateProjects ? NO_NEW_PROJECTS : undefined;
  const runRefused = isRightsKnown && !hasCapability("trigger_processes") ? NO_NEW_RUNS : undefined;
  const canCreateProcess = hasCapability("create_processes");

  const filters = useProcessStore((s) => s.filters);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [newProcessOpen, setNewProcessOpen] = useState(false);
  const { data: me } = useMe();
  const { data: checklistTemplates } = useChecklistTemplates(workspaceId);
  const startChecklistRun = useStartChecklistRun();

  const { data: templates, isLoading } = useProcessTemplates(workspaceId, {
    archived: filters.archived,
    teamId: filters.teamId ?? undefined,
    cadence: filters.cadence ?? undefined,
    sort: filters.sort,
    order: filters.order,
  });
  const { data: fpData, isLoading: fpLoading } = useFormProcessTemplates(workspaceId);
  const fpTemplates = (fpData ?? []) as FormProcessTemplateRow[];
  const updateMutation = useUpdateProcessTemplate(workspaceId);
  const deleteMutation = useDeleteProcessTemplate(workspaceId);
  const cloneMutation = useCloneProcessTemplate(workspaceId);

  const archive = (t: ProcessTemplateRow) =>
    updateMutation.mutate({ id: t.id, data: { archivedAt: new Date().toISOString() } });
  const unarchive = (t: ProcessTemplateRow) =>
    updateMutation.mutate({ id: t.id, data: { archivedAt: null } });
  const unmark = (t: ProcessTemplateRow) => {
    if (
      confirm(
        `Unmark "${t.project.name}" as a process? The project and all its data will be preserved, but it will leave the Process Library and lose dashboard tracking.`,
      )
    ) {
      deleteMutation.mutate(t.id);
    }
  };
  const clone = async (t: ProcessTemplateRow) => {
    const result = await cloneMutation.mutateAsync({ id: t.id });
    router.push(`/${params!.workspaceSlug}/projects/${result.slug}`);
  };

  const refusal = updateMutation.error ?? deleteMutation.error ?? cloneMutation.error;

  return (
    <div className="p-6 max-w-7xl mx-auto">
      {refusal && (
        <p role="alert" className="mb-4 text-sm text-danger">
          {refusal instanceof ApiError ? refusal.message : "That did not work. Try again."}
        </p>
      )}
      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <div>
          <div className="flex items-center gap-2">
            <Workflow size={20} className="text-accent" />
            <h1 className="text-2xl font-semibold text-text">Process Library</h1>
          </div>
          <p className="text-sm text-text-muted mt-1">
            Standardize your repeatable work. Mark a project as a process to track its health,
            cycle time, and error rate over time.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href={`/${params!.workspaceSlug}/processes/my-activities`}
            className="flex items-center gap-1.5 px-3 py-1.5 text-sm border border-border rounded text-text-muted hover:text-text hover:border-accent"
          >
            <Briefcase size={14} /> My Activities
          </Link>
          {runRefused === undefined && <Link
            href={`/${params!.workspaceSlug}/processes/drafts`}
            className="flex items-center gap-1.5 px-3 py-1.5 text-sm border border-border rounded text-text-muted hover:text-text hover:border-accent"
          >
            <FileEdit size={14} /> Drafts
          </Link>}
          <Link
            href={`/${params!.workspaceSlug}/processes/responsibility-matrix`}
            className="flex items-center gap-1.5 px-3 py-1.5 text-sm border border-border rounded text-text-muted hover:text-text hover:border-accent"
          >
            <Grid3x3 size={14} /> Responsibility matrix
          </Link>
          {canCreateProcess && (
            <>
              <button
                onClick={() => setWizardOpen(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 text-sm border border-border text-text-muted rounded hover:text-text hover:border-accent"
                title="Wrap an existing project as a process step (project-led)"
              >
                <Briefcase size={14} /> Mark project as process
              </button>
              <button
                onClick={() => setNewProcessOpen(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 text-sm bg-accent text-white rounded hover:bg-accent-hover"
              >
                <Plus size={14} /> New process
              </button>
            </>
          )}
        </div>
      </div>

      {/* ── Section: Processes (form-led orchestrators — the unified surface) ── */}
      <div className="mb-10">
        <div className="flex items-center justify-between mb-3">
          <div>
            <h2 className="text-base font-semibold text-text inline-flex items-center gap-2">
              <Workflow size={16} className="text-accent" /> Processes
            </h2>
            <p className="text-xs text-text-muted mt-0.5">
              Several stages in a row: forms, projects and checklists, each with its own owner. Open one to start it. People can start it once it is published.
            </p>
          </div>
        </div>
        {fpLoading ? (
          <div className="text-sm text-text-muted py-4">Loading…</div>
        ) : fpTemplates.length === 0 ? (
          <div className="border border-dashed border-border rounded-lg p-6 text-center">
            <p className="text-xs text-text-muted">
              {canCreateProcess ? "No processes yet. Create the first one with New process above." : "No processes yet."}
            </p>
          </div>
        ) : (
          <div className="border border-border rounded-lg overflow-hidden">
            <table className="w-full">
              <thead className="bg-surface-2 border-b border-border">
                <tr className="text-left text-[11px] uppercase tracking-wide text-text-muted">
                  <th className="px-3 py-2 font-medium">Template</th>
                  <th className="px-3 py-2 font-medium">Status</th>
                  <th className="px-3 py-2 font-medium text-center">Stages</th>
                  <th className="px-3 py-2 font-medium">SLA</th>
                  <th className="px-3 py-2 font-medium text-center">Instances</th>
                </tr>
              </thead>
              <tbody>
                {fpTemplates.map((t) => (
                  <tr key={t.id} className="border-b border-border last:border-b-0 hover:bg-surface-2/50">
                    <td className="px-3 py-2.5">
                      <Link
                        href={`/${params!.workspaceSlug}/processes/templates/${t.id}`}
                        className="text-sm text-text font-medium hover:text-accent"
                      >
                        {t.name}
                      </Link>
                    </td>
                    <td className="px-3 py-2.5">
                      <span className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] border ${FP_STATUS_BADGES[t.status] ?? FP_STATUS_BADGES["DRAFT"]}`}>
                        {t.status}
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-center text-sm text-text tabular-nums">
                      {t.nodeCount}
                    </td>
                    <td className="px-3 py-2.5">
                      <span className="inline-flex items-center gap-1 text-xs text-text">
                        <Clock size={11} className="text-text-muted" />
                        {t.slaHours}h
                      </span>
                    </td>
                    <td className="px-3 py-2.5 text-center text-sm text-text tabular-nums">
                      {t.instanceCount}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* ── Section: Building blocks (project processes + checklists) ── */}
      <div className="mb-3">
        <h2 className="text-base font-semibold text-text inline-flex items-center gap-2">
          <Briefcase size={16} className="text-accent" /> Building blocks
        </h2>
        <p className="text-xs text-text-muted mt-0.5">
          Reusable steps you drag onto a process canvas — or run on their own.
        </p>
      </div>

      {/* Filter bar (for project-led templates) */}
      <div className="mb-4">
        <ProcessLibraryFilters workspaceId={workspaceId} />
      </div>

      {/* Project-led process templates */}
      <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted mb-2">
        Project processes
      </h3>
      {isLoading ? (
        <div className="text-sm text-text-muted py-8 text-center">Loading…</div>
      ) : !templates || templates.length === 0 ? (
        <EmptyLibrary onMark={() => setWizardOpen(true)} archived={filters.archived} />
      ) : (
        <div className="border border-border rounded-lg overflow-hidden">
          <table className="w-full">
            <thead className="bg-surface-2 border-b border-border">
              <tr className="text-left text-[11px] uppercase tracking-wide text-text-muted">
                <th className="px-3 py-2 font-medium">Process</th>
                <th className="px-3 py-2 font-medium">Owner team</th>
                <th className="px-3 py-2 font-medium">Cadence</th>
                <th className="px-3 py-2 font-medium">SLA</th>
                <th className="px-3 py-2 font-medium">Health</th>
                <th className="px-3 py-2 font-medium text-center">Active</th>
                <th className="px-3 py-2 font-medium text-center">Overdue</th>
                <th className="px-3 py-2 font-medium text-center">Errors 30d</th>
                <th className="px-3 py-2"></th>
              </tr>
            </thead>
            <tbody>
              {templates.map((t) => (
                <tr key={t.id} className="border-b border-border last:border-b-0 hover:bg-surface-2/50">
                  <td className="px-3 py-2.5">
                    <Link
                      href={`/${params!.workspaceSlug}/processes/${t.id}`}
                      className="text-sm text-text font-medium hover:text-accent"
                    >
                      {t.project.name}
                    </Link>
                  </td>
                  <td className="px-3 py-2.5">
                    <span
                      className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded text-xs"
                      style={{
                        backgroundColor: (t.ownerTeam.color ?? "#7C6FF7") + "22",
                        color: t.ownerTeam.color ?? "#7C6FF7",
                      }}
                    >
                      {t.ownerTeam.name}
                    </span>
                  </td>
                  <td className="px-3 py-2.5">
                    <span className="text-xs text-text">
                      {t.cadence.replace("_", " ").toLowerCase()}
                    </span>
                    {t.cadenceFreeText && (
                      <div className="text-[10px] text-text-muted">{t.cadenceFreeText}</div>
                    )}
                  </td>
                  <td className="px-3 py-2.5">
                    <span className="inline-flex items-center gap-1 text-xs text-text">
                      <Clock size={11} className="text-text-muted" />
                      {t.slaHours}h
                    </span>
                  </td>
                  <td className="px-3 py-2.5">
                    <HealthIndicator pct={t.healthPct} totalTasks={t.totalTasks} />
                  </td>
                  <td className="px-3 py-2.5 text-center text-sm text-text tabular-nums">
                    {t.activeInstanceCount}
                  </td>
                  <td className="px-3 py-2.5 text-center">
                    {t.overdueInstanceCount > 0 ? (
                      <span className="inline-flex items-center gap-1 text-sm text-danger tabular-nums">
                        <AlertTriangle size={11} />
                        {t.overdueInstanceCount}
                      </span>
                    ) : (
                      <span className="text-sm text-text-muted tabular-nums">0</span>
                    )}
                  </td>
                  <td className="px-3 py-2.5 text-center text-sm text-text-muted tabular-nums">
                    {Math.round(t.errorRate30d * 100)}%
                  </td>
                  <td className="px-3 py-2.5 text-right">
                    <RowActions
                      onClone={() => clone(t)}
                      cloneRefused={cloneRefused}
                      onArchive={t.mayChange === false ? undefined : () => (filters.archived ? unarchive(t) : archive(t))}
                      onUnmark={t.mayChange === false || !hasCapability("delete_processes") ? undefined : () => unmark(t)}
                      archived={filters.archived}
                      name={t.project.name}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Checklists building block library */}
      <div className="mt-8">
        <div className="flex items-center justify-between mb-2">
          <h3 className="text-xs font-semibold uppercase tracking-wide text-text-muted inline-flex items-center gap-1.5">
            <ListChecks size={11} /> Checklists
          </h3>
          <Link
            href={`/${params!.workspaceSlug}/process-checklists`}
            className="text-[11px] text-text-muted hover:text-accent"
          >
            Manage →
          </Link>
        </div>
        {!checklistTemplates || checklistTemplates.length === 0 ? (
          <div className="border border-dashed border-border rounded-lg p-4 text-center">
            <p className="text-[11px] text-text-muted">
              No checklists yet — go to{" "}
              <Link href={`/${params!.workspaceSlug}/process-checklists`} className="text-accent hover:underline">
                Checklists
              </Link>{" "}
              to author a tree of tasks.
            </p>
          </div>
        ) : (
          <div className="border border-border rounded-lg overflow-hidden">
            <table className="w-full">
              <thead className="bg-surface-2 border-b border-border">
                <tr className="text-left text-[11px] uppercase tracking-wide text-text-muted">
                  <th className="px-3 py-2 font-medium">Checklist</th>
                  <th className="px-3 py-2 font-medium text-center">Items</th>
                  <th className="px-3 py-2 font-medium text-center">Runs</th>
                  <th className="px-3 py-2 font-medium"></th>
                </tr>
              </thead>
              <tbody>
                {checklistTemplates.map((c) => (
                  <tr key={c.id} className="border-b border-border last:border-b-0 hover:bg-surface-2/50">
                    <td className="px-3 py-2.5">
                      <Link
                        href={`/${params!.workspaceSlug}/process-checklists/${c.id}`}
                        className="text-sm text-text font-medium hover:text-accent"
                      >
                        {c.name}
                      </Link>
                      {c.description && (
                        <div className="text-[11px] text-text-muted">{c.description}</div>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-center text-sm text-text tabular-nums">
                      {c._count.items}
                    </td>
                    <td className="px-3 py-2.5 text-center text-sm text-text-muted tabular-nums">
                      {c._count.runs}
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <Refused reason={runRefused}><button
                        onClick={async () => {
                          if (c._count.items === 0) return;
                          const r = await startChecklistRun.mutateAsync(c.id);
                          router.push(`/${params!.workspaceSlug}/process-checklist-runs/${r.runId}`);
                        }}
                        disabled={c._count.items === 0 || startChecklistRun.isPending || runRefused !== undefined}
                        className="inline-flex items-center gap-1 px-2 py-1 text-xs rounded border border-accent/40 text-accent hover:bg-accent/10 disabled:opacity-40"
                        title={runRefused ?? (c._count.items === 0 ? "Add items first" : "Start a run")}
                      >
                        <Play size={10} /> Run
                      </button></Refused>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <MarkAsProcessWizard
        workspaceId={workspaceId}
        open={wizardOpen}
        onClose={() => setWizardOpen(false)}
      />

      {workspaceId && me && (
        <NewProcessDialog
          workspaceId={workspaceId}
          ownerUserId={me.id}
          open={newProcessOpen}
          onClose={() => setNewProcessOpen(false)}
          onCreated={(templateId) => {
            setNewProcessOpen(false);
            router.push(`/${params!.workspaceSlug}/processes/templates/${templateId}/edit`);
          }}
        />
      )}
    </div>
  );
}

function RowActions({
  onClone,
  cloneRefused,
  onArchive,
  onUnmark,
  archived,
  name,
}: {
  name?: string;
  onClone: () => void;
  cloneRefused?: string;
  onArchive?: () => void;
  onUnmark?: () => void;
  archived: boolean;
}) {
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          aria-label={name ? `Actions for ${name}` : "Actions"}
          className="px-2 py-1 text-xs text-text-muted hover:text-text"
        >
          ⋯
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          align="end"
          sideOffset={4}
          className="bg-surface border border-border rounded-lg shadow-lg p-1 z-50 min-w-[180px]"
        >
          {!archived && (
            <DropdownMenu.Item
              onClick={onClone}
              disabled={cloneRefused !== undefined}
              className="flex items-center gap-2 px-2 py-1.5 text-sm text-text rounded-md hover:bg-surface-2 cursor-pointer outline-none data-[disabled]:cursor-default data-[disabled]:text-text-muted"
            >
              <Copy size={14} className="shrink-0" />
              <span>
                Run this process
                {cloneRefused && <span className="block max-w-[200px] text-xs">{cloneRefused}</span>}
              </span>
            </DropdownMenu.Item>
          )}
          {onArchive && (
            <DropdownMenu.Item
              onClick={onArchive}
              className="flex items-center gap-2 px-2 py-1.5 text-sm text-text rounded-md hover:bg-surface-2 cursor-pointer outline-none"
            >
              {archived ? <ArchiveRestore size={14} /> : <Archive size={14} />}
              {archived ? "Unarchive" : "Archive"}
            </DropdownMenu.Item>
          )}
          {onUnmark && (
            <>
              <DropdownMenu.Separator className="h-px bg-border my-1" />
              <DropdownMenu.Item
                onClick={onUnmark}
                className="flex items-center gap-2 px-2 py-1.5 text-sm text-danger rounded-md hover:bg-surface-2 cursor-pointer outline-none"
              >
                <Trash2 size={14} /> Unmark as process
              </DropdownMenu.Item>
            </>
          )}
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}

function EmptyLibrary({ onMark, archived }: { onMark: () => void; archived: boolean }) {
  if (archived) {
    return (
      <div className="text-center py-16 text-text-muted">
        <Archive size={32} className="mx-auto mb-3 opacity-40" />
        <p className="text-sm">No archived processes.</p>
      </div>
    );
  }
  return (
    <div className="text-center py-16 border border-dashed border-border rounded-lg">
      <Workflow size={32} className="mx-auto mb-3 text-text-muted opacity-40" />
      <h2 className="text-sm font-medium text-text mb-1">No processes yet</h2>
      <p className="text-xs text-text-muted mb-4 max-w-sm mx-auto">
        Promote a repeatable project to a process template to start tracking its standardization,
        cycle time, and error rate.
      </p>
      <button
        onClick={onMark}
        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm bg-accent text-white rounded hover:bg-accent-hover"
      >
        <Plus size={14} /> Mark a project as process
      </button>
    </div>
  );
}

export default withAccess({ capability: "view_processes" }, ProcessLibraryPage);
