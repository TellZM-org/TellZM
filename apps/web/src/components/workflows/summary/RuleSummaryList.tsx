"use client";

import Link from "next/link";
import { useSetRuleActive } from "../../../hooks/useWorkflowMutation";
import type { RuleView, WorkflowApprovalView } from "../../../hooks/useWorkflow";
import { pausedText, ruleSentence } from "./sentences";
import { useRuleNames } from "./useRuleNames";

// The read-only summary of a workflow's rules (spec 080, T053). It is the summary tab on the
// detail page and the expandable panel on the list. It shows the saved rules; unsaved edits
// on the canvas are not in it.

export type RuleSummaryListProps = {
  workflowId: string;
  workspaceId: string;
  rules: RuleView[];
  canEdit: boolean;
  /** The workflow's approval, shown once for the whole workflow, not per rule. */
  approval: WorkflowApprovalView;
  /** Where the rule's runs live, without the rule: the runs link adds `?ruleId=`. */
  runsBasePath: string;
  /** Told when one of the person's own switches is saved, with the workflow's version after it. */
  onRuleToggled?: (result: { ruleId: string; isActive: boolean; version: number }) => void;
};

export function RuleSummaryList({
  workflowId,
  workspaceId,
  rules,
  canEdit,
  approval,
  runsBasePath,
  onRuleToggled,
}: RuleSummaryListProps) {
  const setRuleActive = useSetRuleActive(workflowId, workspaceId);
  // Only rules that have steps can name a section (a rule that still needs conversion has none).
  const names = useRuleNames(workspaceId, rules.flatMap((rule) => ("steps" in rule ? [rule] : [])));

  if (rules.length === 0) {
    return <p className="px-1 py-6 text-sm text-text-muted">This workflow has no rules yet.</p>;
  }

  return (
    <div className="space-y-3">
      {approval.state !== "not_needed" && (
        <p className="text-sm text-text-muted">Approval for this workflow: {approval.state.replace(/_/g, " ")}</p>
      )}
      <ol className="divide-y divide-border rounded-lg border border-border bg-surface" aria-label="Rules">
      {rules.map((rule, index) => {
        const number = index + 1;
        const paused = pausedText(rule.pausedReason);
        const readOnly = rule.needsConversion;
        const switchDisabled = !canEdit || readOnly || setRuleActive.isPending;
        return (
          <li key={rule.id} className="flex items-start gap-4 px-4 py-3">
            <div className="min-w-0 flex-1 space-y-1">
              <p className="text-sm font-medium text-text">Rule {number}</p>
              {rule.needsConversion ? (
                <p className="text-sm text-text-muted">
                  Saved before the workflow rebuild. It is read-only until it is converted, and a save of the workflow is refused until then.
                </p>
              ) : (
                <p className="text-sm text-text">{ruleSentence(rule, names)}</p>
              )}
              {paused !== null && <p className="text-xs text-warning">{paused}</p>}
              <Link
                href={`${runsBasePath}/runs?ruleId=${encodeURIComponent(rule.id)}`}
                className="text-xs text-accent hover:text-accent-hover"
              >
                View runs
              </Link>
            </div>
            <button
              type="button"
              role="switch"
              aria-checked={rule.isActive}
              aria-label={`Rule ${number} on`}
              disabled={switchDisabled}
              onClick={() =>
                setRuleActive.mutate(
                  { ruleId: rule.id, isActive: !rule.isActive },
                  { onSuccess: (result) => onRuleToggled?.({ ruleId: result.ruleId, isActive: result.isActive, version: result.version }) },
                )
              }
              className={`relative mt-1 inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${
                rule.isActive ? "bg-accent" : "bg-surface-2"
              }`}
            >
              <span
                className={`inline-block h-3.5 w-3.5 rounded-full bg-white transition-transform ${
                  rule.isActive ? "translate-x-4" : "translate-x-1"
                }`}
              />
            </button>
          </li>
        );
      })}
      </ol>
    </div>
  );
}
