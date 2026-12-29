"use client";

import { useState, use } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import {
  LayoutGrid,
  List as ListIcon,
  Table as TableIcon,
  Calendar as CalendarIcon,
  GanttChart,
  Settings,
  CheckCircle2,
  Circle,
  Clock,
  AlertCircle,
  Workflow,
  FileText,
  Files,
} from "lucide-react";
import { api } from "../../../../../src/lib/api-client";
import { useProjectTasks } from "../../../../../src/hooks/useTasks";
import { useSections } from "../../../../../src/hooks/useProjects";
import { MarkAsProcessWizard } from "../../../../../src/components/process/MarkAsProcessWizard";
import { BucketPicker } from "../../../../../src/components/buckets/BucketPicker";
import { Markdown } from "../../../../../src/components/ui/Markdown";
import { useCompanySlug } from "../../../../../src/hooks/useCompanySlug";
import { useMyCapabilities } from "../../../../../src/hooks/useCapabilities";
import { useGuest } from "../../../../../src/components/access/ViewOnly";
import { useMayOpenProjectSettings } from "../../../../../src/hooks/useProjectPeople";

type Project = {
  id: string;
  name: string;
  description: string | null;
  color: string | null;
  status: string;
  createdAt: string;
  workspaceId: string;
  processTemplateId?: string | null;
  endDate: string | null;
  forecastDueDate: string | null;
};

type Task = {
  id: string;
  status: string;
  priority: string;
  dueDate: string | null;
};

const VIEWS = [
  { slug: "document", label: "Document", icon: FileText, description: "PMO project brief & details" },
  { slug: "board", label: "Board", icon: LayoutGrid, description: "Kanban columns by status" },
  { slug: "list", label: "List", icon: ListIcon, description: "Grouped task list" },
  { slug: "table", label: "Table", icon: TableIcon, description: "Spreadsheet-style editing" },
  { slug: "timeline", label: "Timeline", icon: GanttChart, description: "Gantt with dependencies" },
  { slug: "calendar", label: "Calendar", icon: CalendarIcon, description: "Monthly due-date view" },
  { slug: "pages", label: "Pages", icon: Files, description: "Pages linked to this project" },
] as const;

