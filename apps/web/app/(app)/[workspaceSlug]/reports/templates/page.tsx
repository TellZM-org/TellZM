"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, LayoutTemplate } from "lucide-react";
import { useWorkspaceBySlug } from "../../../../../src/hooks/useWorkspace";
import { TemplateGallery } from "../../../../../src/components/reports/TemplateGallery";
import { withAccess } from "../../../../../src/components/access/withAccess";

function ReportTemplatesPage() {
  const params = useParams<{ workspaceSlug: string }>();
  const { data: workspace } = useWorkspaceBySlug(params?.workspaceSlug);

  return (
    <div className="p-6 max-w-6xl mx-auto">
      <Link
        href={`/${params!.workspaceSlug}/reports`}
        className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-text mb-2"
      >
        <ArrowLeft size={12} /> Reports
      </Link>
      <div className="flex items-center gap-2 mb-6">
        <LayoutTemplate size={20} className="text-accent" />
        <h1 className="text-2xl font-semibold text-text">Report Templates</h1>
      </div>
      <p className="text-sm text-text-muted mb-6">
        Start from a system template or use a workspace template created by your team.
        Click "Use this template" to create a new report pre-configured with the template's widgets.
      </p>
      <TemplateGallery workspaceId={workspace?.id ?? ""} />
    </div>
  );
}

export default withAccess({ capability: "view_reports" }, ReportTemplatesPage);
