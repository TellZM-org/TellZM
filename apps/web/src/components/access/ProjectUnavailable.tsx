"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { FolderX } from "lucide-react";
import { useCompanySlug } from "../../hooks/useCompanySlug";
import { useProject } from "../../hooks/useProjects";
import { isClosedAnswer } from "../../lib/closed-answer";
import { EmptyState } from "../ui/EmptyState";
import { WorkAccess } from "./ViewOnly";

// Spec 086, FR-007: the server gives the same answer for a project that is closed to the person and for one that does
// not exist, so there is one text for both, and it must not say which of the two it is.

export function ProjectUnavailable() {
  const params = useParams<{ workspaceSlug?: string }>();
  const companySlug = useCompanySlug();
  return (
    <div role="alert" className="flex h-full items-center justify-center px-6">
      <EmptyState
        icon={<FolderX size={40} strokeWidth={1.5} aria-hidden />}
        title="This project is not available"
        description="It does not exist, or you do not have access to it. If you need it, ask an admin of the workspace."
        action={
          params?.workspaceSlug ? (
            <Link
              href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/projects`}
              className="text-sm text-accent hover:text-accent-hover no-underline"
            >
              Back to projects
            </Link>
          ) : undefined
        }
      />
    </div>
  );
}

/**
 * Around every page of a project. The page shows at once and loads by itself; only a refusal takes it away, also later,
 * when the project closes while it is open. The pages below ask what the person may change (`ViewOnly.tsx`).
 */
export function ProjectGate({ projectId, children }: { projectId: string; children: React.ReactNode }) {
  const { data: project, error } = useProject(projectId);
  return isClosedAnswer(error) ? <ProjectUnavailable /> : <WorkAccess workspaceId={project?.workspaceId}>{children}</WorkAccess>;
}
