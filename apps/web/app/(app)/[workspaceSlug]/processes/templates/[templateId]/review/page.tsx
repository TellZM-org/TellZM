"use client";

import { useParams } from "next/navigation";
import Link from "next/link";
import { Loader2, ArrowLeft, Printer } from "lucide-react";
import { useWorkspaceBySlug } from "../../../../../../../src/hooks/useWorkspace";
import { useBlueprintReviewDocument } from "../../../../../../../src/hooks/useReviewDocument";
import { ReviewDocument } from "../../../../../../../src/components/form-process/review/ReviewDocument";

export default function TemplateReviewDocumentPage() {
  const params = useParams<{ workspaceSlug: string; templateId: string }>();
  const { data: workspace } = useWorkspaceBySlug(params?.workspaceSlug);
  const { data, isLoading, isError, error } = useBlueprintReviewDocument(
    workspace?.id,
    params?.templateId,
  );

  return (
    <div className="min-h-screen bg-white text-black">
      {/* Print-suppressed top bar — gives a way back + a print button without polluting the printed page */}
      <div className="no-print flex items-center gap-3 px-6 py-3 border-b border-border bg-surface text-text">
        <Link
          href={`/${params?.workspaceSlug}/processes/templates/${params?.templateId}`}
          className="inline-flex items-center gap-1 text-sm text-text-muted hover:text-text"
        >
          <ArrowLeft size={14} /> Back to template
        </Link>
        <span className="flex-1" />
        <button
          type="button"
          onClick={() => window.print()}
          className="inline-flex items-center gap-1.5 px-3 py-1 text-sm border border-border rounded hover:bg-surface-2"
        >
          <Printer size={14} /> Print / Save as PDF
        </button>
      </div>

      {isLoading && (
        <div className="flex items-center justify-center p-12 text-text-muted">
          <Loader2 size={20} className="animate-spin" />
          <span className="ml-2 text-sm">Loading review document…</span>
        </div>
      )}

      {isError && (
        <div className="max-w-2xl mx-auto p-6 my-8 border border-danger/30 bg-danger/5 rounded text-text">
          <h2 className="text-lg font-semibold mb-2">Could not load review document</h2>
          <p className="text-sm text-text-muted">
            {(error as Error)?.message ?? "Unknown error"}
          </p>
        </div>
      )}

      {data && <ReviewDocument data={data} />}
    </div>
  );
}
