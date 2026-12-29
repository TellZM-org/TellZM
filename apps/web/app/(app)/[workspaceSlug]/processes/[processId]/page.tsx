"use client";

import Link from "next/link";
import { useRouter, useParams } from "next/navigation";
import {
  ArrowLeft,
  Workflow,
  Clock,
  Users,
  User,
  Copy,
  Archive,
  ArchiveRestore,
  History,
  ExternalLink,
  BarChart3,
} from "lucide-react";
import { personName } from "../../../../../src/lib/person-name";
import {
  useProcessTemplate,
  useOwnerHistory,
  useUpdateProcessTemplate,
  useCloneProcessTemplate,
  useProcessChangelog,
  type OwnerHistoryEntry,
} from "../../../../../src/hooks/useProcessTemplates";
import { useWorkspaceBySlug } from "../../../../../src/hooks/useWorkspace";
import { ProcessChangelogTimeline } from "../../../../../src/components/process/ProcessChangelogTimeline";
import { AssignedToCard } from "../../../../../src/components/assignments/AssignedToCard";
import { Refused } from "../../../../../src/components/access/ViewOnly";
import { useMyCapabilities } from "../../../../../src/hooks/useCapabilities";
import { NO_NEW_PROJECTS } from "../../../../../src/lib/right-reasons";
import { ApiError } from "../../../../../src/lib/api-client";

const CADENCE_LABELS: Record<string, string> = {
  AD_HOC: "Ad-hoc",
  DAILY: "Daily",
  WEEKLY: "Weekly",
  MONTHLY: "Monthly",
  EVENT_TRIGGERED: "Event-triggered",
  FIXED_TURNAROUND: "Fixed turnaround",
};

export default function ProcessDetailPage() {
  const params = useParams<{ workspaceSlug: string; processId: string }>();
  const router = useRouter();
  const { data: workspace } = useWorkspaceBySlug(params?.workspaceSlug);
  const workspaceId = workspace?.id ?? "";

  const { data: template, isLoading } = useProcessTemplate(params?.processId);
  const { data: history } = useOwnerHistory(params?.processId);
  const { data: changelog } = useProcessChangelog(params?.processId);
  const updateMutation = useUpdateProcessTemplate(workspaceId);
  const cloneMutation = useCloneProcessTemplate(workspaceId);
  // Running a process copies its project.
  const { mayCreateProjects, isSuccess: isRightsKnown } = useMyCapabilities(workspaceId || undefined);
  const cloneRefused = isRightsKnown && !mayCreateProjects ? NO_NEW_PROJECTS : undefined;

  if (isLoading) {
    return <div className="p-6 text-sm text-text-muted">Loading…</div>;
  }
  if (!template) {
    return <div className="p-6 text-sm text-danger">Process not found.</div>;
  }

  const archived = !!template.archivedAt;
  // The server says whether this person may change it (manage processes, an admin, or the owner team).
  const mayChange = template.mayChange !== false;
  const refusal = updateMutation.error ?? cloneMutation.error;

  const archive = () =>
    updateMutation.mutate({
      id: template.id,
      data: { archivedAt: archived ? null : new Date().toISOString() },
    });

  const clone = async () => {
    const result = await cloneMutation.mutateAsync({ id: template.id });
    router.push(`/${params!.workspaceSlug}/projects/${result.slug}`);
  };

  return (
    <div className="p-6 max-w-5xl mx-auto">
      <Link
        href={`/${params!.workspaceSlug}/processes`}
        className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-text mb-2"
      >
        <ArrowLeft size={12} /> Process Library
      </Link>

      {/* Header */}
      <div className="flex items-start justify-between mb-6">
        <div>
          <div className="flex items-center gap-2">
            <Workflow size={20} className="text-accent" />
            <h1 className="text-2xl font-semibold text-text">{template.project.name}</h1>
            {archived && (
              <span className="px-2 py-0.5 text-[10px] uppercase tracking-wide rounded bg-text-muted/20 text-text-muted">
                Archived
              </span>
            )}
          </div>
          <Link
            href={`/${params!.workspaceSlug}/projects/${template.project.slug}`}
            className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-accent mt-1"
          >
            Open project <ExternalLink size={11} />
          </Link>
        </div>
        <div className="flex gap-2">
          <Link
            href={`/${params!.workspaceSlug}/processes/${template.id}/dashboard`}
            className="flex items-center gap-1.5 px-3 py-1.5 text-sm border border-border text-text-muted rounded hover:text-text hover:border-accent"
          >
            <BarChart3 size={14} /> Improvement dashboard
          </Link>
          {!archived && (
            <Refused reason={cloneRefused}><button
              onClick={clone}
              disabled={cloneMutation.isPending || cloneRefused !== undefined}
              className="flex items-center gap-1.5 px-3 py-1.5 text-sm bg-accent text-white rounded hover:bg-accent-hover disabled:opacity-50"
            >
              <Copy size={14} /> {cloneMutation.isPending ? "Cloning…" : "Run this process"}
            </button></Refused>
          )}
          {mayChange && (
            <button
              type="button"
              onClick={archive}
              className="flex items-center gap-1.5 px-3 py-1.5 text-sm border border-border text-text-muted rounded hover:text-text"
            >
              {archived ? <ArchiveRestore size={14} /> : <Archive size={14} />}
              {archived ? "Unarchive" : "Archive"}
            </button>
          )}
        </div>
      </div>

      {refusal && (
        <p role="alert" className="mb-4 text-sm text-danger">
          {refusal instanceof ApiError ? refusal.message : "That did not work. Try again."}
        </p>
      )}

      {/* Overview cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-8">
        <Card label="Cadence" icon={<Clock size={14} />}>
          <div className="text-text font-medium">{CADENCE_LABELS[template.cadence] ?? template.cadence}</div>
          {template.cadenceFreeText && (
            <div className="text-xs text-text-muted mt-0.5">{template.cadenceFreeText}</div>
          )}
        </Card>
        <Card label="SLA" icon={<Clock size={14} />}>
          <div className="text-text font-medium">{template.slaHours}h</div>
          <div className="text-xs text-text-muted mt-0.5">≈ {(template.slaHours / 24).toFixed(1)} days</div>
        </Card>
        <Card label="Owner team" icon={<Users size={14} />}>
          <span
            className="inline-block px-2 py-0.5 rounded text-sm font-medium"
            style={{
              backgroundColor: (template.ownerTeam.color ?? "#7C6FF7") + "22",
              color: template.ownerTeam.color ?? "#7C6FF7",
            }}
          >
            {template.ownerTeam.name}
          </span>
        </Card>
        <Card label="Responsible" icon={<User size={14} />}>
          <div className="text-text font-medium text-sm">
            {personName(template.responsibleUser)}
          </div>
        </Card>
      </div>

      {mayChange && <div className="mb-6">
        <AssignedToCard
          workspaceCompanyId={workspace?.companyId ?? null}
          value={template.assignedToCompanyId}
          onSave={async (next) => {
            await updateMutation.mutateAsync({
              id: template.id,
              data: { assignedToCompanyId: next },
            });
          }}
        />
      </div>}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-8">
        {/* Owner history */}
        <section>
          <div className="flex items-center gap-2 mb-3">
            <History size={16} className="text-text-muted" />
            <h2 className="text-sm font-semibold text-text uppercase tracking-wide">Ownership history</h2>
          </div>
          {history && history.length > 0 ? (
            <ol className="border-l border-border pl-4 space-y-3">
              {history.map((entry) => (
                <HistoryEntry key={entry.id} entry={entry} />
              ))}
            </ol>
          ) : (
            <div className="text-xs text-text-muted italic">No assignment changes recorded yet.</div>
          )}
        </section>

        {/* Template changelog */}
        <section>
          <div className="flex items-center gap-2 mb-3">
            <History size={16} className="text-text-muted" />
            <h2 className="text-sm font-semibold text-text uppercase tracking-wide">Template changelog</h2>
          </div>
          <ProcessChangelogTimeline entries={changelog ?? []} />
        </section>
      </div>
    </div>
  );
}

