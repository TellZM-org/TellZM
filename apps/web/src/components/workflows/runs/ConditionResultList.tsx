"use client";

import { Check, X } from "lucide-react";
import type { workflowV2 } from "@axon/shared-types";
import { OPERATOR_WORDS, formatValue } from "./labels";

// Each condition of a rule with its expected and actual value (spec 080, FR-029). The run history
// and the test panel both show it, so the wording stays the same in both.

export function ConditionResultList({ results }: { results: workflowV2.RunConditionResult[] }) {
  if (results.length === 0) return <p className="text-sm text-text-muted">This rule has no conditions.</p>;
  return (
    <ul className="flex flex-col gap-2">
      {results.map((result, index) => (
        <li key={`condition-${index}`} className="flex items-start gap-2 text-sm">
          <span className="mt-0.5 shrink-0">
            {result.passed ? (
              <Check size={14} className="text-success" aria-label="Passed" />
            ) : (
              <X size={14} className="text-danger" aria-label="Did not pass" />
            )}
          </span>
          <div className="min-w-0">
            <p className="text-text">
              {result.fieldLabel} {OPERATOR_WORDS[result.op]} {formatValue(result.expected)}
            </p>
            <p className="text-xs text-text-muted">
              Actual: {formatValue(result.actual)} · {result.passed ? "Passed" : "Did not pass"}
            </p>
          </div>
        </li>
      ))}
    </ul>
  );
}
