"use client";

import { useState } from "react";
import { Check, Lock, Eye } from "lucide-react";
import { ComponentPreviewPanel } from "./ComponentPreviewPanel";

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

type ComponentChoices = Record<string, boolean | string[]>;

type Props = {
  components: ComponentData[];
  choices: ComponentChoices;
  onChoicesChange: (choices: ComponentChoices) => void;
};

export function ComponentConfigurator({ components, choices, onChoicesChange }: Props) {
  const [previewComponent, setPreviewComponent] = useState<ComponentData | null>(null);

  const toggleOptional = (key: string) => {
    onChoicesChange({ ...choices, [key]: !choices[key] });
  };

  const toggleDynamicOption = (componentKey: string, optionValue: string, component: ComponentData) => {
    const current = (choices[componentKey] as string[] | undefined) ?? [];
    const isSelected = current.includes(optionValue);

    if (isSelected) {
      onChoicesChange({ ...choices, [componentKey]: current.filter(v => v !== optionValue) });
    } else {
      if (current.length >= component.maxSelections) return;
      onChoicesChange({ ...choices, [componentKey]: [...current, optionValue] });
    }
  };

  const getValidationError = (component: ComponentData): string | null => {
    if (component.inclusionMode !== "DYNAMIC") return null;
    const selected = (choices[component.key] as string[] | undefined) ?? [];
    if (component.minSelections > 0 && selected.length < component.minSelections) {
      return `Select at least ${component.minSelections} option${component.minSelections > 1 ? "s" : ""}`;
    }
    return null;
  };

  return (
    <div className="space-y-4">
      <h3 className="text-sm font-medium text-text-muted uppercase tracking-wider">
        Customize your project structure
      </h3>

      <div className="space-y-3">
        {components.map((component) => {
          const validationError = getValidationError(component);

          return (
            <div key={component.id} className="rounded-lg border border-border bg-surface p-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-3">
                  {component.inclusionMode === "ALWAYS" && (
                    <div className="flex h-5 w-5 items-center justify-center rounded bg-success/20 text-success">
                      <Lock size={12} />
                    </div>
                  )}
                  {component.inclusionMode === "OPTIONAL" && (
                    <button
                      type="button"
                      onClick={() => toggleOptional(component.key)}
                      className={`flex h-5 w-5 items-center justify-center rounded border transition-colors ${
                        choices[component.key]
                          ? "border-accent bg-accent text-white"
                          : "border-border bg-surface-2"
                      }`}
                    >
                      {choices[component.key] && <Check size={12} />}
                    </button>
                  )}
                  {component.inclusionMode === "DYNAMIC" && (
                    <div className="h-5 w-5 rounded bg-accent/20 flex items-center justify-center">
                      <span className="text-[10px] font-bold text-accent">D</span>
                    </div>
                  )}
                  <div>
                    <span className="text-sm font-medium text-text">{component.label}</span>
                    <span className="ml-2 text-xs text-text-muted uppercase">{component.inclusionMode}</span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setPreviewComponent(component)}
                  className="flex items-center gap-1 text-xs text-text-muted hover:text-text transition-colors"
                >
                  <Eye size={14} />
                  Preview
                </button>
              </div>

              {component.child.description && (
                <p className="mt-1 ml-8 text-xs text-text-muted">{component.child.description}</p>
              )}

              {component.inclusionMode === "DYNAMIC" && component.dynamicOptions && (
                <div className="mt-3 ml-8">
                  <div className="flex flex-wrap gap-2">
                    {component.dynamicOptions.map((option) => {
                      const selected = ((choices[component.key] as string[] | undefined) ?? []).includes(option.value);
                      return (
                        <button
                          key={option.value}
                          type="button"
                          onClick={() => toggleDynamicOption(component.key, option.value, component)}
                          className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-colors ${
                            selected
                              ? "border-accent bg-accent/10 text-accent"
                              : "border-border bg-surface-2 text-text-muted hover:text-text"
                          }`}
                        >
                          {option.label}
                        </button>
                      );
                    })}
                  </div>
                  {validationError && (
                    <p className="mt-2 text-xs text-danger">{validationError}</p>
                  )}
                  <p className="mt-1 text-xs text-text-muted">
                    Each selected option creates its own {component.outputMode === "PROJECT" ? "project" : "section"}
                  </p>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {previewComponent && (
        <ComponentPreviewPanel
          component={previewComponent}
          onClose={() => setPreviewComponent(null)}
        />
      )}
    </div>
  );
}
