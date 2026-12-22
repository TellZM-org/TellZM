"use client";

import { use } from "react";
import Link from "next/link";
import { CheckSquare, ArrowLeft } from "lucide-react";
import { GtdTableView } from "../../../../../src/components/gtd/GtdTableView";
import { useCompanySlug } from "../../../../../src/hooks/useCompanySlug";

export default function GtdPage(props: { params: Promise<{ workspaceSlug: string }> }) {
  const params = use(props.params);
  const companySlug = useCompanySlug();
  return (
    <div className="p-8 max-w-6xl">
      {/* Header */}
      <div className="flex items-center gap-3 mb-6">
        <Link
          href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/data`}
          className="text-text-muted hover:text-text no-underline"
        >
          <ArrowLeft size={16} />
        </Link>
        <div>
          <h1 className="text-xl font-semibold text-text flex items-center gap-2">
            <CheckSquare size={20} className="text-accent" />
            Get Things Done
          </h1>
          <p className="text-sm text-text-muted mt-0.5">
            Personal task management -- capture, organize, and track everything.
          </p>
        </div>
      </div>

      {/* GTD table view */}
      <GtdTableView workspaceSlug={params.workspaceSlug} />
    </div>
  );
}
