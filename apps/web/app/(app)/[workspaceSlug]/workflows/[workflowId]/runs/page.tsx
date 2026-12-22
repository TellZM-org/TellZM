"use client";

import { Suspense, useState, use } from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useCompanySlug } from "../../../../../../src/hooks/useCompanySlug";
import { useWorkflow } from "../../../../../../src/hooks/useWorkflow";
import { RunDetail } from "../../../../../../src/components/workflows/runs/RunDetail";
import { RunList } from "../../../../../../src/components/workflows/runs/RunList";
import { isRunStatus } from "../../../../../../src/components/workflows/runs/labels";

// The run history page (spec 080, T068). The summary links here with `?ruleId=` (and the list may
// add `?status=`); those become the filters the list starts from. The open run is `?run=<id>`: it is
// read once on load, and written with `router.replace` when a run is opened or closed, so a link to
// a run (or a reload) opens it again. The list keeps the person's own filter changes after the load.

type RunsParams = { workspaceSlug: string; workflowId: string };

function WorkflowRunsView({ params }: { params: RunsParams }) {
  const { workspaceSlug, workflowId } = params;
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname() ?? "";
  const companySlug = useCompanySlug();
  const query = useWorkflow(workflowId);
  const detail = query.data;
  const [selectedRunId, setSelectedRunId] = useState<string | null>(searchParams.get("run"));

  const initialRuleId = searchParams.get("ruleId");
  const initialStatuses = searchParams.getAll("status").filter(isRunStatus);
  const detailPath = `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/workflows/${workflowId}`;

  /** Opens or closes a run and writes it to the address, keeping the other parameters. */
  const selectRun = (runId: string | null) => {
    setSelectedRunId(runId);
    const next = new URLSearchParams(searchParams.toString());
    if (runId === null) next.delete("run");
    else next.set("run", runId);
    const search = next.toString();
    router.replace(search === "" ? pathname : `${pathname}?${search}`, { scroll: false });
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-6 py-4">
        <div className="min-w-0">
          <h1 className="text-lg font-semibold text-text">Run history</h1>
          {detail !== undefined && <p className="truncate text-sm text-text-muted">{detail.name}</p>}
        </div>
        <Link href={detailPath} className="text-sm text-accent hover:text-accent-hover">
          Back to workflow
        </Link>
      </div>

      <div className="flex min-h-0 flex-1 items-start gap-6 overflow-y-auto p-6">
        {query.isError && detail === undefined ? (
          <p role="alert" className="text-sm text-text">This workflow could not be loaded, so its runs cannot be shown.</p>
        ) : (
          <RunList
            workflowId={workflowId}
            workspaceSlug={workspaceSlug}
            rules={(detail?.rules ?? []).map((rule) => ({ id: rule.id, summary: rule.summary }))}
            initialRuleId={initialRuleId}
            initialStatuses={initialStatuses}
            selectedRunId={selectedRunId}
            onSelectRun={selectRun}
          />
        )}

        {selectedRunId !== null && (
          <RunDetail
            key={selectedRunId}
            workflowId={workflowId}
            workspaceSlug={workspaceSlug}
            runId={selectedRunId}
            canCancel={detail?.permissions.canEdit ?? false}
            onClose={() => selectRun(null)}
          />
        )}
      </div>
    </div>
  );
}

export default function WorkflowRunsPage(props: { params: Promise<RunsParams> }) {
  const params = use(props.params);
  // `useSearchParams` needs a Suspense boundary so the page can render before the URL is read.
  return (
    <Suspense fallback={null}>
      <WorkflowRunsView params={params} />
    </Suspense>
  );
}
