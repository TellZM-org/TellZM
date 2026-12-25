"use client";

import Link from "next/link";
import { format } from "date-fns";
import { AlertCircle, Loader2, X } from "lucide-react";
import { workflowV2 } from "@axon/shared-types";
import { ApiError } from "../../../lib/api-client";
import { ask } from "../../../lib/question";
import { errorMessage } from "../../../hooks/useWorkflowMutation";
import { useCompanySlug } from "../../../hooks/useCompanySlug";
import { useCancelRun, useWorkflowRun } from "../../../hooks/useWorkflowRuns";
import { ConditionResultList } from "./ConditionResultList";
import { STEP_STATUS_LABEL, causeOf, formatDuration } from "./labels";
import { RunItemLink } from "./RunItemLink";
import { RunStatusBadge } from "./RunStatusBadge";

// One run, read in full (spec 080, T068, FR-029): what started it, each condition with its expected
// and actual value, each step with its plain reason. A waiting run can be cancelled, after a
// confirmation; nothing else here changes a run. There is no retry: a run is a record of what
// happened.

export type RunDetailProps = {
  workflowId: string;
  /** The workspace's slug, for the item link. */
  workspaceSlug: string;
  runId: string;
  /** Cancelling needs edit access on the workflow; the server checks it too. */
  canCancel: boolean;
  onClose: () => void;
};

function when(iso: string): string {
  return format(new Date(iso), "MMM d, yyyy HH:mm:ss");
}

/** Why a chained start did not happen, in plain words (the step's `chainStopped` entries). */
export function chainStoppedText(entry: { workflowName: string; reason: "depth" | "loop" }): string {
  if (entry.reason === "depth") return `${entry.workflowName} was not started: 5 workflows already ran in a row`;
  return `${entry.workflowName} was not started: it would start itself again`;
}

/** The workflow's own address, the way the workflow list builds it. */
export function workflowHref(companySlug: string, workspaceSlug: string, workflowId: string): string {
  return `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/workflows/${encodeURIComponent(workflowId)}`;
}

