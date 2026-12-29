"use client";

import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import { Plus, BarChart3, MoreHorizontal, Copy, Trash2, LayoutTemplate } from "lucide-react";
import * as DropdownMenu from "@radix-ui/react-dropdown-menu";
import { formatDistanceToNow } from "date-fns";
import { personName } from "../../../../src/lib/person-name";
import { useWorkspaceBySlug, useMe } from "../../../../src/hooks/useWorkspace";
import { useMyCapabilities } from "../../../../src/hooks/useCapabilities";
import {
  useReports,
  useDeleteReport,
  useDuplicateReport,
  type ReportDTO,
} from "../../../../src/hooks/useReports";
import { useCompanySlug } from "../../../../src/hooks/useCompanySlug";
import { withAccess } from "../../../../src/components/access/withAccess";

function ReportsLibraryPage() {
  const companySlug = useCompanySlug();
  const params = useParams<{ workspaceSlug: string }>();
  const router = useRouter();
  const { data: workspace } = useWorkspaceBySlug(params?.workspaceSlug);
  const workspaceId = workspace?.id ?? "";

  const { data: reports, isLoading } = useReports(workspaceId);
  const caps = useMyCapabilities(workspaceId || undefined);
  const { data: me } = useMe();
  const mayCreate = caps.hasCapability("create_reports");
  const deleteMutation = useDeleteReport(workspaceId);
  const duplicateMutation = useDuplicateReport(workspaceId);

  const handleDuplicate = async (reportId: string) => {
    const result = await duplicateMutation.mutateAsync(reportId);
    router.push(`/${params!.workspaceSlug}/reports/${result.reportId}`);
  };

  const handleDelete = (report: ReportDTO) => {
    if (confirm(`Delete "${report.name}"? It moves to Trash, where you can restore it for 30 days.`)) {
      deleteMutation.mutate(report.id);
    }
  };

  return (
    <div className="p-6 max-w-6xl mx-auto">
      <div className="flex items-center justify-between mb-6">
        <div>
          <div className="flex items-center gap-2">
            <BarChart3 size={20} className="text-accent" />
            <h1 className="text-2xl font-semibold text-text">Reports</h1>
          </div>
          <p className="text-sm text-text-muted mt-1">
            Build custom dashboards to visualize your projects, routines, and processes.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Link
            href={`/${params!.workspaceSlug}/reports/templates`}
            className="flex items-center gap-1.5 px-3 py-1.5 text-sm border border-border rounded text-text-muted hover:text-text"
          >
            <LayoutTemplate size={14} />
            Templates
          </Link>
          {mayCreate && (
            <Link
              href={`/${params!.workspaceSlug}/reports/new`}
              className="flex items-center gap-1.5 px-3 py-1.5 text-sm bg-accent text-white rounded hover:bg-accent-hover"
            >
              <Plus size={14} />
              New report
            </Link>
          )}
        </div>
      </div>

      {deleteMutation.isError && (
        <p role="alert" className="mb-4 text-sm text-danger">
          The report was not deleted: {(deleteMutation.error as Error).message}
        </p>
      )}

      {isLoading ? (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {Array.from({ length: 3 }).map((_, i) => (
            <div key={i} className="h-32 bg-surface-2 rounded-lg animate-pulse" />
          ))}
        </div>
      ) : !reports || reports.length === 0 ? (
        <EmptyState workspaceSlug={params!.workspaceSlug} mayCreate={mayCreate} />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {reports.map((report) => (
            <ReportCard
              key={report.id}
              report={report}
              workspaceSlug={params!.workspaceSlug}
              onDuplicate={mayCreate ? () => void handleDuplicate(report.id) : undefined}
              onDelete={caps.mayChange("manage_reports", report.createdBy?.id, me?.id) ? () => handleDelete(report) : undefined}
            />
          ))}
        </div>
      )}
    </div>
  );
}

