"use client";

import { useCallback, useId, useState } from "react";
import type { InputVariableDecl } from "@axon/shared-types";
import { useRouter } from "next/navigation";
import { Play, Loader2, AlertCircle, Save } from "lucide-react";
import { usePreviewFormula, useCreateFormula } from "../../hooks/useFormulas";
import { ApiError } from "../../lib/api-client";

const DEFAULT_TEMPLATE = `{%- if order.store == 'store_en' -%}
{%- if order.delivery_type == 'HOME' -%}
Delivery will start on {{ order.shipping_date }} from 8:00 AM.
{%- elif order.delivery_type == 'PICKUP' -%}
Please collect your order on {{ order.shipping_date }} from 10:00 AM.
{%- else -%}
Delivery note for {{ order.delivery_type }} on {{ order.shipping_date }}.
{%- endif -%}
{%- elif order.store == 'store_fr' -%}
{%- if order.delivery_type == 'HOME' -%}
La livraison commencera le {{ order.shipping_date }} à 8h00.
{%- else -%}
Note de livraison : {{ order.delivery_type }} le {{ order.shipping_date }}.
{%- endif -%}
{%- else -%}
Unknown store.
{%- endif -%}`;

const DEFAULT_VARIABLES = `{
  "order": {
    "shipping_date": "Friday 19th of September, 2025",
    "delivery_type": "HOME",
    "store": "store_en"
  }
}`;

function sampleValueForDecl(decl: InputVariableDecl): unknown {
  if (decl.example !== undefined) return decl.example;
  switch (decl.type) {
    case "number":
      return 0;
    case "boolean":
      return false;
    case "array":
      return [];
    case "object":
      return {};
    default:
      return "";
  }
}

/** One value for each input of a formula, to start from. */
export function sampleVariables(inputs: InputVariableDecl[]): Record<string, unknown> {
  return Object.fromEntries(inputs.map((input) => [input.key, sampleValueForDecl(input)]));
}

type FormulaPlaygroundProps = {
  /** When editing a saved formula, ties preview runs to execution logs (FR-021). */
  formulaId?: string;
  /** What the editor starts with: a saved formula's own template and inputs. */
  initialTemplate?: string;
  initialVariablesJson?: string;
  /** When present, the Playground can persist the current template as a new
   *  formula (US1→US2 bridge) and navigate to its manage page. */
  saveContext?: {
    workspaceId: string;
    workspaceSlug: string;
    companySlug: string | null;
  };
};

