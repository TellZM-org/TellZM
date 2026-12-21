"use client";

import { useEffect } from "react";
import { useParams, useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { useWorkspaceBySlug } from "../../../../../src/hooks/useWorkspace";
import { useCompany } from "../../../../../src/hooks/useCompanies";

export default function WorkspaceBillingRedirectPage() {
  const params = useParams<{ workspaceSlug: string }>();
  const router = useRouter();

  const { data: workspace, isLoading: wsLoading } = useWorkspaceBySlug(params?.workspaceSlug);
  const { data: company, isLoading: companyLoading } = useCompany(workspace?.companyId);

  useEffect(() => {
    if (company?.slug) {
      router.replace(`/companies/${company.slug}/settings/billing`);
    }
  }, [company?.slug, router]);

  if (wsLoading || (workspace && companyLoading) || company?.slug) {
    return (
      <div className="flex items-center justify-center p-12">
        <Loader2 size={24} className="animate-spin text-text-muted" />
      </div>
    );
  }

  if (!wsLoading && !workspace) {
    return (
      <div className="max-w-xl mx-auto p-6">
        <div className="border border-danger/40 bg-danger/10 rounded-xl p-4 text-sm text-danger">
          Workspace not found.
        </div>
      </div>
    );
  }

  if (!companyLoading && workspace && !company) {
    return (
      <div className="max-w-xl mx-auto p-6">
        <div className="border border-danger/40 bg-danger/10 rounded-xl p-4 text-sm text-danger">
          Owning company not found for this workspace.
        </div>
      </div>
    );
  }

  return (
    <div className="flex items-center justify-center p-12">
      <Loader2 size={24} className="animate-spin text-text-muted" />
    </div>
  );
}