export function RunDetail({ workflowId, workspaceSlug, runId, canCancel, onClose }: RunDetailProps) {
  const companySlug = useCompanySlug();
  const query = useWorkflowRun(runId);
  const cancel = useCancelRun();
  const run = query.data;

  const onCancel = async () => {
    const confirmed = await ask({
      title: "Cancel this waiting run?",
      message: "The run stops here. The steps after the wait will not happen.",
      confirm: "Cancel run",
      cancel: "Keep waiting",
      tone: "danger",
    });
    if (confirmed) cancel.mutate({ workflowId, runId });
  };

  const cancelFailure =
    cancel.error === null
      ? null
      : cancel.error instanceof ApiError && cancel.error.status === 409
        ? "This run is no longer waiting, so it cannot be cancelled."
        : errorMessage(cancel.error);

  const notFound = query.error instanceof ApiError && query.error.status === 404;

  return (
    <aside aria-label="Run details" className="flex w-96 min-w-[24rem] shrink-0 flex-col gap-4 overflow-y-auto rounded-lg border border-border bg-surface p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-text">Run details</h2>
        <button
          type="button"
          aria-label="Close run details"
          onClick={onClose}
          className="rounded p-1 text-text-muted hover:bg-surface-2 hover:text-text focus-visible:ring-2 focus-visible:ring-accent"
        >
          <X size={16} aria-hidden />
        </button>
      </div>

      {query.isPending && query.data === undefined && (
        <div role="status" aria-label="Loading run" className="flex justify-center py-10">
          <Loader2 size={20} className="animate-spin text-text-muted" />
        </div>
      )}

      {query.isError && (
        <div role="alert" className="flex flex-col gap-2 text-sm text-text">
          <p>{notFound ? "This run was not found." : "This run could not be loaded."}</p>
          {!notFound && (
            <button
              type="button"
              onClick={() => void query.refetch()}
              className="w-fit rounded-md border border-border px-3 py-1 text-text-muted hover:bg-surface-2 hover:text-text focus-visible:ring-2 focus-visible:ring-accent"
            >
              Try again
            </button>
          )}
        </div>
      )}

      {run !== undefined && (
        <>
          <div className="flex flex-col gap-2">
            <RunStatusBadge status={run.status} />
            {run.reason ? <p className="text-sm text-text">{run.reason}</p> : null}
            <p className="text-sm font-medium text-text">{run.ruleSummary}</p>
            {run.causedByWorkflow !== undefined && (
              <p className="text-sm text-text-muted">
                Started by a change from workflow{" "}
                <Link
                  href={workflowHref(companySlug, workspaceSlug, run.causedByWorkflow.id)}
                  className="text-accent hover:text-accent-hover"
                >
                  {run.causedByWorkflow.name}
                </Link>
              </p>
            )}
          </div>

          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-2 text-sm">
            <dt className="text-text-muted">Trigger</dt>
            <dd className="text-text">
              {run.eventType === null ? "Unknown trigger" : workflowV2.TRIGGERS[run.eventType].label}
            </dd>

            <dt className="text-text-muted">Item</dt>
            <dd className="min-w-0 text-text">
              <RunItemLink item={run.item} companySlug={companySlug} workspaceSlug={workspaceSlug} />
            </dd>

            <dt className="text-text-muted">Caused by</dt>
            <dd className="text-text">{causeOf(run)}</dd>

            <dt className="text-text-muted">Started</dt>
            <dd className="text-text">{when(run.startedAt)}</dd>

            <dt className="text-text-muted">Duration</dt>
            <dd className="text-text">{formatDuration(run.durationMs)}</dd>

            {run.status === "WAITING" && run.resumeAt !== undefined && (
              <>
                <dt className="text-text-muted">Resumes</dt>
                <dd className="text-text">{when(run.resumeAt)}</dd>
              </>
            )}
          </dl>

          {run.status === "WAITING" && canCancel && (
            <div className="flex flex-col gap-2">
              <button
                type="button"
                onClick={() => void onCancel()}
                disabled={cancel.isPending}
                className="inline-flex w-fit items-center gap-2 rounded-md border border-danger/40 px-3 py-1.5 text-sm font-medium text-danger hover:bg-danger/10 focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50"
              >
                {cancel.isPending && <Loader2 size={14} className="animate-spin" aria-hidden />}
                {cancel.isPending ? "Cancelling\u2026" : "Cancel run"}
              </button>
              {cancelFailure !== null && (
                <p role="alert" className="flex items-start gap-2 text-sm text-danger">
                  <AlertCircle size={14} className="mt-0.5 shrink-0" aria-hidden />
                  {cancelFailure}
                </p>
              )}
            </div>
          )}

          {run.item.closed && (
            <p className="text-sm text-text-muted">
              You cannot open the item of this run, so its conditions and the details of its steps are not shown.
            </p>
          )}

          {/* A skipped run never looked at its conditions. */}
          {!run.item.closed && run.status !== "SKIPPED" && (
            <section aria-labelledby="run-conditions" className="flex flex-col gap-2">
              <h3 id="run-conditions" className="text-xs font-semibold uppercase tracking-wider text-text-muted">
                Conditions
              </h3>
              <ConditionResultList results={run.conditionResults} />
            </section>
          )}

          <section aria-labelledby="run-steps" className="flex flex-col gap-2">
            <h3 id="run-steps" className="text-xs font-semibold uppercase tracking-wider text-text-muted">
              Steps
            </h3>
            {run.steps.length === 0 ? (
              <p className="text-sm text-text-muted">No step ran.</p>
            ) : (
              <ol className="flex flex-col gap-3">
                {run.steps.map((step) => (
                  <li key={step.stepId} className="flex flex-col gap-1 rounded-md border border-border px-3 py-2 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium text-text">{step.label}</span>
                      <span className="rounded-full bg-surface-2 px-2 py-0.5 text-xs text-text-muted">
                        {step.status === "succeeded" &&
                        step.details !== null &&
                        typeof step.details === "object" &&
                        !Array.isArray(step.details) &&
                        (step.details as { queued?: boolean }).queued
                          ? "Queued for delivery"
                          : STEP_STATUS_LABEL[step.status]}
                      </span>
                      {step.attempt > 1 && <span className="text-xs text-text-muted">Attempt {step.attempt}</span>}
                    </div>
                    {step.plainReason !== null && <p className="text-xs text-text-muted">{step.plainReason}</p>}
                    {step.chainStopped?.map((entry, index) => (
                      <p key={`${entry.reason}-${index}`} className="text-xs text-warning">
                        {chainStoppedText(entry)}
                      </p>
                    ))}
                    {step.startedAt !== null && (
                      <p className="text-xs text-text-muted">
                        {when(step.startedAt)}
                        {step.finishedAt !== null ? ` to ${format(new Date(step.finishedAt), "HH:mm:ss")}` : ""}
                      </p>
                    )}
                    {step.details !== null && (
                      <details className="text-xs text-text-muted">
                        <summary className="cursor-pointer hover:text-text">Details</summary>
                        <pre className="mt-1 max-h-40 overflow-auto rounded bg-surface-2 p-2 text-text">{JSON.stringify(step.details, null, 2)}</pre>
                      </details>
                    )}
                  </li>
                ))}
              </ol>
            )}
          </section>
        </>
      )}
    </aside>
  );
}