function ReportCard({
  report,
  workspaceSlug,
  onDuplicate,
  onDelete,
}: {
  report: ReportDTO;
  workspaceSlug: string;
  onDuplicate?: () => void;
  onDelete?: () => void;
}) {
  const companySlug = useCompanySlug();
  return (
    <Link
      href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/reports/${report.id}`}
      className="block border border-border rounded-lg bg-surface hover:bg-surface-2/50 transition-colors p-4 group"
    >
      <div className="flex items-start justify-between">
        <div className="flex-1 min-w-0">
          <h3 className="text-sm font-medium text-text truncate">{report.name}</h3>
          {report.description && (
            <p className="text-xs text-text-muted mt-0.5 truncate">{report.description}</p>
          )}
        </div>
        {(onDuplicate || onDelete) && (
        <DropdownMenu.Root>
          <DropdownMenu.Trigger asChild>
            <button
              onClick={(e) => e.preventDefault()}
              aria-label={`Actions for ${report.name}`}
              className="p-1 text-text-muted hover:text-text opacity-0 group-hover:opacity-100"
            >
              <MoreHorizontal size={14} />
            </button>
          </DropdownMenu.Trigger>
          <DropdownMenu.Portal>
            <DropdownMenu.Content
              align="end"
              sideOffset={4}
              className="bg-surface border border-border rounded-lg shadow-lg p-1 z-50 min-w-[150px]"
            >
              {onDuplicate && (
                <DropdownMenu.Item
                  onClick={(e) => { e.preventDefault(); onDuplicate(); }}
                  className="flex items-center gap-2 px-2 py-1.5 text-sm text-text rounded-md hover:bg-surface-2 cursor-pointer outline-none"
                >
                  <Copy size={12} /> Duplicate
                </DropdownMenu.Item>
              )}
              {onDuplicate && onDelete && <DropdownMenu.Separator className="h-px bg-border my-1" />}
              {onDelete && (
                <DropdownMenu.Item
                  onClick={(e) => { e.preventDefault(); onDelete(); }}
                  className="flex items-center gap-2 px-2 py-1.5 text-sm text-danger rounded-md hover:bg-surface-2 cursor-pointer outline-none"
                >
                  <Trash2 size={12} /> Delete
                </DropdownMenu.Item>
              )}
            </DropdownMenu.Content>
          </DropdownMenu.Portal>
        </DropdownMenu.Root>
        )}
      </div>

      <div className="flex items-center gap-3 mt-3 text-[10px] text-text-muted">
        <span>{report._count.widgets} widget{report._count.widgets === 1 ? "" : "s"}</span>
        <span>·</span>
        <span>{personName(report.createdBy)}</span>
        <span>·</span>
        <span>{formatDistanceToNow(new Date(report.updatedAt), { addSuffix: true })}</span>
      </div>

      {report.isStarter && (
        <div className="mt-2">
          <span className="text-[9px] uppercase tracking-wide text-accent bg-accent/10 border border-accent/30 px-1.5 py-0.5 rounded">
            Ready-made
          </span>
        </div>
      )}
    </Link>
  );
}

function EmptyState({ workspaceSlug, mayCreate }: { workspaceSlug: string; mayCreate: boolean }) {
  const companySlug = useCompanySlug();
  return (
    <div className="text-center py-16 border border-dashed border-border rounded-lg">
      <BarChart3 size={32} className="mx-auto mb-3 text-text-muted opacity-40" />
      <h2 className="text-sm font-medium text-text mb-1">No reports yet</h2>
      <p className="text-xs text-text-muted mb-4 max-w-sm mx-auto">
        Build custom dashboards to visualize metrics from your projects, routines, and processes.
      </p>
      {mayCreate && <div className="flex items-center justify-center gap-2">
        <Link
          href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/reports/new`}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm bg-accent text-white rounded hover:bg-accent-hover"
        >
          <Plus size={14} /> Create a report
        </Link>
        <Link
          href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/reports/templates`}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm border border-border rounded text-text-muted hover:text-text"
        >
          <LayoutTemplate size={14} /> Start from a template
        </Link>
      </div>}
    </div>
  );
}

export default withAccess({ capability: "view_reports" }, ReportsLibraryPage);
