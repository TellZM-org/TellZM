"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, Crown, Grid3x3 } from "lucide-react";
import { useWorkspaceBySlug } from "../../../../../src/hooks/useWorkspace";
import { useResponsibilityMatrix } from "../../../../../src/hooks/useProcessTemplates";
import { ResponsibilityMatrix } from "../../../../../src/components/process/ResponsibilityMatrix";

export default function ResponsibilityMatrixPage() {
  const params = useParams<{ workspaceSlug: string }>();
  const { data: workspace } = useWorkspaceBySlug(params?.workspaceSlug);
  const workspaceId = workspace?.id ?? "";

  const { data: matrix, isLoading } = useResponsibilityMatrix(workspaceId);

  return (
    <div className="p-6 max-w-7xl mx-auto">
      <div className="mb-6">
        <Link
          href={`/${params!.workspaceSlug}/processes`}
          className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-text mb-2"
        >
          <ArrowLeft size={12} /> Process Library
        </Link>
        <div className="flex items-center gap-2">
          <Grid3x3 size={20} className="text-accent" />
          <h1 className="text-2xl font-semibold text-text">Responsibility Matrix</h1>
        </div>
        <p className="text-sm text-text-muted mt-1 flex items-center gap-1">
          Which teams touch which processes. Numbers count assigned tasks across the template
          and all its clones. <Crown size={11} className="text-accent ml-1" />
          <span className="text-accent">marks the owner team.</span>
        </p>
      </div>

      {isLoading ? (
        <div className="text-sm text-text-muted py-8 text-center">Loading…</div>
      ) : matrix ? (
        <ResponsibilityMatrix workspaceSlug={params!.workspaceSlug} matrix={matrix} />
      ) : null}
    </div>
  );
}