export default function ProjectHomePage(props: { params: Promise<{ workspaceSlug: string; projectId: string }> }) {
  const params = use(props.params);
  const companySlug = useCompanySlug();
  const {
    data: project,
    isLoading,
    isError,
  } = useQuery({
    queryKey: ["project", params.projectId],
    queryFn: () => api.get<Project>(`/projects/${params.projectId}`),
    retry: false,
  });

  const { data: tasks = [] } = useProjectTasks(params.projectId, { includeSubtasks: true });
  const { data: sections = [] } = useSections(params.projectId);
  const [wizardOpen, setWizardOpen] = useState(false);
  const isGuest = useGuest();
  const mayOpenSettings = useMayOpenProjectSettings(params.projectId, project) !== false;
  const { hasCapability } = useMyCapabilities(project?.workspaceId);
  const settingsHref = `${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/projects/${params.projectId}/settings`;

  const stats = computeStats(tasks as unknown as Task[]);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-full text-sm text-text-muted">
        Loading project…
      </div>
    );
  }

  if (isError || !project) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-2 text-sm text-text-muted">
        <p className="text-danger">The project could not be loaded. Try again in a moment.</p>
        <Link
          href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/projects`}
          className="text-accent hover:text-accent-hover no-underline"
        >
          Back to projects
        </Link>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="max-w-5xl mx-auto px-6 py-8 space-y-8">
        {/* Header */}
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-start gap-3 min-w-0">
            <div
              className="w-10 h-10 rounded-lg shrink-0"
              style={{ backgroundColor: project.color ?? "var(--color-accent)" }}
            />
            <div className="min-w-0">
              <div className="flex items-center gap-3 flex-wrap">
                <h1 className="text-2xl font-semibold text-text truncate">{project.name}</h1>
                {(project.endDate || project.forecastDueDate) && (() => {
                  const deadlineMs = project.endDate ? new Date(project.endDate).getTime() : null;
                  const forecastMs = project.forecastDueDate ? new Date(project.forecastDueDate).getTime() : null;
                  const overrun = deadlineMs && forecastMs && forecastMs > deadlineMs;
                  const look = `inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-xs border no-underline transition-colors ${
                    overrun ? "border-danger/40 bg-danger/10 text-danger" : "border-border bg-surface-2 text-text-muted"
                  }`;
                  const title = overrun ? "Forecast is past the project deadline" : "Project deadline / forecast";
                  const dates = (
                    <>
                      <CalendarIcon size={11} />
                      {project.endDate && (
                        <span>
                          Deadline {new Date(project.endDate).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" })}
                        </span>
                      )}
                      {project.forecastDueDate && (
                        <span className="opacity-80">
                          {project.endDate ? "· " : ""}Forecast {new Date(project.forecastDueDate).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
                        </span>
                      )}
                    </>
                  );
                  return !mayOpenSettings ? (
                    <span className={look} title={title}>{dates}</span>
                  ) : (
                    <Link href={settingsHref} className={`${look} ${overrun ? "hover:bg-danger/15" : "hover:text-text"}`} title={title}>
                      {dates}
                    </Link>
                  );
                })()}
              </div>
              {project.description && (
                <div className="text-sm text-text-muted mt-1 max-w-2xl">
                  <Markdown source={project.description} />
                </div>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <BucketPicker entityType="PROJECT" entityId={project.id} compact />
            {project.processTemplateId ? (
              <Link
                href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/processes/${project.processTemplateId}`}
                className="flex items-center gap-1.5 px-3 py-1.5 text-sm text-accent border border-accent/40 rounded-lg hover:bg-accent/10 transition-colors"
              >
                <Workflow size={14} />
                View process
              </Link>
            ) : !isGuest && hasCapability("manage_processes") && (
              <button
                onClick={() => setWizardOpen(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 text-sm text-text-muted hover:text-text border border-border rounded-lg hover:bg-surface-2 transition-colors"
              >
                <Workflow size={14} />
                Mark as process
              </button>
            )}
            {mayOpenSettings && (
              <Link
                href={settingsHref}
                className="flex items-center gap-1.5 px-3 py-1.5 text-sm text-text-muted hover:text-text border border-border rounded-lg hover:bg-surface-2 transition-colors"
              >
                <Settings size={14} />
                Settings
              </Link>
            )}
          </div>
        </div>

        <MarkAsProcessWizard
          workspaceId={project.workspaceId}
          open={wizardOpen}
          onClose={() => setWizardOpen(false)}
          defaultProjectId={project.id}
        />

        {/* Stat cards */}
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
          <StatCard
            icon={Circle}
            label="Total"
            value={stats.total}
            color="var(--color-text-muted)"
          />
          <StatCard
            icon={Clock}
            label="In progress"
            value={stats.inProgress}
            color="var(--color-info)"
          />
          <StatCard
            icon={CheckCircle2}
            label="Done"
            value={stats.done}
            color="var(--color-success)"
          />
          <StatCard
            icon={AlertCircle}
            label="Overdue"
            value={stats.overdue}
            color="var(--color-danger)"
          />
        </div>

        {/* Views */}
        <div>
          <h2 className="text-sm font-medium text-text-muted uppercase tracking-wider mb-3">
            Views
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {VIEWS.map((view) => {
              const Icon = view.icon;
              return (
                <Link
                  key={view.slug}
                  href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/projects/${params.projectId}/${view.slug}`}
                  className="group flex items-start gap-3 p-4 border border-border rounded-xl hover:border-accent/50 hover:bg-surface-2 transition-colors"
                >
                  <div className="w-9 h-9 rounded-lg bg-accent/10 flex items-center justify-center shrink-0">
                    <Icon size={18} className="text-accent" />
                  </div>
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-text">{view.label}</div>
                    <div className="text-xs text-text-muted mt-0.5">{view.description}</div>
                  </div>
                </Link>
              );
            })}
          </div>
        </div>

        {/* Sections summary */}
        {sections.length > 0 && (
          <div>
            <h2 className="text-sm font-medium text-text-muted uppercase tracking-wider mb-3">
              Sections ({sections.length})
            </h2>
            <div className="flex flex-wrap gap-2">
              {sections.map((s: { id: string; name: string; color: string | null }) => {
                const count = (tasks as unknown as Task[]).filter(
                  (t) => (t as unknown as { sectionId?: string | null }).sectionId === s.id,
                ).length;
                return (
                  <div
                    key={s.id}
                    className="flex items-center gap-2 px-3 py-1.5 bg-surface-2 rounded-lg text-sm"
                  >
                    <div
                      className="w-2 h-2 rounded-sm"
                      style={{ backgroundColor: s.color ?? "var(--color-accent)" }}
                    />
                    <span className="text-text">{s.name}</span>
                    <span className="text-text-muted text-xs">{count}</span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function StatCard({
  icon: Icon,
  label,
  value,
  color,
}: {
  icon: typeof Circle;
  label: string;
  value: number;
  color: string;
}) {
  return (
    <div className="border border-border rounded-xl p-4 bg-surface">
      <div className="flex items-center gap-2 text-xs text-text-muted uppercase tracking-wider">
        <Icon size={14} style={{ color }} />
        {label}
      </div>
      <div className="text-2xl font-semibold text-text mt-2">{value}</div>
    </div>
  );
}

function computeStats(tasks: Task[]) {
  const now = Date.now();
  let total = 0;
  let inProgress = 0;
  let done = 0;
  let overdue = 0;
  for (const t of tasks) {
    total += 1;
    if (t.status === "done") done += 1;
    else if (t.status === "in_progress") inProgress += 1;
    if (t.dueDate && t.status !== "done" && new Date(t.dueDate).getTime() < now) overdue += 1;
  }
  return { total, inProgress, done, overdue };
}
