"use client";

import { useEffect, use } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { useWorkspaces } from "../../../../../src/hooks/useWorkspace";
import { useBaseViews } from "../../../../../src/hooks/useBaseViews";
import { useBaseTable } from "../../../../../src/hooks/useBaseTables";
import { TableUnavailable } from "../../../../../src/components/access/TableUnavailable";
import { isClosedAnswer } from "../../../../../src/lib/closed-answer";
import { useCompanySlug } from "../../../../../src/hooks/useCompanySlug";

export default function TablePage(props: { params: Promise<{ workspaceSlug: string; tableId: string }> }) {
  const params = use(props.params);
  const companySlug = useCompanySlug();
  const router = useRouter();
  const { data: workspaces } = useWorkspaces();
  const workspace = workspaces?.find((w: { slug: string }) => w.slug === params.workspaceSlug);
  const workspaceId = workspace?.id as string | undefined;
  const { data: views } = useBaseViews(workspaceId, {
    sourceKind: "custom",
    sourceId: params.tableId,
  });

  const { error } = useBaseTable(params.tableId);

  useEffect(() => {
    if (views && views.length > 0) {
      router.replace(`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/data/${params.tableId}/${views[0]!.id}`);
    }
  }, [views, params, router]);

  if (isClosedAnswer(error)) return <TableUnavailable />;

  return (
    <div className="flex justify-center p-12">
      <Loader2 className="animate-spin text-text-muted" />
    </div>
  );
}
