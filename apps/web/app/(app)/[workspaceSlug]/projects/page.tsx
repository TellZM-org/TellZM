"use client";

import { useEffect, useMemo, useState, use } from "react";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { Plus, Folder, Loader2, Workflow } from "lucide-react";
import { personName } from "../../../../src/lib/person-name";
import { api } from "../../../../src/lib/api-client";
import { useWorkspaces, useWorkspaceMembers } from "../../../../src/hooks/useWorkspace";
import { useMyCapabilities } from "../../../../src/hooks/useCapabilities";
import { useCompanySlug } from "../../../../src/hooks/useCompanySlug";
import { NoProjects } from "../../../../src/components/access/NoProjects";
import { CreateProjectDialog } from "../../../../src/components/dashboard/CreateProjectDialog";

type Project = {
  id: string;
  slug?: string;
  name: string;
  description: string | null;
  color: string | null;
  status: string;
  processTemplateId?: string | null;
  sourceFormProcessInstanceId?: string | null;
  _count?: { tasks: number; sections: number };
};

export default function ProjectsIndexPage(props: { params: Promise<{ workspaceSlug: string }> }) {
  const params = use(props.params);
  const companySlug = useCompanySlug();
  const { data: workspaces = [] } = useWorkspaces();
  const workspace = workspaces?.find((w: { slug: string }) => w.slug === params.workspaceSlug);
  const [projectDialogOpen, setProjectDialogOpen] = useState(false);

  // Process-spawned projects live behind the Process page; this toggle lets
  // users opt them back in for an org-wide view when they need it.
  const includeKey = workspace?.id ? `projects:includeProcess:${workspace.id}` : null;
  const readIncludeProcess = (): boolean => {
    if (!includeKey || typeof window === "undefined") return false;
    try {
      return window.localStorage.getItem(includeKey) === "1";
    } catch {
      return false;
    }
  };
  const [includeProcess, setIncludeProcess] = useState(false);
  useEffect(() => {
    setIncludeProcess(readIncludeProcess());
  }, [includeKey]);
  const setIncludeProcessPersisted = (next: boolean) => {
    setIncludeProcess(next);
    if (!includeKey) return;
    try {
      window.localStorage.setItem(includeKey, next ? "1" : "0");
    } catch {
      // ignore
    }
  };
  // Filter the list to projects a chosen member belongs to ("" = everyone).
  const [memberFilter, setMemberFilter] = useState<string>("");
  const { data: members = [] } = useWorkspaceMembers(workspace?.id);

  const { data: projects = [], isLoading } = useQuery({
    queryKey: ["projects", workspace?.id, includeProcess, memberFilter],
    queryFn: () => {
      const qs = new URLSearchParams();
      if (includeProcess) qs.set("includeProcess", "true");
      if (memberFilter) qs.set("memberId", memberFilter);
      const suffix = qs.toString() ? `?${qs.toString()}` : "";
      return api.get<Project[]>(`/workspaces/${workspace!.id}/projects${suffix}`);
    },
    enabled: !!workspace?.id,
  });

  const { data: allProjects = [] } = useQuery({
    queryKey: ["projects", workspace?.id, "count-process", memberFilter],
    queryFn: () => {
      const qs = new URLSearchParams();
      qs.set("includeProcess", "true");
      if (memberFilter) qs.set("memberId", memberFilter);
      return api.get<Project[]>(`/workspaces/${workspace!.id}/projects?${qs.toString()}`);
    },
    enabled: !!workspace?.id,
  });
  const hiddenProcessCount = useMemo(() => {
    if (includeProcess) return 0;
    return allProjects.filter(
      (p) => p.processTemplateId || p.sourceFormProcessInstanceId,
    ).length;
  }, [allProjects, includeProcess]);

  const { mayCreateProjects, hasOpenProjects } = useMyCapabilities(workspace?.id);

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-6 py-4 border-b border-border">
        <h1 className="text-lg font-semibold text-text">Projects</h1>
        <div className="flex items-center gap-2">
          <select
            value={memberFilter}
            onChange={(e) => setMemberFilter(e.target.value)}
            className="px-2.5 py-1.5 text-xs rounded-md border border-border bg-surface text-text hover:bg-surface-2 cursor-pointer"
            title="Filter projects by member"
          >
            <option value="">All members</option>
            {members.map((m) => (
              <option key={m.userId} value={m.userId}>
                {personName(m.user)}
              </option>
            ))}
          </select>
          {(hiddenProcessCount > 0 || includeProcess) && (
            <label
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs rounded-md border border-border text-text-muted hover:text-text hover:bg-surface-2 cursor-pointer select-none"
              title="Process-linked projects live under Processes. Toggle to also list them here."
            >
              <input
                type="checkbox"
                checked={includeProcess}
                onChange={(e) => setIncludeProcessPersisted(e.target.checked)}
                className="w-3 h-3"
              />
              <Workflow size={12} />
              {hiddenProcessCount > 0 && !includeProcess
                ? `${hiddenProcessCount} process project${hiddenProcessCount === 1 ? "" : "s"} hidden`
                : "Show process projects"}
            </label>
          )}
          {mayCreateProjects && (
            <button
              type="button"
              onClick={() => setProjectDialogOpen(true)}
              data-guide="new-project"
              className="flex items-center gap-1.5 px-3 py-1.5 text-sm bg-accent text-white rounded-lg hover:bg-accent-hover transition-colors"
            >
              <Plus size={14} />
              New Project
            </button>
          )}
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-6">
        {isLoading ? (
          <div className="flex items-center justify-center py-20">
            <Loader2 size={24} className="animate-spin text-text-muted" />
          </div>
        ) : projects.length === 0 && hasOpenProjects === false ? (
          <NoProjects workspaceId={workspace?.id} onCreate={() => setProjectDialogOpen(true)} />
        ) : projects.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 text-center">
            <div className="w-12 h-12 rounded-xl bg-surface-2 flex items-center justify-center mb-4">
              <Folder size={24} className="text-text-muted" />
            </div>
            <h3 className="text-sm font-medium text-text mb-1">No projects to show</h3>
            <p className="text-sm text-text-muted max-w-md">
              {memberFilter
                ? "No project matches the chosen member."
                : hiddenProcessCount > 0
                  ? "Only projects of processes are open to you. Turn on “process projects” above to see them."
                  : "Nothing is open to you here."}
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {projects.map((project: Project) => (
              <Link
                key={project.id}
                href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/projects/${project.slug ?? project.id}`}
                className="group border border-border rounded-xl p-4 hover:border-accent/50 hover:bg-surface-2 transition-colors"
              >
                <div className="flex items-start gap-3 mb-3">
                  <div
                    className="w-8 h-8 rounded-lg shrink-0"
                    style={{ backgroundColor: project.color ?? "var(--color-accent)" }}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <h3 className="text-sm font-medium text-text truncate">{project.name}</h3>
                      {(project.processTemplateId || project.sourceFormProcessInstanceId) && (
                        <span
                          className="inline-flex items-center gap-0.5 text-[10px] px-1.5 py-0.5 rounded bg-accent/10 text-accent shrink-0"
                          title="Spawned from a process — manage from the Process page"
                        >
                          <Workflow size={9} /> process
                        </span>
                      )}
                    </div>
                    {project.description && (
                      <p className="text-xs text-text-muted mt-0.5 line-clamp-2">
                        {project.description}
                      </p>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-3 pt-3 border-t border-border text-xs text-text-muted">
                  {project._count?.tasks != null && <span>{project._count.tasks} tasks</span>}
                  {project._count?.sections != null && (
                    <span>{project._count.sections} sections</span>
                  )}
                  <span className="ml-auto capitalize">{project.status.toLowerCase()}</span>
                </div>
              </Link>
            ))}
          </div>
        )}
      </div>

      <CreateProjectDialog
        isOpen={projectDialogOpen}
        onClose={() => setProjectDialogOpen(false)}
        workspaces={workspaces}
        defaultWorkspaceId={workspace?.id}
      />
    </div>
  );
}
