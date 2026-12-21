"use client";

import { useState, useCallback } from "react";
import { Loader2 } from "lucide-react";
import { ComponentConfigurator } from "./ComponentConfigurator";
import { InstantiationPreview } from "./InstantiationPreview";
import { useCompanySlug } from "../../hooks/useCompanySlug";
import { notifyPlanLimitFromApi } from "@edition/client-events";

type VariableDef = {
  key: string;
  label: string;
  type: string;
  required: boolean;
  defaultValue?: unknown;
};

type ComponentData = {
  id: string;
  key: string;
  label: string;
  inclusionMode: "ALWAYS" | "OPTIONAL" | "DYNAMIC";
  outputMode: "PROJECT" | "SECTION" | "TASK_GROUP";
  sortOrder: number;
  minSelections: number;
  maxSelections: number;
  dynamicOptions?: { value: string; label: string; icon?: string }[];
  child: { name: string; description?: string | null; structure: unknown };
};

type TemplatePreview = {
  rootProject: { name: string; sections: { name: string; taskCount: number; sampleTasks: string[] }[] };
  components: { key: string; label: string; outputMode: string; sections: { name: string; taskCount: number; sampleTasks: string[] }[]; taskCount: number }[];
  totals: { projects: number; sections: number; tasks: number };
};

type Props = {
  templateId: string;
  templateName: string;
  variables: VariableDef[];
  components: ComponentData[];
  workspaceId: string;
  workspaceSlug: string;
  apiUrl: string;
};

const PROGRESS_MESSAGES = [
  "Creating projects...",
  "Setting up tasks...",
  "Finalizing workflows...",
];

