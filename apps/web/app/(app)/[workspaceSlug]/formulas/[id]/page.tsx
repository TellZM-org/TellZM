"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, Loader2 } from "lucide-react";
import { useWorkspaceBySlug } from "../../../../../src/hooks/useWorkspace";
import { useFormula } from "../../../../../src/hooks/useFormulas";
import { useCompanySlug } from "../../../../../src/hooks/useCompanySlug";
import { FormulaManagePanel } from "../../../../../src/components/formula/FormulaManagePanel";

/** Feature 074 T026 — manage a saved formula (edit, versions, publish, API). */
export default function FormulaDetailPage() {
  const params = useParams<{ workspaceSlug: string; id: string }>();
  const companySlug = useCompanySlug();
  const { data: workspace } = useWorkspaceBySlug(params.workspaceSlug);
  const { data: formula, isLoading, isError } = useFormula(params.id);

  const listHref = `${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/formulas`;

  if (isLoading) {
    return (
      <div className="flex justify-center py-16">
        <Loader2 className="animate-spin text-text-muted" size={24} aria-hidden="true" />
      </div>
    );
  }

  if (isError || !formula || !workspace) {
    return (
      <div className="p-6 max-w-2xl mx-auto">
        <Link
          href={listHref}
          className="inline-flex items-center gap-1 text-sm text-text-muted hover:text-text transition-colors mb-4"
        >
          <ArrowLeft size={14} aria-hidden="true" />
          Back to Formulas
        </Link>
        <p className="text-sm text-danger">Formula not found or you don&apos;t have access.</p>
      </div>
    );
  }

  return (
    <div className="p-6 max-w-3xl mx-auto">
      <Link
        href={listHref}
        className="inline-flex items-center gap-1 text-sm text-text-muted hover:text-text transition-colors mb-4 focus:outline-none focus:ring-2 focus:ring-accent/50 rounded"
      >
        <ArrowLeft size={14} aria-hidden="true" />
        Back to Formulas
      </Link>
      <FormulaManagePanel formula={formula} workspaceId={workspace.id} />
    </div>
  );
}
