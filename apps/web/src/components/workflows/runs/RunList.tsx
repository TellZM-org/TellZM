"use client";

import { useState } from "react";
import { format } from "date-fns";
import { Loader2 } from "lucide-react";
import { workflowV2 } from "@axon/shared-types";
import { Combobox, type ComboboxOption } from "../../ui/Combobox";
import { useCompanySlug } from "../../../hooks/useCompanySlug";
import { DEFAULT_PAGE_SIZE, useWorkflowRuns, type RunFilters, type RunStatus } from "../../../hooks/useWorkflowRuns";
import { RUN_STATUS_LABEL, causeOf, formatDuration, isRunStatus } from "./labels";
import { RunItemLink } from "./RunItemLink";
import { RunStatusBadge } from "./RunStatusBadge";

// The run history of one workflow (spec 080, T068, FR-029): paged, filtered by rule, outcome and
// date, one row per run. A row's Details button opens the run in RunDetail beside the list. The
// filters start from the URL the summary links with (`?ruleId=`, `?status=`).

export type RunListProps = {
  workflowId: string;
  /** The workspace's slug, for the item links. */
  workspaceSlug: string;
  rules: { id: string; summary: string }[];
  initialRuleId: string | null;
  initialStatuses: RunStatus[];
  selectedRunId: string | null;
  onSelectRun: (runId: string) => void;
};

const STATUS_OPTIONS: ComboboxOption[] = workflowV2.RUN_STATUSES.map((status) => ({
  value: status,
  label: RUN_STATUS_LABEL[status],
}));

/** Narrows the values a Combobox hands back to run statuses; anything else is dropped. */
function statusesOf(values: string[]): RunStatus[] {
  return values.filter(isRunStatus);
}

