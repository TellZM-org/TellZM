"use client";

import { Fragment, useState } from "react";
import Link from "next/link";
import * as Dialog from "@radix-ui/react-dialog";
import { Loader2, ExternalLink, ClipboardList, Folder, Workflow, Calendar, FileText, Trash2 } from "lucide-react";
import type { AppPart, AppPartKind, AppSummary } from "@axon/shared-types";
import { useAppInstance, useUpdateInstance, useDeleteInstance, useInstanceDeletionPreview } from "../../hooks/useAppInstances";
import { useAppBuilder } from "../../hooks/useAppBuilder";
import { useForm } from "../../hooks/useForms";
import { useRouter } from "next/navigation";
import { useCompanySlug } from "../../hooks/useCompanySlug";
import { errorText } from "../../lib/api-client";
import { keptText, kindText, recordText, type NameOf } from "../../lib/closed-app-parts";
import { useToast } from "../ui/Toast";
import { DeletionPreview } from "./DeletionPreview";

type Primitives = {
  formSubmission: { id: string; values: Record<string, unknown>; createdAt: string } | null;
  project: { id: string; name: string; sections?: Array<{ id: string; name: string; _count?: { tasks: number } }> } | null;
  processInstance: { id: string; status: string; template?: { name: string }; activeNodeRefs?: unknown } | null;
  calendarEvents: Array<{ id: string; title: string; startDate: string; endDate: string | null }>;
  page: { id: string; title: string } | null;
};

const STATUS_OPTIONS: Array<{ value: "active" | "completed" | "archived"; label: string; color: string }> = [
  { value: "active", label: "Active", color: "var(--color-info)" },
  { value: "completed", label: "Completed", color: "var(--color-success)" },
  { value: "archived", label: "Archived", color: "var(--color-text-muted)" },
];

/**
 * Per-instance page composing all artefacts on one cohesive screen.
 * Tabs only show for non-null pointer fields. Each tab has an "Open in <feature>"
 * link back to the standalone primitive view (FR-012).
 */
