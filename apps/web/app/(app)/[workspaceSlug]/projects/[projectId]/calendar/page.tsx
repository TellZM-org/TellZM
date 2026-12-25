"use client";

import { useEffect, use } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { useCompanySlug } from "../../../../../../src/hooks/useCompanySlug";
import { useProject } from "../../../../../../src/hooks/useProjects";

/**
 * A project's calendar is the workspace calendar with a filter (feature 055).
 * The address holds the project's name; the filter needs its id.
 */
export default function ProjectCalendarRedirectPage(props: { params: Promise<{ workspaceSlug: string; projectId: string }> }) {
  const params = use(props.params);
  const router = useRouter();
  const companySlug = useCompanySlug();
  const { data: project, isError } = useProject(params.projectId);
  const projectId = project?.id;

  useEffect(() => {
    if (!projectId) return;
    router.replace(`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/calendar?projectId=${projectId}`);
  }, [companySlug, params.workspaceSlug, projectId, router]);

  if (isError) return <p className="p-6 text-text-muted">The project could not be loaded. Try again in a moment.</p>;
  return (
    <div className="flex h-full items-center justify-center">
      <Loader2 className="animate-spin text-text-muted" size={24} />
    </div>
  );
}