export function RunList({
  workflowId,
  workspaceSlug,
  rules,
  initialRuleId,
  initialStatuses,
  selectedRunId,
  onSelectRun,
}: RunListProps) {
  const companySlug = useCompanySlug();
  const [filters, setFilters] = useState<RunFilters>({
    ruleId: initialRuleId,
    statuses: initialStatuses,
    from: null,
    to: null,
    page: 1,
    pageSize: DEFAULT_PAGE_SIZE,
  });
  const runs = useWorkflowRuns(workflowId, filters);

  // Any filter change goes back to the first page; a page change keeps the filters.
  const change = (patch: Partial<RunFilters>) => {
    setFilters((current) => ({ ...current, ...patch, page: patch.page ?? 1 }));
  };

  const ruleOptions: ComboboxOption[] = rules.map((rule) => ({ value: rule.id, label: rule.summary }));
  const total = runs.data?.meta.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / filters.pageSize));

  return (
    <section aria-label="Runs" className="flex min-w-0 flex-1 flex-col gap-4">
      <div role="search" aria-label="Filter runs" className="grid grid-cols-1 gap-3 md:grid-cols-4">
        <Combobox
          label="Rule"
          labelVisible
          value={filters.ruleId}
          options={ruleOptions}
          clearable
          placeholder="All rules"
          emptyText="This workflow has no rules"
          onChange={(value) => change({ ruleId: value })}
        />
        <Combobox
          label="Outcome"
          labelVisible
          multiple
          value={filters.statuses}
          options={STATUS_OPTIONS}
          placeholder="Any outcome"
          onChange={(values) => change({ statuses: statusesOf(values) })}
        />
        <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
          From
          <input
            type="date"
            value={filters.from ?? ""}
            onChange={(event) => change({ from: event.target.value === "" ? null : event.target.value })}
            className="rounded-md border border-border bg-bg px-2 py-1 text-sm text-text outline-none focus-visible:ring-2 focus-visible:ring-accent"
          />
        </label>
        <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
          To
          <input
            type="date"
            value={filters.to ?? ""}
            onChange={(event) => change({ to: event.target.value === "" ? null : event.target.value })}
            className="rounded-md border border-border bg-bg px-2 py-1 text-sm text-text outline-none focus-visible:ring-2 focus-visible:ring-accent"
          />
        </label>
      </div>

      {runs.isPending && runs.data === undefined && (
        <div role="status" aria-label="Loading runs" className="flex justify-center py-16">
          <Loader2 size={24} className="animate-spin text-text-muted" />
        </div>
      )}

      {runs.isError && (
        <div role="alert" className="flex items-center justify-between gap-3 rounded-md border border-border bg-danger/10 px-4 py-3 text-sm text-text">
          <span>The runs could not be loaded.</span>
          <button
            type="button"
            onClick={() => void runs.refetch()}
            className="rounded-md border border-border px-3 py-1 text-text-muted hover:bg-surface-2 hover:text-text focus-visible:ring-2 focus-visible:ring-accent"
          >
            Try again
          </button>
        </div>
      )}

      {runs.data !== undefined && runs.data.items.length === 0 && (
        <p className="py-12 text-center text-sm text-text-muted">No runs match these filters.</p>
      )}

      {runs.data !== undefined && runs.data.items.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-border">
          <table className="w-full text-sm">
            <thead>
              <tr className="bg-surface-2 text-left text-text-muted">
                <th scope="col" className="px-3 py-2 font-medium">Outcome</th>
                <th scope="col" className="px-3 py-2 font-medium">Rule</th>
                <th scope="col" className="px-3 py-2 font-medium">Item</th>
                <th scope="col" className="px-3 py-2 font-medium">Caused by</th>
                <th scope="col" className="px-3 py-2 font-medium">Started</th>
                <th scope="col" className="px-3 py-2 font-medium">Duration</th>
                <th scope="col" className="px-3 py-2 font-medium">
                  <span className="sr-only">Open</span>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {runs.data.items.map((run) => {
                const started = format(new Date(run.startedAt), "MMM d, yyyy HH:mm");
                return (
                  <tr key={run.id} className={run.id === selectedRunId ? "bg-accent/5" : undefined}>
                    <td className="px-3 py-2">
                      <RunStatusBadge status={run.status} />
                    </td>
                    <td className="px-3 py-2 text-text">{run.ruleSummary}</td>
                    <td className="px-3 py-2">
                      <RunItemLink item={run.item} companySlug={companySlug} workspaceSlug={workspaceSlug} />
                    </td>
                    <td className="px-3 py-2 text-text-muted">{causeOf(run)}</td>
                    <td className="px-3 py-2 text-text-muted">{started}</td>
                    <td className="px-3 py-2 text-text-muted">{formatDuration(run.durationMs)}</td>
                    <td className="px-3 py-2">
                      <button
                        type="button"
                        aria-pressed={run.id === selectedRunId}
                        aria-label={`Show run from ${started}`}
                        onClick={() => onSelectRun(run.id)}
                        className="rounded-md px-2 py-1 text-xs font-medium text-accent hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent"
                      >
                        Details
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {runs.data !== undefined && total > 0 && (
        <nav aria-label="Pages" className="flex items-center justify-between text-sm text-text-muted">
          <button
            type="button"
            disabled={filters.page <= 1 || runs.isFetching}
            onClick={() => change({ page: filters.page - 1 })}
            className="rounded-md border border-border px-3 py-1 hover:bg-surface-2 hover:text-text disabled:cursor-not-allowed disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-accent"
          >
            Previous
          </button>
          <span>
            Page {filters.page} of {pages} ({total} {total === 1 ? "run" : "runs"})
          </span>
          <button
            type="button"
            disabled={filters.page >= pages || runs.isFetching}
            onClick={() => change({ page: filters.page + 1 })}
            className="rounded-md border border-border px-3 py-1 hover:bg-surface-2 hover:text-text disabled:cursor-not-allowed disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-accent"
          >
            Next
          </button>
        </nav>
      )}
    </section>
  );
}