export function FormulaPlayground({
  formulaId,
  saveContext,
  initialTemplate,
  initialVariablesJson,
}: FormulaPlaygroundProps = {}) {
  const templateId = useId();
  const variablesId = useId();
  const outputId = useId();
  const nameId = useId();
  const router = useRouter();
  const createFormula = useCreateFormula(saveContext?.workspaceId ?? "");
  const [name, setName] = useState("");
  const [saveError, setSaveError] = useState<string | null>(null);

  const [template, setTemplate] = useState(initialTemplate || DEFAULT_TEMPLATE);
  const [variablesJson, setVariablesJson] = useState(initialVariablesJson ?? DEFAULT_VARIABLES);
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [output, setOutput] = useState<string | null>(null);
  const [renderError, setRenderError] = useState<{
    code: string;
    message: string;
    line?: number;
  } | null>(null);

  const preview = usePreviewFormula();

  const handleRun = useCallback(async () => {
    setJsonError(null);
    setOutput(null);
    setRenderError(null);

    let variables: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(variablesJson);
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
        setJsonError("Variables must be a JSON object.");
        return;
      }
      variables = parsed as Record<string, unknown>;
    } catch {
      setJsonError("Invalid JSON — fix the sample variables before running.");
      return;
    }

    try {
      const result = await preview.mutateAsync({
        template,
        variables,
        ...(formulaId ? { formulaId } : {}),
      });

      if ("output" in result) {
        setOutput(result.output);
      } else if ("error" in result) {
        setRenderError(result.error);
      }
    } catch (err) {
      setRenderError({
        code: err instanceof ApiError ? err.code : "REQUEST_FAILED",
        message: err instanceof ApiError ? err.message : err instanceof Error ? err.message : "Preview request failed.",
      });
    }
  }, [preview, template, variablesJson, formulaId]);

  const handleSave = useCallback(async () => {
    if (!saveContext) return;
    setSaveError(null);
    const trimmed = name.trim();
    if (!trimmed) {
      setSaveError("Give the formula a name before saving.");
      return;
    }
    if (!template.trim()) {
      setSaveError("The template is empty.");
      return;
    }
    try {
      const created = await createFormula.mutateAsync({ name: trimmed, template });
      const prefix = saveContext.companySlug ? `/${saveContext.companySlug}` : "";
      router.push(`${prefix}/${saveContext.workspaceSlug}/formulas/${created.id}`);
    } catch (err) {
      setSaveError(
        err instanceof ApiError ? err.message : err instanceof Error ? err.message : "Failed to save the formula.",
      );
    }
  }, [saveContext, name, template, createFormula, router]);

  const isRunning = preview.isPending;

  return (
    <div className="space-y-6">
      <div className="grid gap-6 lg:grid-cols-2">
        <div>
          <label htmlFor={templateId} className="block text-sm font-medium text-text mb-1.5">
            Jinja template
          </label>
          <textarea
            id={templateId}
            value={template}
            onChange={(e) => setTemplate(e.target.value)}
            spellCheck={false}
            rows={16}
            className="w-full px-3 py-2 text-sm font-mono bg-bg border border-border rounded-md text-text focus:outline-none focus:ring-2 focus:ring-accent/50 focus:border-accent transition-colors resize-y min-h-[12rem]"
            aria-describedby={`${templateId}-hint`}
          />
          <p id={`${templateId}-hint`} className="mt-1.5 text-xs text-text-muted">
            Use {"{{ }}"} and {"{% %}"} Jinja syntax. Output is plain text.
          </p>
        </div>

        <div>
          <label htmlFor={variablesId} className="block text-sm font-medium text-text mb-1.5">
            Sample variables (JSON)
          </label>
          <textarea
            id={variablesId}
            value={variablesJson}
            onChange={(e) => {
              setVariablesJson(e.target.value);
              if (jsonError) setJsonError(null);
            }}
            spellCheck={false}
            rows={16}
            className={`w-full px-3 py-2 text-sm font-mono bg-bg border rounded-md text-text focus:outline-none focus:ring-2 focus:ring-accent/50 focus:border-accent transition-colors resize-y min-h-[12rem] ${
              jsonError ? "border-danger" : "border-border"
            }`}
            aria-invalid={jsonError ? true : undefined}
            aria-describedby={jsonError ? `${variablesId}-error` : `${variablesId}-hint`}
          />
          {jsonError ? (
            <p id={`${variablesId}-error`} className="mt-1.5 text-xs text-danger flex items-center gap-1">
              <AlertCircle size={12} aria-hidden="true" />
              {jsonError}
            </p>
          ) : (
            <p id={`${variablesId}-hint`} className="mt-1.5 text-xs text-text-muted">
              Object keyed by variable names passed into the template.
            </p>
          )}
        </div>
      </div>

      <div className="flex items-center gap-3">
        <button
          type="button"
          onClick={() => void handleRun()}
          disabled={isRunning}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-accent/50"
        >
          {isRunning ? (
            <>
              <Loader2 size={16} className="animate-spin" aria-hidden="true" />
              Running…
            </>
          ) : (
            <>
              <Play size={16} aria-hidden="true" />
              Run
            </>
          )}
        </button>
        {preview.isError && !renderError && (
          <span className="text-sm text-danger">Network error — try again.</span>
        )}
      </div>

      {saveContext && (
        <div className="border-t border-border pt-4">
          <label htmlFor={nameId} className="block text-sm font-medium text-text mb-1.5">
            Save as a formula
          </label>
          <div className="flex flex-wrap items-start gap-3">
            <input
              id={nameId}
              type="text"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (saveError) setSaveError(null);
              }}
              placeholder="Formula name"
              className={`flex-1 min-w-[12rem] px-3 py-2 text-sm bg-bg border rounded-md text-text focus:outline-none focus:ring-2 focus:ring-accent/50 focus:border-accent transition-colors ${
                saveError ? "border-danger" : "border-border"
              }`}
              aria-invalid={saveError ? true : undefined}
              aria-describedby={saveError ? `${nameId}-error` : `${nameId}-hint`}
            />
            <button
              type="button"
              onClick={() => void handleSave()}
              disabled={createFormula.isPending}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-text bg-surface-2 hover:bg-surface border border-border rounded-md transition-colors disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-accent/50"
            >
              {createFormula.isPending ? (
                <>
                  <Loader2 size={16} className="animate-spin" aria-hidden="true" />
                  Saving…
                </>
              ) : (
                <>
                  <Save size={16} aria-hidden="true" />
                  Save formula
                </>
              )}
            </button>
          </div>
          {saveError ? (
            <p id={`${nameId}-error`} className="mt-1.5 text-xs text-danger flex items-center gap-1">
              <AlertCircle size={12} aria-hidden="true" />
              {saveError}
            </p>
          ) : (
            <p id={`${nameId}-hint`} className="mt-1.5 text-xs text-text-muted">
              Saving creates a versioned formula you can publish as an API endpoint (with variables)
              and embed on Pages/Wikis.
            </p>
          )}
        </div>
      )}

      <div>
        <h2 id={outputId} className="text-sm font-medium text-text mb-1.5">
          Output
        </h2>
        <div
          role="region"
          aria-labelledby={outputId}
          className="min-h-[6rem] px-3 py-2 text-sm bg-surface border border-border rounded-md"
        >
          {renderError ? (
            <div className="text-danger space-y-1" data-testid="formula-render-error">
              <p className="font-medium flex items-center gap-1.5">
                <AlertCircle size={14} aria-hidden="true" />
                {renderError.code}
              </p>
              <p>{renderError.message}</p>
              {renderError.line !== undefined && (
                <p className="text-text-muted">Line {renderError.line}</p>
              )}
            </div>
          ) : output !== null ? (
            <pre
              className="whitespace-pre-wrap break-words font-mono text-text"
              data-testid="formula-output"
              dir="auto"
            >
              {output}
            </pre>
          ) : (
            <p className="text-text-muted">Run the template to see rendered output here.</p>
          )}
        </div>
      </div>
    </div>
  );
}
