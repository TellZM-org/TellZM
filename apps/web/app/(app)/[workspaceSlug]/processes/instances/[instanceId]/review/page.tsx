"use client";

import { useEffect } from "react";
import { useParams, useSearchParams } from "next/navigation";
import Link from "next/link";
import { Loader2, ArrowLeft, Printer } from "lucide-react";
import { useInstanceReviewDocument } from "../../../../../../../src/hooks/useReviewDocument";
import { ReviewDocument } from "../../../../../../../src/components/form-process/review/ReviewDocument";
import { InstanceTabBar } from "../../../../../../../src/components/form-process/instance/InstanceTabBar";

export default function InstanceReviewDocumentPage() {
  const params = useParams<{ workspaceSlug: string; instanceId: string }>();
  const searchParams = useSearchParams();
  const autoprint = searchParams?.get("autoprint") === "1";
  const { data, isLoading, isError, error } = useInstanceReviewDocument(params?.instanceId);

  // When opened via "?autoprint=1" (e.g. the Print button on the Process tab),
  // fire the browser print dialog as soon as the document has rendered.
  useEffect(() => {
    if (!autoprint || !data) return;
    const t = setTimeout(() => window.print(), 350);
    return () => clearTimeout(t);
  }, [autoprint, data]);

  return (
    <div className="min-h-screen bg-white text-black">
      {/* Print-suppressed top tabs + bar */}
      <div className="no-print">
        <InstanceTabBar
          workspaceSlug={params?.workspaceSlug ?? ""}
          instanceId={params?.instanceId ?? ""}
          active="document"
        />
        <div className="flex items-center gap-3 px-6 py-2 border-b border-border bg-surface text-text">
          <Link
            href={`/${params?.workspaceSlug}/processes/my-activities`}
            className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-text"
          >
            <ArrowLeft size={12} /> My Activities
          </Link>
          <span className="flex-1" />
          <button
            type="button"
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-3 py-1 text-xs border border-border rounded hover:bg-surface-2"
          >
            <Printer size={12} /> Print / Save as PDF
          </button>
        </div>
      </div>

      {isLoading && (
        <div className="flex items-center justify-center p-12 text-text-muted">
          <Loader2 size={20} className="animate-spin" />
          <span className="ml-2 text-sm">Loading instance document…</span>
        </div>
      )}

      {isError && (
        <div className="max-w-2xl mx-auto p-6 my-8 border border-danger/30 bg-danger/5 rounded text-text">
          <h2 className="text-lg font-semibold mb-2">Could not load instance document</h2>
          <p className="text-sm text-text-muted">
            {(error as Error)?.message ?? "Unknown error"}
          </p>
          <p className="text-sm text-text-muted mt-3">
            If this is a freshly-launched or pre-feature-deploy instance, the document is being generated.
            Try again in a few seconds, or run the backfill if it persists.
          </p>
        </div>
      )}

      {data && <ReviewDocument data={data} />}
    </div>
  );
}
