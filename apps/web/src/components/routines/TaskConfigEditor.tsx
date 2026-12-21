"use client";

import { useState, useRef, useEffect, useMemo } from "react";
import { Settings, ChevronDown } from "lucide-react";
import * as Popover from "@radix-ui/react-popover";

type FieldDef = {
  name: string;
  type: "text" | "number" | "date" | "datetime" | "select";
  options?: string[];
};

type TaskConfigEditorProps = {
  taskType: string;
  stepTitle: string;
  config: Record<string, unknown> | null;
  onConfigChange: (config: Record<string, unknown>) => void;
  siblingTasks?: Array<{ id: string; title: string; taskType: string }>;
};

const FIELD_TYPES = [
  { value: "text", label: "Text" },
  { value: "number", label: "Number" },
  { value: "date", label: "Date" },
  { value: "datetime", label: "Date & Time" },
  { value: "select", label: "Select" },
];

export function TaskConfigEditor({
  taskType,
  stepTitle,
  config,
  onConfigChange,
  siblingTasks = [],
}: TaskConfigEditorProps) {
  if (taskType === "DATA_COLLECTION") {
    return (
      <DataCollectionEditor
        stepTitle={stepTitle}
        config={config}
        onConfigChange={onConfigChange}
        siblingTasks={siblingTasks}
      />
    );
  }

  if (taskType === "CALCULATION") {
    return (
      <CalculationEditor
        config={config}
        onConfigChange={onConfigChange}
        siblingTasks={siblingTasks.filter((t) => t.taskType === "DATA_COLLECTION")}
      />
    );
  }

  return null;
}

/**
 * DATA_COLLECTION: auto-generates the field name from the step title.
 * Adds incremental suffix for duplicate step names across siblings.
 * User only picks the field type + options for select.
 */
