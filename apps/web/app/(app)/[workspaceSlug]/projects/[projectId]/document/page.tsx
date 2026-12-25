"use client";

import { use } from "react";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";
import { ArrowLeft, FileText, Settings, Loader2 } from "lucide-react";
import { api } from "../../../../../../src/lib/api-client";
import { useViewOnly } from "../../../../../../src/components/access/ViewOnly";
import { Markdown } from "../../../../../../src/components/ui/Markdown";
import { useCompanySlug } from "../../../../../../src/hooks/useCompanySlug";

type DocSection = { key: string; title: string; content: string };

type Project = {
  id: string;
  name: string;
  description: string | null;
  workspaceId: string;
};

export default function ProjectDocumentPage(props: { params: Promise<{ workspaceSlug: string; projectId: string }> }) {
  const params = use(props.params);
  const isViewOnly = useViewOnly();
  const companySlug = useCompanySlug();
  const { data: project } = useQuery({
    queryKey: ["project", params.projectId],
    queryFn: () => api.get<Project>(`/projects/${params.projectId}`),
  });

  const { data, isLoading } = useQuery({
    queryKey: ["project-document", params.projectId],
    queryFn: () => api.get<{ sections: DocSection[] }>(`/projects/${params.projectId}/document`),
  });

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="max-w-3xl mx-auto px-6 py-8 space-y-6">
        <div className="flex items-center justify-between gap-3">
          <Link
            href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/projects/${params.projectId}`}
            className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-text"
          >
            <ArrowLeft size={12} /> Project home
          </Link>
          {!isViewOnly && (
            <Link
              href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/projects/${params.projectId}/settings`}
              className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-text border border-border rounded-md px-2 py-1"
            >
              <Settings size={12} /> Edit document
            </Link>
          )}
        </div>

        <header className="flex items-start gap-3">
          <div className="w-10 h-10 rounded-lg bg-accent/10 flex items-center justify-center shrink-0">
            <FileText size={18} className="text-accent" />
          </div>
          <div>
            <div className="text-xs uppercase tracking-wide text-text-muted">Project Document</div>
            <h1 className="text-2xl font-semibold text-text">{project?.name ?? "…"}</h1>
            {project?.description && (
              <div className="text-sm text-text-muted mt-1">
                <Markdown source={project.description} />
              </div>
            )}
          </div>
        </header>

        {isLoading || !data ? (
          <div className="flex items-center justify-center py-12 text-sm text-text-muted">
            <Loader2 className="animate-spin mr-2" size={14} /> Loading document…
          </div>
        ) : (
          <div className="space-y-6">
            {data.sections.map((s) => (
              <section key={s.key} className="border border-border rounded-lg bg-surface">
                <h2 className="px-5 py-3 text-sm font-semibold text-text border-b border-border">
                  {s.title}
                </h2>
                <div className="px-5 py-4">
                  {s.content.trim() === "" ? (
                    <p className="text-xs italic text-text-muted">
                      Empty — fill in this section from project settings.
                    </p>
                  ) : (
                    <Markdown source={s.content} />
                  )}
                </div>
              </section>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
