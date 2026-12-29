"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { FlaskConical, Plus, Loader2, Circle } from "lucide-react";
import { formatDistanceToNow } from "date-fns";
import { useWorkspaceBySlug } from "../../../../src/hooks/useWorkspace";
import { useMyCapabilities } from "../../../../src/hooks/useCapabilities";
import { useFormulas } from "../../../../src/hooks/useFormulas";
import { useCompanySlug } from "../../../../src/hooks/useCompanySlug";
import type { FormulaStatus } from "@axon/shared-types";

function statusBadge(status: FormulaStatus) {
  if (status === "published") {
    return (
      <span className="inline-flex items-center gap-1 text-xs px-1.5 py-0.5 rounded-full bg-success/10 text-success">
        <Circle size={6} fill="currentColor" strokeWidth={0} />
        Published
      </span>
    );
  }
  if (status === "archived") {
    return (
      <span className="inline-flex items-center gap-1 text-xs px-1.5 py-0.5 rounded-full bg-text-muted/10 text-text-muted">
        <Circle size={6} fill="currentColor" strokeWidth={0} />
        Archived
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-xs px-1.5 py-0.5 rounded-full bg-warning/10 text-warning">
      <Circle size={6} fill="currentColor" strokeWidth={0} />
      Draft
    </span>
  );
}

/** Feature 074 T026 — workspace formula manager list. */
export default function FormulasPage() {
  const params = useParams<{ workspaceSlug: string }>();
  const companySlug = useCompanySlug();
  const { data: workspace, isLoading: wsLoading } = useWorkspaceBySlug(params.workspaceSlug);
  const { data: formulas, isLoading, isError } = useFormulas(workspace?.id);

  const mayCreate = useMyCapabilities(workspace?.id).hasCapability("create_formulas");

  const base = `${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/formulas`;

  return (
    <div className="p-6 max-w-2xl mx-auto">
      <div className="flex items-center justify-between mb-6">
        <div className="flex items-center gap-2">
          <FlaskConical size={20} className="text-text-muted" aria-hidden="true" />
          <h1 className="text-lg font-semibold text-text">Formulas</h1>
        </div>
        {mayCreate && <Link
          href={`${base}/new`}
          className="flex items-center gap-1.5 px-3 py-2 text-sm font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors focus:outline-none focus:ring-2 focus:ring-accent/50"
        >
          <Plus size={16} aria-hidden="true" />
          New formula
        </Link>}
      </div>

      <p className="text-sm text-text-muted mb-6">
        Author Jinja templates in the Playground, save them as versioned formulas, embed
        them on pages, and expose cached API endpoints.
      </p>

      {wsLoading || isLoading ? (
        <div className="flex justify-center py-8">
          <Loader2 className="animate-spin text-text-muted" size={24} aria-hidden="true" />
        </div>
      ) : isError ? (
        <p className="text-sm text-danger">You don&apos;t have access to formulas in this workspace.</p>
      ) : !formulas || formulas.length === 0 ? (
        <div className="border border-dashed border-border rounded-xl p-10 text-center">
          <FlaskConical size={32} className="mx-auto text-text-muted mb-3" aria-hidden="true" />
          <p className="text-sm text-text-muted mb-3">No formulas yet.</p>
          {mayCreate && <Link
            href={`${base}/new`}
            className="text-sm font-medium text-accent hover:text-accent-hover transition-colors"
          >
            Create your first formula in the Playground →
          </Link>}
        </div>
      ) : (
        <ul className="divide-y divide-border border border-border rounded-md overflow-hidden">
          {formulas.map((formula) => (
            <li key={formula.id}>
              <Link
                href={`${base}/${formula.id}`}
                className="flex items-center justify-between gap-3 px-3 py-2.5 hover:bg-surface-2 transition-colors no-underline"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="text-sm font-medium text-text truncate">{formula.name}</span>
                    {statusBadge(formula.status)}
                  </div>
                  <p className="text-xs text-text-muted truncate mt-0.5">
                    v{formula.currentVersion} · Updated{" "}
                    {formatDistanceToNow(new Date(formula.updatedAt), { addSuffix: true })}
                    {formula.readsPlatformData ? " · reads platform data" : ""}
                  </p>
                </div>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
