"use client";

import { useEffect, useMemo, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Loader2, AlertCircle } from "lucide-react";
import { useSocketEvent } from "../../lib/socket";
import { formulaKeys, useFormula, useRunFormula } from "../../hooks/useFormulas";

type FormulaBlockProps = {
  formulaId: string;
  bindings?: Record<string, unknown>;
  workspaceId?: string;
};

function stableVariablesKey(variables: Record<string, unknown>): string {
  try {
    return JSON.stringify(variables);
  } catch {
    return "";
  }
}

/** Resolve static binding values (context refs are passed through as-is when string). */
function resolveBindings(bindings: Record<string, unknown> | undefined): Record<string, unknown> {
  if (!bindings) return {};
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(bindings)) {
    out[key] = value;
  }
  return out;
}

/**
 * Feature 074 US2 — render a published formula's output on a Page/Wiki block.
 * Viewers see output only; refetches on workspace `formula:updated` events.
 */
export function FormulaBlock({ formulaId, bindings, workspaceId }: FormulaBlockProps) {
  const queryClient = useQueryClient();
  const { data: formula, isLoading: metaLoading, error: metaError } = useFormula(formulaId);
  const { mutateAsync: runMutation } = useRunFormula(formulaId);

  const variables = useMemo(() => resolveBindings(bindings), [bindings]);
  const variablesKey = stableVariablesKey(variables);

  const [output, setOutput] = useState<string | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const [runGeneration, setRunGeneration] = useState(0);

  useEffect(() => {
    if (!formula || formula.status !== "published") return;

    let cancelled = false;
    setIsRunning(true);
    setRenderError(null);

    void (async () => {
      try {
        const result = await runMutation({ variables });
        if (cancelled) return;
        if ("output" in result) {
          setOutput(result.output);
          setRenderError(null);
        } else if ("error" in result) {
          setOutput(null);
          setRenderError(result.error.message);
        }
      } catch {
        if (!cancelled) {
          setOutput(null);
          setRenderError("Failed to render formula");
        }
      } finally {
        if (!cancelled) setIsRunning(false);
      }
    })();

    return () => {
      cancelled = true;
    };
    // Keyed on stable scalars (not the `formula` object, whose identity can
    // change between renders and would re-run this effect on every state
    // update — flipping back to the loading state in a loop). `variables` is
    // represented by its serialized `variablesKey`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [formula?.id, formula?.status, formula?.currentVersion, variablesKey, runMutation, runGeneration]);

  useSocketEvent("formula:updated", (payload) => {
    const data = payload as { formulaId?: string; workspaceId?: string };
    if (data.formulaId !== formulaId) return;
    if (workspaceId && data.workspaceId && data.workspaceId !== workspaceId) return;
    void queryClient.invalidateQueries({ queryKey: formulaKeys.detail(formulaId) });
    setRunGeneration((g) => g + 1);
  });

  if (metaLoading || isRunning) {
    return (
      <div className="px-3 py-4 bg-surface-2 border border-border rounded-lg text-sm text-text-muted text-center flex items-center justify-center gap-2">
        <Loader2 size={14} className="animate-spin" aria-hidden="true" />
        Loading formula…
      </div>
    );
  }

  if (metaError || !formula) {
    return (
      <div
        className="px-3 py-4 bg-surface-2 border border-border rounded-lg text-sm text-text-muted text-center italic"
        data-testid="formula-block-unavailable"
      >
        Formula unavailable
      </div>
    );
  }

  if (formula.status !== "published") {
    return (
      <div
        className="px-3 py-4 bg-surface-2 border border-border rounded-lg text-sm text-text-muted text-center italic"
        data-testid="formula-block-unpublished"
      >
        Formula not published
      </div>
    );
  }

  if (renderError) {
    return (
      <div
        className="px-3 py-4 bg-surface-2 border border-border rounded-lg text-sm text-danger text-center"
        data-testid="formula-block-error"
      >
        <AlertCircle size={14} className="inline mr-1" aria-hidden="true" />
        {renderError}
      </div>
    );
  }

  if (output === null) {
    return (
      <div className="px-3 py-4 bg-surface-2 border border-border rounded-lg text-sm text-text-muted text-center italic">
        No output
      </div>
    );
  }

  return (
    <div
      className="px-3 py-3 bg-surface border border-border rounded-lg"
      data-testid="formula-block-output"
    >
      <div className="text-xs text-text-muted mb-1 font-medium">{formula.name}</div>
      <pre className="whitespace-pre-wrap break-words font-mono text-sm text-text" dir="auto">
        {output}
      </pre>
    </div>
  );
}