export function AppInstancePage({
  workspaceSlug,
  app,
  instanceId,
}: {
  workspaceSlug: string;
  app: AppSummary;
  instanceId: string;
}) {
  const companySlug = useCompanySlug();
  const { data, isLoading, error } = useAppInstance(app.id, instanceId);
  const updateInstance = useUpdateInstance(app.id);
  const router = useRouter();
  const [isDeleting, setIsDeleting] = useState(false);
  const [tab, setTab] = useState<"summary" | "project" | "process" | "calendar" | "page">("summary");

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-64">
        <Loader2 size={20} className="animate-spin text-[var(--color-text-muted)]" />
      </div>
    );
  }
  if (error || !data) {
    return (
      <div className="flex items-center justify-center h-64 text-sm text-[var(--color-danger)]">
        Failed to load: {error instanceof Error ? error.message : "unknown error"}
      </div>
    );
  }

  const { instance } = data;
  const primitives = data.primitives as unknown as Primitives;

  const tabs: Array<{ key: typeof tab; label: string; icon: typeof Folder; visible: boolean }> = [
    { key: "summary", label: "Summary", icon: ClipboardList, visible: true },
    { key: "project", label: "Project", icon: Folder, visible: !!primitives.project },
    { key: "process", label: "Process", icon: Workflow, visible: !!primitives.processInstance },
    { key: "calendar", label: "Calendar", icon: Calendar, visible: primitives.calendarEvents.length > 0 },
    { key: "page", label: "Page", icon: FileText, visible: !!primitives.page },
  ];

  return (
    <div className="flex flex-col h-full overflow-hidden">
      {/* Header */}
      <div className="flex items-center gap-3 px-6 py-4 border-b border-[var(--color-border)]">
        <div className="flex-1 min-w-0">
          {instance.name === null ? (
            <h1 className="text-lg font-medium text-text-muted">{recordText(instance)}</h1>
          ) : (
            <input
              value={instance.name}
              onChange={(e) =>
                updateInstance.mutate({ id: instance.id, input: { name: e.target.value } })
              }
              className="w-full bg-transparent text-2xl font-semibold focus:outline-none focus:ring-2 focus:ring-[var(--color-accent)] rounded px-1 -mx-1"
              maxLength={200}
            />
          )}
          <div className="flex items-center gap-2 mt-1 text-xs text-[var(--color-text-muted)]">
            <span>Instance · {new Date(instance.createdAt).toLocaleString()}</span>
          </div>
        </div>

        <select
          value={instance.status}
          onChange={(e) =>
            updateInstance.mutate({
              id: instance.id,
              input: { status: e.target.value as "active" | "completed" | "archived" },
            })
          }
          className="px-3 py-1 text-sm bg-[var(--color-surface)] border border-[var(--color-border)] rounded"
        >
          {STATUS_OPTIONS.map((s) => (
            <option key={s.value} value={s.value}>{s.label}</option>
          ))}
        </select>

        {app.canEdit && (
          <button
            type="button"
            onClick={() => setIsDeleting(true)}
            className="p-1.5 rounded text-[var(--color-text-muted)] hover:text-[var(--color-danger)] hover:bg-[var(--color-danger)]/10"
            title="Delete this record"
          >
            <Trash2 size={14} />
          </button>
        )}
      </div>

      {updateInstance.error && (
        <p role="alert" className="px-6 py-2 text-sm text-danger">{errorText(updateInstance.error, "The change was not saved. Try again.")}</p>
      )}

      {isDeleting && (
        <DeleteRecordDialog
          appId={app.id}
          instanceId={instance.id}
          name={instance.name}
          nameOf={namesOfPrimitives(primitives)}
          onClose={() => setIsDeleting(false)}
          onDeleted={() => router.push(`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/apps/${app.slug}`)}
        />
      )}

      {/* Tabs */}
      <div className="flex items-center gap-1 px-6 border-b border-[var(--color-border)]">
        {tabs.filter((t) => t.visible).map((t) => {
          const Icon = t.icon;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              className={`flex items-center gap-1.5 px-3 py-2 text-sm border-b-2 ${
                tab === t.key
                  ? "border-[var(--color-accent)] text-[var(--color-text)]"
                  : "border-transparent text-[var(--color-text-muted)] hover:text-[var(--color-text)]"
              }`}
            >
              <Icon size={13} />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* Tab content */}
      <div className="flex-1 overflow-auto p-6">
        {tab === "summary" && (
          <SummaryTab primitives={primitives} appId={app.id} closedKinds={instance.closedKinds ?? []} />
        )}
        {tab === "project" && primitives.project && (
          <ProjectTab project={primitives.project} workspaceSlug={workspaceSlug} />
        )}
        {tab === "process" && primitives.processInstance && (
          <ProcessTab pi={primitives.processInstance} workspaceSlug={workspaceSlug} />
        )}
        {tab === "calendar" && (
          <CalendarTab events={primitives.calendarEvents} workspaceSlug={workspaceSlug} />
        )}
        {tab === "page" && primitives.page && (
          <PageTab page={primitives.page} workspaceSlug={workspaceSlug} />
        )}
      </div>
    </div>
  );
}

// ─── Deleting the record ─────────────────────────────────────────────────

function namesOfPrimitives({ project, processInstance, calendarEvents, page }: Primitives): NameOf {
  return ({ kind, id }: AppPart) => {
    if (kind === "PROJECT") return project?.name;
    if (kind === "PAGE") return page?.title;
    if (kind === "PROCESS_INSTANCE") return processInstance?.template?.name;
    return kind === "CALENDAR_EVENT" ? calendarEvents.find((event) => event.id === id)?.title : undefined;
  };
}

function DeleteRecordDialog({ appId, instanceId, name, nameOf, onClose, onDeleted }: {
  appId: string;
  instanceId: string;
  name: string | null;
  nameOf: NameOf;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const [withParts, setWithParts] = useState(false);
  const cascade = withParts ? "all" : "none";
  const preview = useInstanceDeletionPreview(appId, instanceId, cascade, true);
  const deleteInstance = useDeleteInstance(appId);
  const { toast } = useToast();
  const remove = () =>
    deleteInstance.mutate({ id: instanceId, cascadePrimitives: cascade }, {
      onSuccess: ({ keptPrimitives }) => {
        const kept = keptText(keptPrimitives, nameOf);
        if (kept !== null) toast("info", `The record was deleted. ${kept}`);
        onDeleted();
      },
    });
  return (
    <Dialog.Root open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/60" />
        <Dialog.Content
          aria-describedby={undefined}
          className="fixed left-1/2 top-1/2 z-50 max-h-[85vh] w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-lg border border-border bg-surface p-6 shadow-2xl focus:outline-none"
        >
          <Dialog.Title className="mb-4 text-base font-semibold text-text">{name === null ? "Delete this record?" : `Delete “${name}”?`}</Dialog.Title>
          <label className="mb-3 flex cursor-pointer items-start gap-2 text-sm text-text">
            <input type="checkbox" checked={withParts} onChange={(e) => setWithParts(e.target.checked)} className="mt-1" />
            Also delete what it points to, as far as you may delete it
          </label>
          <DeletionPreview preview={preview} nameOf={nameOf} />
          {deleteInstance.error && <p role="alert" className="mb-2 text-sm text-danger">{errorText(deleteInstance.error, "Delete failed")}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className="rounded-md border border-border px-4 py-2 text-sm text-text hover:bg-surface-2">Cancel</button>
            <button
              type="button"
              onClick={remove}
              disabled={!preview.isSuccess || deleteInstance.isPending}
              className="rounded-md bg-danger px-4 py-2 text-sm text-white hover:opacity-90 disabled:opacity-50"
            >
              {deleteInstance.isPending ? "Deleting…" : "Delete record"}
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

// ─── Tab content widgets ─────────────────────────────────────────────────

const CLOSED_STATS: { kind: AppPartKind; label: string; icon: typeof Folder }[] = [
  { kind: "PROJECT", label: "Project", icon: Folder },
  { kind: "PROCESS_INSTANCE", label: "Process", icon: Workflow },
  { kind: "CALENDAR_EVENT", label: "Calendar events", icon: Calendar },
  { kind: "PAGE", label: "Page", icon: FileText },
];

function SummaryTab({ primitives, appId, closedKinds }: { primitives: Primitives; appId: string; closedKinds: AppPartKind[] }) {
  const sub = primitives.formSubmission;
  const { data: appDetail } = useAppBuilder(appId);
  const formComponent = appDetail?.components.find((c) => c.kind === "FORM");
  const { data: formDef } = useForm(formComponent?.primitiveId ?? undefined);
  const formFields = (formDef as { fields?: Array<{ key: string; label: string }> } | undefined)?.fields ?? [];
  const labelByKey = new Map(formFields.map((f) => [f.key, f.label]));
  return (
    <div className="max-w-3xl space-y-4">
      <h3 className="text-sm uppercase tracking-wide text-[var(--color-text-muted)]">Submission</h3>
      {sub ? (
        <div className="border border-[var(--color-border)] rounded p-4">
          <div className="text-xs text-[var(--color-text-muted)] mb-2">
            Submitted {new Date(sub.createdAt).toLocaleString()}
          </div>
          <dl className="grid grid-cols-[200px_1fr] gap-y-1 text-sm">
            {Object.entries(sub.values)
              .filter(([k]) => !k.startsWith("_"))
              .slice(0, 20)
              .map(([k, v]) => (
              <Fragment key={k}>
                <dt className="text-[var(--color-text-muted)] truncate">{labelByKey.get(k) ?? k}</dt>
                <dd className="truncate">{String(v ?? "—")}</dd>
              </Fragment>
            ))}
          </dl>
        </div>
      ) : (
        <div className="text-sm text-[var(--color-text-muted)]">
          {closedKinds.includes("FORM_SUBMISSION") ? "The form answer is closed to you." : "No form submission attached."}
        </div>
      )}

      {/* Quick stats */}
      <h3 className="text-sm uppercase tracking-wide text-[var(--color-text-muted)] mt-6">Linked artefacts</h3>
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        {primitives.project && (
          <Stat label="Project" value={primitives.project.name} icon={Folder} />
        )}
        {primitives.processInstance && (
          <Stat label="Process" value={primitives.processInstance.template?.name ?? "Process"} icon={Workflow} />
        )}
        {primitives.calendarEvents.length > 0 && (
          <Stat label="Calendar events" value={`${primitives.calendarEvents.length} scheduled`} icon={Calendar} />
        )}
        {primitives.page && (
          <Stat label="Page" value={primitives.page.title} icon={FileText} />
        )}
        {CLOSED_STATS.filter(({ kind }) => closedKinds.includes(kind)).map(({ kind, label, icon }) => (
          <Stat key={kind} label={label} value="Closed to you" icon={icon} />
        ))}
      </div>
      {closedKinds.length > 0 && (
        <p className="text-sm text-text-muted">
          This record points to something you cannot open ({closedKinds.map((kind) => kindText(kind)).join(", ")}), so its name and details are not shown.
        </p>
      )}
    </div>
  );
}

function Stat({ label, value, icon: Icon }: { label: string; value: string; icon: typeof Folder }) {
  return (
    <div className="border border-[var(--color-border)] rounded p-3">
      <div className="flex items-center gap-1.5 text-xs text-[var(--color-text-muted)]">
        <Icon size={11} />
        {label}
      </div>
      <div className="mt-1 text-sm font-medium truncate">{value}</div>
    </div>
  );
}

function ProjectTab({
  project,
  workspaceSlug,
}: {
  project: { id: string; name: string; sections?: Array<{ id: string; name: string; _count?: { tasks: number } }> };
  workspaceSlug: string;
}) {
  const companySlug = useCompanySlug();
  return (
    <div className="max-w-3xl">
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-lg font-medium">{project.name}</h3>
        <Link
          href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/projects/${project.id}`}
          className="flex items-center gap-1 text-sm text-[var(--color-accent)] hover:underline"
        >
          <ExternalLink size={12} />
          Open in Projects
        </Link>
      </div>
      {project.sections && project.sections.length > 0 ? (
        <div className="space-y-2">
          {project.sections.map((s) => (
            <div key={s.id} className="flex items-center justify-between p-2 border border-[var(--color-border)] rounded">
              <span className="text-sm">{s.name}</span>
              <span className="text-xs text-[var(--color-text-muted)]">
                {s._count?.tasks ?? 0} tasks
              </span>
            </div>
          ))}
        </div>
      ) : (
        <div className="text-sm text-[var(--color-text-muted)]">No sections yet.</div>
      )}
    </div>
  );
}

function ProcessTab({
  pi,
  workspaceSlug,
}: {
  pi: { id: string; status: string; template?: { name: string }; activeNodeRefs?: unknown };
  workspaceSlug: string;
}) {
  const companySlug = useCompanySlug();
  const activeNodes = Array.isArray(pi.activeNodeRefs) ? pi.activeNodeRefs : [];
  return (
    <div className="max-w-3xl">
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-lg font-medium">{pi.template?.name ?? "Process"}</h3>
        <Link
          href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/processes/instances/${pi.id}/process`}
          className="flex items-center gap-1 text-sm text-[var(--color-accent)] hover:underline"
        >
          <ExternalLink size={12} />
          Open in Processes
        </Link>
      </div>
      <div className="grid grid-cols-2 gap-3 max-w-md">
        <div className="border border-[var(--color-border)] rounded p-3">
          <div className="text-xs text-[var(--color-text-muted)]">Status</div>
          <div className="text-sm font-medium mt-1">{pi.status}</div>
        </div>
        <div className="border border-[var(--color-border)] rounded p-3">
          <div className="text-xs text-[var(--color-text-muted)]">Active nodes</div>
          <div className="text-sm font-medium mt-1">{activeNodes.length}</div>
        </div>
      </div>
    </div>
  );
}

function CalendarTab({
  events,
  workspaceSlug,
}: {
  events: Array<{ id: string; title: string; startDate: string; endDate: string | null }>;
  workspaceSlug: string;
}) {
  const companySlug = useCompanySlug();
  return (
    <div className="max-w-3xl">
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-lg font-medium">Calendar entries ({events.length})</h3>
        <Link
          href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/calendar`}
          className="flex items-center gap-1 text-sm text-[var(--color-accent)] hover:underline"
        >
          <ExternalLink size={12} />
          Open Calendar
        </Link>
      </div>
      <div className="space-y-2">
        {events.map((e) => (
          <div key={e.id} className="flex items-center justify-between p-3 border border-[var(--color-border)] rounded">
            <span className="font-medium">{e.title}</span>
            <span className="text-xs text-[var(--color-text-muted)]">
              {String(e.startDate).slice(0, 10)}
              {e.endDate && e.endDate !== e.startDate && ` → ${String(e.endDate).slice(0, 10)}`}
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

function PageTab({
  page,
  workspaceSlug,
}: {
  page: { id: string; title: string };
  workspaceSlug: string;
}) {
  const companySlug = useCompanySlug();
  return (
    <div className="max-w-3xl">
      <div className="flex items-center justify-between mb-4">
        <h3 className="text-lg font-medium">{page.title}</h3>
        <Link
          href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/pages/${page.id}`}
          className="flex items-center gap-1 text-sm text-[var(--color-accent)] hover:underline"
        >
          <ExternalLink size={12} />
          Open in Pages
        </Link>
      </div>
      <div className="text-sm text-[var(--color-text-muted)]">
        Page preview is deferred — open in Pages for the full editor.
      </div>
    </div>
  );
}