function DataCollectionEditor({
  stepTitle,
  config,
  onConfigChange,
  siblingTasks,
}: {
  stepTitle: string;
  config: Record<string, unknown> | null;
  onConfigChange: (config: Record<string, unknown>) => void;
  siblingTasks: Array<{ id: string; title: string; taskType: string }>;
}) {
  const fields = Array.isArray(config?.fields) ? (config!.fields as FieldDef[]) : [];
  const currentType = fields[0]?.type ?? "number";
  const currentOptions = fields[0]?.options ?? [];
  const [selectOptions, setSelectOptions] = useState(currentOptions.join(", "));

  // Auto-generate field name from step title with incremental suffix for duplicates
  const autoFieldName = useMemo(() => {
    const dcSiblings = siblingTasks.filter((t) => t.taskType === "DATA_COLLECTION");
    const sameNameCount = dcSiblings.filter((t) => t.title === stepTitle).length;
    if (sameNameCount <= 1) return stepTitle;
    const myIndex = dcSiblings.filter((t) => t.title === stepTitle).indexOf(
      dcSiblings.find((t) => t.title === stepTitle)!,
    );
    return `${stepTitle} ${myIndex + 1}`;
  }, [stepTitle, siblingTasks]);

  // Sync field name with step title whenever it changes
  useEffect(() => {
    if (!autoFieldName) return;
    const existingType = fields[0]?.type ?? "number";
    const existingOpts = fields[0]?.options;
    onConfigChange({
      fields: [{ name: autoFieldName, type: existingType, ...(existingOpts ? { options: existingOpts } : {}) }],
    });
    // Only re-sync when autoFieldName changes, not on every render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoFieldName]);

  const setFieldType = (type: string) => {
    onConfigChange({
      fields: [{
        name: autoFieldName,
        type: type as FieldDef["type"],
        ...(type === "select" ? { options: currentOptions.length > 0 ? currentOptions : ["Option 1", "Option 2"] } : {}),
      }],
    });
  };

  const updateSelectOptions = (raw: string) => {
    setSelectOptions(raw);
    const opts = raw.split(",").map((o) => o.trim()).filter(Boolean);
    onConfigChange({
      fields: [{ name: autoFieldName, type: "select", options: opts }],
    });
  };

  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          className="flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded text-success bg-success/10 hover:bg-success/20 transition-colors"
          title={`Collects: ${autoFieldName} (${currentType})`}
        >
          <Settings size={10} />
          {currentType}
          <ChevronDown size={8} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          sideOffset={4}
          align="start"
          className="w-64 bg-surface border border-border rounded-lg shadow-2xl p-3 z-50"
        >
          <div className="text-xs font-medium text-text mb-1">Data Collection</div>
          <p className="text-[10px] text-text-muted mb-3">
            Field name: <span className="text-accent font-medium">{autoFieldName}</span>
            <br />
            Choose the data type this step collects.
          </p>

          <div className="space-y-1 mb-3">
            {FIELD_TYPES.map((ft) => (
              <button
                key={ft.value}
                onClick={() => setFieldType(ft.value)}
                className={`w-full text-left px-2 py-1.5 text-xs rounded transition-colors ${
                  currentType === ft.value
                    ? "bg-accent/10 text-accent border border-accent/40"
                    : "text-text hover:bg-surface-2 border border-transparent"
                }`}
              >
                {ft.label}
              </button>
            ))}
          </div>

          {currentType === "select" && (
            <div>
              <label className="block text-[10px] text-text-muted mb-1">Options (comma-separated)</label>
              <input
                value={selectOptions}
                onChange={(e) => updateSelectOptions(e.target.value)}
                placeholder="Active, Churned, Pending"
                className="w-full px-2 py-1 text-xs bg-bg border border-border rounded text-text placeholder:text-text-muted focus:outline-none focus:border-accent"
              />
            </div>
          )}
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

/**
 * CALCULATION: free-form formula input with autocomplete for sibling
 * DATA_COLLECTION step field names. User types expressions like:
 *   SUM({Revenue})
 *   {Revenue} / {NPS Score}
 *   AVG({Revenue}) * 1.1
 *
 * {FieldName} tokens reference sibling steps. Autocomplete suggests them.
 */
function CalculationEditor({
  config,
  onConfigChange,
  siblingTasks,
}: {
  config: Record<string, unknown> | null;
  onConfigChange: (config: Record<string, unknown>) => void;
  siblingTasks: Array<{ id: string; title: string }>;
}) {
  const formula = typeof config?.formula === "string" ? config.formula : "";
  const [showSuggestions, setShowSuggestions] = useState(false);
  const [cursorPos, setCursorPos] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  // Available field references from sibling DATA_COLLECTION steps
  const availableFields = siblingTasks.map((t) => t.title);

  // Check if we're inside a { } token to show autocomplete
  const partialToken = useMemo(() => {
    const beforeCursor = formula.slice(0, cursorPos);
    const lastOpen = beforeCursor.lastIndexOf("{");
    const lastClose = beforeCursor.lastIndexOf("}");
    if (lastOpen > lastClose) {
      return beforeCursor.slice(lastOpen + 1);
    }
    return null;
  }, [formula, cursorPos]);

  const suggestions = useMemo(() => {
    if (partialToken === null) return [];
    const lower = partialToken.toLowerCase();
    return availableFields.filter((f) => f.toLowerCase().includes(lower));
  }, [partialToken, availableFields]);

  const insertSuggestion = (field: string) => {
    const beforeCursor = formula.slice(0, cursorPos);
    const lastOpen = beforeCursor.lastIndexOf("{");
    const afterCursor = formula.slice(cursorPos);
    const newFormula = beforeCursor.slice(0, lastOpen) + `{${field}}` + afterCursor;
    onConfigChange({ ...((config ?? {}) as Record<string, unknown>), formula: newFormula });
    setShowSuggestions(false);
    inputRef.current?.focus();
  };

  const hasFormula = !!formula.trim();

  const QUICK_FUNCTIONS = ["SUM", "AVG", "MIN", "MAX", "COUNT"];

  const insertFunction = (fn: string) => {
    const newFormula = formula + `${fn}({})`;
    onConfigChange({ ...((config ?? {}) as Record<string, unknown>), formula: newFormula });
    // Position cursor inside the braces
    setTimeout(() => {
      if (inputRef.current) {
        const pos = newFormula.length - 2;
        inputRef.current.setSelectionRange(pos, pos);
        inputRef.current.focus();
      }
    }, 0);
  };

  return (
    <Popover.Root>
      <Popover.Trigger asChild>
        <button
          className={`flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded transition-colors ${
            hasFormula
              ? "text-success bg-success/10 hover:bg-success/20"
              : "text-warning bg-warning/10 hover:bg-warning/20"
          }`}
          title={hasFormula ? `Formula: ${formula}` : "No formula — click to configure"}
        >
          <Settings size={10} />
          {hasFormula ? "formula" : "Setup"}
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content
          sideOffset={4}
          align="start"
          className="w-80 bg-surface border border-border rounded-lg shadow-2xl p-3 z-50"
        >
          <div className="text-xs font-medium text-text mb-1">Calculation Formula</div>
          <p className="text-[10px] text-text-muted mb-3">
            Type a formula using <span className="text-accent">{"{"}Step Name{"}"}</span> to
            reference data from other steps. Use functions like SUM, AVG, MIN, MAX, COUNT.
          </p>

          {/* Quick function buttons */}
          <div className="flex flex-wrap gap-1 mb-2">
            {QUICK_FUNCTIONS.map((fn) => (
              <button
                key={fn}
                onClick={() => insertFunction(fn)}
                className="px-1.5 py-0.5 text-[10px] bg-surface-2 rounded text-text-muted hover:text-accent hover:bg-accent/10 transition-colors"
              >
                {fn}()
              </button>
            ))}
          </div>

          {/* Formula input with autocomplete */}
          <div className="relative">
            <input
              ref={inputRef}
              value={formula}
              onChange={(e) => {
                onConfigChange({ ...((config ?? {}) as Record<string, unknown>), formula: e.target.value });
                setCursorPos(e.target.selectionStart ?? 0);
                setShowSuggestions(true);
              }}
              onKeyUp={(e) => setCursorPos((e.target as HTMLInputElement).selectionStart ?? 0)}
              onClick={(e) => {
                setCursorPos((e.target as HTMLInputElement).selectionStart ?? 0);
                setShowSuggestions(true);
              }}
              onBlur={() => setTimeout(() => setShowSuggestions(false), 200)}
              placeholder='{Revenue} / {NPS Score}'
              className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text font-mono placeholder:text-text-muted focus:outline-none focus:border-accent"
            />

            {/* Autocomplete dropdown */}
            {showSuggestions && suggestions.length > 0 && (
              <div className="absolute left-0 right-0 top-full mt-1 bg-surface border border-border rounded-lg shadow-lg z-10 max-h-32 overflow-y-auto">
                {suggestions.map((field) => (
                  <button
                    key={field}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => insertSuggestion(field)}
                    className="w-full text-left px-2 py-1.5 text-xs text-text hover:bg-surface-2 flex items-center gap-2"
                  >
                    <span className="text-accent font-mono">{`{${field}}`}</span>
                    <span className="text-text-muted text-[10px]">data collection step</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          {/* Available fields reference */}
          {availableFields.length > 0 && (
            <div className="mt-3 pt-2 border-t border-border">
              <div className="text-[10px] text-text-muted mb-1">Available fields:</div>
              <div className="flex flex-wrap gap-1">
                {availableFields.map((f) => (
                  <button
                    key={f}
                    onClick={() => {
                      const newFormula = formula + `{${f}}`;
                      onConfigChange({ ...((config ?? {}) as Record<string, unknown>), formula: newFormula });
                    }}
                    className="px-1.5 py-0.5 text-[10px] font-mono text-accent bg-accent/10 rounded hover:bg-accent/20 transition-colors"
                  >
                    {`{${f}}`}
                  </button>
                ))}
              </div>
            </div>
          )}

          {availableFields.length === 0 && (
            <p className="text-[10px] text-text-muted italic mt-2">
              Add Data Collection steps to this routine first — formulas reference those steps by name.
            </p>
          )}

          {/* Examples */}
          <div className="mt-3 pt-2 border-t border-border">
            <div className="text-[10px] text-text-muted mb-1">Examples:</div>
            <div className="space-y-0.5 text-[10px] font-mono text-text-muted">
              <div>SUM({"{Revenue}"})</div>
              <div>{"{Revenue}"} / {"{NPS Score}"}</div>
              <div>AVG({"{Score}"}) * 100</div>
              <div>MAX({"{Revenue}"}) - MIN({"{Revenue}"})</div>
            </div>
          </div>
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
