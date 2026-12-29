"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, FlaskConical } from "lucide-react";
import { FormulaPlayground } from "../../../../../src/components/formula/FormulaPlayground";
import { useMyCapabilities } from "../../../../../src/hooks/useCapabilities";
import { useWorkspaceBySlug } from "../../../../../src/hooks/useWorkspace";
import { useCompanySlug } from "../../../../../src/hooks/useCompanySlug";

/** Feature 074 US1 — template authoring surface; can save into a formula (US2). */
export default function NewFormulaPage() {
  const params = useParams<{ workspaceSlug: string }>();
  const slug = params.workspaceSlug;
  const companySlug = useCompanySlug();
  const { data: workspace } = useWorkspaceBySlug(slug);
  // Without the right to create formulas a template can be tried here, not saved.
  const mayCreate = useMyCapabilities(workspace?.id).hasCapability("create_formulas");

  return (
    <div className="p-6 max-w-5xl mx-auto">
      <div className="mb-6">
        <Link
          href={`/${slug}/formulas`}
          className="inline-flex items-center gap-1 text-sm text-text-muted hover:text-text transition-colors mb-3 focus:outline-none focus:ring-2 focus:ring-accent/50 rounded"
        >
          <ArrowLeft size={14} aria-hidden="true" />
          Back to Formulas
        </Link>
        <div className="flex items-center gap-2">
          <FlaskConical size={20} className="text-text-muted" aria-hidden="true" />
          <h1 className="text-lg font-semibold text-text">Formula Playground</h1>
        </div>
        <p className="mt-1 text-sm text-text-muted">
          Paste a Jinja template and sample variables, then run to preview output.
          {mayCreate ? "Give it a name and Save to turn it into a formula you can publish as an API." : "Your role does not include creating formulas, so it cannot be saved."}
        </p>
      </div>

      <FormulaPlayground
        saveContext={
          workspace && mayCreate
            ? { workspaceId: workspace.id, workspaceSlug: slug, companySlug }
            : undefined
        }
      />
    </div>
  );
}
