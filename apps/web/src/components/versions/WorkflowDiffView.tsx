"use client";

import type { WorkflowSnapshotPayload } from "@axon/shared-types";

/**
 * Read-only preview of a workflow snapshot.
 *
 * v1: structural listing of rules with trigger type + condition/action counts.
 * A side-by-side structural diff against the previous version isn't shown — the
 * "current state" isn't readily available without an extra fetch and the
 * single-version view is the more common case (restore confirmation).
 */
export function WorkflowDiffView({ payload }: { payload: WorkflowSnapshotPayload }) {
  return (
    <div className="h-full overflow-y-auto p-6 max-w-3xl mx-auto">
      <h1 className="text-2xl font-semibold text-text mb-1">{payload.workflow.name}</h1>
      {payload.workflow.description ? (
        <p className="text-text-muted mb-4">{payload.workflow.description}</p>
      ) : (
        <p className="text-text-muted italic mb-4">No description.</p>
      )}
      <div className="text-sm text-text-muted mb-2">
        {payload.workflow.isActive ? "Active" : "Inactive"} · {payload.rules.length} rule(s)
      </div>
      <div className="space-y-3">
        {payload.rules.map((r) => {
          const trigger = r.trigger as { type?: string } | null;
          const conds = Array.isArray(r.conditions) ? r.conditions.length : 0;
          const actions = Array.isArray(r.actions) ? r.actions.length : 0;
          return (
            <div key={r.id} className="border border-border rounded p-3 bg-surface">
              <div className="flex items-center justify-between text-sm">
                <span className="text-text">Rule #{r.sortOrder + 1}</span>
                <span className="text-text-muted text-xs">{r.isActive ? "active" : "inactive"}</span>
              </div>
              <dl className="mt-2 grid grid-cols-2 gap-1 text-xs">
                <dt className="text-text-muted">Trigger</dt>
                <dd className="text-text">{trigger?.type ?? "—"}</dd>
                <dt className="text-text-muted">Conditions</dt>
                <dd className="text-text">{conds}</dd>
                <dt className="text-text-muted">Actions</dt>
                <dd className="text-text">{actions}</dd>
                <dt className="text-text-muted">Condition logic</dt>
                <dd className="text-text">{r.conditionLogic}</dd>
              </dl>
            </div>
          );
        })}
      </div>
    </div>
  );
}