export function SetupWizard({ templateId, templateName, variables, components, workspaceId, workspaceSlug, apiUrl }: Props) {
  const companySlug = useCompanySlug();
  const [stage, setStage] = useState(1);
  const [variableValues, setVariableValues] = useState<Record<string, unknown>>(() => {
    const defaults: Record<string, unknown> = {};
    for (const v of variables) {
      if (v.defaultValue !== undefined) defaults[v.key] = v.defaultValue;
    }
    return defaults;
  });
  const [componentChoices, setComponentChoices] = useState<Record<string, boolean | string[]>>({});
  const [preview, setPreview] = useState<TemplatePreview | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const [progressMessage, setProgressMessage] = useState("");
  const [errorMessage, setErrorMessage] = useState("");

  const hasComponents = components.length > 0;
  const totalStages = hasComponents ? 3 : 2;

  const canProceedFromStage1 = useCallback(() => {
    for (const v of variables) {
      if (v.required && (variableValues[v.key] === undefined || variableValues[v.key] === "")) return false;
    }
    return true;
  }, [variables, variableValues]);

  const canProceedFromStage2 = useCallback(() => {
    for (const c of components) {
      if (c.inclusionMode === "DYNAMIC" && c.minSelections > 0) {
        const selected = (componentChoices[c.key] as string[] | undefined) ?? [];
        if (selected.length < c.minSelections) return false;
      }
    }
    return true;
  }, [components, componentChoices]);

  const loadPreview = async () => {
    setIsLoading(true);
    setErrorMessage("");
    try {
      const resp = await fetch(`${apiUrl}/templates/${templateId}/instantiate/preview`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ workspaceId, variables: variableValues, componentChoices }),
      });
      const json = (await resp.json()) as {
        success: boolean;
        data?: TemplatePreview;
        error?: { code?: string; message?: string; details?: unknown };
      };
      if (resp.ok && json.success && json.data) {
        setPreview(json.data);
      } else {
        const message = json.error?.message ?? "Failed to load preview";
        if (json.error?.code) {
          notifyPlanLimitFromApi(json.error.code, message, json.error.details);
        }
        setErrorMessage(message);
      }
    } catch {
      setErrorMessage("Network error loading preview");
    } finally {
      setIsLoading(false);
    }
  };

  const handleCreate = async () => {
    setIsCreating(true);
    setErrorMessage("");

    let msgIndex = 0;
    setProgressMessage(PROGRESS_MESSAGES[0] ?? "");
    const interval = setInterval(() => {
      msgIndex++;
      if (msgIndex < PROGRESS_MESSAGES.length) {
        setProgressMessage(PROGRESS_MESSAGES[msgIndex] ?? "");
      }
    }, 1500);

    try {
      const resp = await fetch(`${apiUrl}/templates/${templateId}/instantiate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ workspaceId, name: variableValues["project_name"] as string | undefined, variables: variableValues, componentChoices }),
      });
      const json = (await resp.json()) as {
        success: boolean;
        data?: { rootProject: { id: string } };
        error?: { code?: string; message?: string; details?: unknown };
      };
      if (resp.ok && json.success && json.data) {
        window.location.href = `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/projects/${json.data.rootProject.id}/board`;
      } else {
        const message = json.error?.message ?? "Failed to create project";
        if (json.error?.code) {
          notifyPlanLimitFromApi(json.error.code, message, json.error.details);
        }
        setErrorMessage(message);
        setIsCreating(false);
      }
    } catch {
      setErrorMessage("Network error creating project");
      setIsCreating(false);
    } finally {
      clearInterval(interval);
    }
  };

  const goNext = () => {
    if (stage === 1 && !hasComponents) {
      void loadPreview();
      setStage(totalStages);
    } else if (stage === 1) {
      setStage(2);
    } else if (stage === 2) {
      void loadPreview();
      setStage(3);
    }
  };

  const goBack = () => {
    if (stage === totalStages && !hasComponents) {
      setStage(1);
    } else {
      setStage(stage - 1);
    }
  };

  return (
    <div className="max-w-2xl mx-auto">
      {/* Header */}
      <div className="flex items-center justify-between mb-6">
        <h2 className="text-lg font-semibold text-text">{templateName}</h2>
        <span className="text-sm text-text-muted">Step {stage} of {totalStages}</span>
      </div>

      {/* Stage 1: Variables */}
      {stage === 1 && (
        <div className="space-y-4">
          {variables.map((v) => (
            <div key={v.key}>
              <label className="block text-sm font-medium text-text mb-1">
                {v.label} {v.required && <span className="text-danger">*</span>}
              </label>
              <input
                type={v.type === "date" ? "date" : v.type === "number" ? "number" : "text"}
                value={String(variableValues[v.key] ?? "")}
                onChange={(e) => setVariableValues({ ...variableValues, [v.key]: e.target.value })}
                className="w-full px-3 py-2 rounded-md border border-border bg-surface-2 text-text text-sm focus:outline-none focus:border-accent"
                placeholder={v.label}
              />
            </div>
          ))}
        </div>
      )}

      {/* Stage 2: Components */}
      {stage === 2 && hasComponents && (
        <ComponentConfigurator
          components={components}
          choices={componentChoices}
          onChoicesChange={setComponentChoices}
        />
      )}

      {/* Stage 3 (or 2 if no components): Review */}
      {stage === totalStages && (
        <div>
          {isLoading && (
            <div className="flex items-center justify-center py-12">
              <Loader2 size={24} className="animate-spin text-accent" />
              <span className="ml-2 text-sm text-text-muted">Loading preview...</span>
            </div>
          )}
          {!isLoading && preview && <InstantiationPreview preview={preview} />}
          {!isLoading && !preview && errorMessage && (
            <p className="text-sm text-danger text-center py-8">{errorMessage}</p>
          )}
        </div>
      )}

      {/* Error */}
      {errorMessage && stage !== totalStages && (
        <p className="mt-4 text-sm text-danger">{errorMessage}</p>
      )}

      {/* Creating overlay */}
      {isCreating && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-bg/80">
          <div className="text-center">
            <Loader2 size={32} className="animate-spin text-accent mx-auto" />
            <p className="mt-3 text-sm text-text">{progressMessage}</p>
          </div>
        </div>
      )}

      {/* Navigation */}
      <div className="mt-8 flex justify-between">
        <button
          type="button"
          onClick={goBack}
          disabled={stage === 1}
          className="px-4 py-2 text-sm text-text-muted hover:text-text disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
        >
          Back
        </button>

        {stage < totalStages ? (
          <button
            type="button"
            onClick={goNext}
            disabled={
              (stage === 1 && !canProceedFromStage1()) ||
              (stage === 2 && !canProceedFromStage2())
            }
            className="px-6 py-2 rounded-md bg-accent text-white text-sm font-medium hover:bg-accent-hover disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            Next
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void handleCreate()}
            disabled={isCreating || isLoading || !preview}
            className="px-6 py-2 rounded-md bg-accent text-white text-sm font-medium hover:bg-accent-hover disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
          >
            Create
          </button>
        )}
      </div>
    </div>
  );
}