function Card({
  label,
  icon,
  children,
}: {
  label: string;
  icon: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <div className="border border-border rounded p-3 bg-surface">
      <div className="flex items-center gap-1.5 text-[10px] uppercase tracking-wide text-text-muted mb-1.5">
        {icon}
        {label}
      </div>
      {children}
    </div>
  );
}

function HistoryEntry({ entry }: { entry: OwnerHistoryEntry }) {
  const when = new Date(entry.changedAt).toLocaleString();
  const actor = personName(entry.changedBy);

  let body: React.ReactNode;
  if (entry.field === "TEAM") {
    if (!entry.oldTeam && entry.newTeam) {
      body = (
        <>
          <strong className="text-text">{actor}</strong> set the owner team to{" "}
          <TeamPill team={entry.newTeam} />
        </>
      );
    } else if (entry.oldTeam && entry.newTeam) {
      body = (
        <>
          <strong className="text-text">{actor}</strong> moved owner team from{" "}
          <TeamPill team={entry.oldTeam} /> to <TeamPill team={entry.newTeam} />
        </>
      );
    } else {
      body = <><strong className="text-text">{actor}</strong> cleared the owner team</>;
    }
  } else {
    if (!entry.oldUser && entry.newUser) {
      body = (
        <>
          <strong className="text-text">{actor}</strong> assigned{" "}
          <strong className="text-text">{personName(entry.newUser)}</strong> as
          responsible
        </>
      );
    } else if (entry.oldUser && entry.newUser) {
      body = (
        <>
          <strong className="text-text">{actor}</strong> changed responsible from{" "}
          <strong className="text-text">{personName(entry.oldUser)}</strong> to{" "}
          <strong className="text-text">{personName(entry.newUser)}</strong>
        </>
      );
    } else {
      body = <><strong className="text-text">{actor}</strong> cleared responsible</>;
    }
  }

  return (
    <li className="relative">
      <div className="absolute -left-[21px] top-1 w-2.5 h-2.5 rounded-full bg-accent ring-2 ring-bg" />
      <div className="text-xs text-text-muted">{when}</div>
      <div className="text-sm text-text-muted mt-0.5">{body}</div>
    </li>
  );
}

function TeamPill({ team }: { team: { name: string; color: string | null } }) {
  return (
    <span
      className="inline-block px-1.5 py-0.5 rounded text-xs font-medium"
      style={{
        backgroundColor: (team.color ?? "#7C6FF7") + "22",
        color: team.color ?? "#7C6FF7",
      }}
    >
      {team.name}
    </span>
  );
}
