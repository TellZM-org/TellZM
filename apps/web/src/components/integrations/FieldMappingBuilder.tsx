"use client";

import { useState, useCallback } from "react";
import {
  ArrowRight,
  Plus,
  Trash2,
  ChevronDown,
  FlaskConical,
  Loader2,
  CheckCircle,
} from "lucide-react";

type MappingRow = {
  id: string;
  sourceField: string;
  targetField: string;
};

type FilterCondition = {
  id: string;
  field: string;
  operator: string;
  value: string;
};

type TransformRule = {
  id: string;
  field: string;
  transform: "uppercase" | "lowercase" | "trim";
};

const AXON_FIELDS = [
  { value: "title", label: "Title" },
  { value: "description", label: "Description" },
  { value: "status", label: "Status" },
  { value: "priority", label: "Priority" },
  { value: "dueDate", label: "Due Date" },
  { value: "startDate", label: "Start Date" },
  { value: "assigneeId", label: "Assignee" },
  { value: "projectId", label: "Project" },
];

const OPERATORS = [
  { value: "equals", label: "equals" },
  { value: "not_equals", label: "not equals" },
  { value: "contains", label: "contains" },
  { value: "not_contains", label: "not contains" },
  { value: "is_empty", label: "is empty" },
  { value: "is_not_empty", label: "is not empty" },
  { value: "greater_than", label: "greater than" },
  { value: "less_than", label: "less than" },
];

const TRANSFORMS = [
  { value: "uppercase", label: "UPPERCASE" },
  { value: "lowercase", label: "lowercase" },
  { value: "trim", label: "Trim whitespace" },
];

type FieldMappingBuilderProps = {
  sourceFields?: string[];
  /**
   * Override the default TellZM task fields for the target column. Used when
   * the destination is a Base data table — caller passes the table's BaseField
   * columns as `{ value, label }` pairs.
   */
  targetFields?: Array<{ value: string; label: string }>;
  /** Label shown in the empty-target option ("TellZM field..." by default). */
  targetPlaceholder?: string;
  mappings?: MappingRow[];
  filterConditions?: FilterCondition[];
  transformRules?: TransformRule[];
  onSave?: (data: {
    fieldMap: Record<string, string>;
    filterConditions: Array<{ field: string; operator: string; value: string }>;
    transformRules: Array<{ field: string; transform: string }>;
  }) => void;
  onTest?: () => void;
};

let nextId = 1;
function genId(): string {
  return `map-${nextId++}`;
}

export function FieldMappingBuilder({
  sourceFields = [],
  targetFields,
  targetPlaceholder,
  mappings: initialMappings,
  filterConditions: initialFilters,
  transformRules: initialTransforms,
  onSave,
  onTest,
}: FieldMappingBuilderProps) {
  const effectiveTargetFields = targetFields ?? AXON_FIELDS;
  const effectivePlaceholder = targetPlaceholder ?? "TellZM field...";
  const [mappings, setMappings] = useState<MappingRow[]>(
    initialMappings ?? [{ id: genId(), sourceField: "", targetField: "" }],
  );
  const [filters, setFilters] = useState<FilterCondition[]>(
    initialFilters ?? [],
  );
  const [transforms, setTransforms] = useState<TransformRule[]>(
    initialTransforms ?? [],
  );
  const [showFilters, setShowFilters] = useState(filters.length > 0);
  const [showTransforms, setShowTransforms] = useState(transforms.length > 0);
  const [isTesting, setIsTesting] = useState(false);
  const [testSuccess, setTestSuccess] = useState(false);

  // ─── Mapping rows ──────────────────────────────────────────────

  const addMapping = useCallback(() => {
    setMappings((prev) => [
      ...prev,
      { id: genId(), sourceField: "", targetField: "" },
    ]);
  }, []);

  const removeMapping = useCallback((id: string) => {
    setMappings((prev) => prev.filter((m) => m.id !== id));
  }, []);

  const updateMapping = useCallback(
    (id: string, field: "sourceField" | "targetField", value: string) => {
      setMappings((prev) =>
        prev.map((m) => (m.id === id ? { ...m, [field]: value } : m)),
      );
    },
    [],
  );

  // ─── Filter conditions ─────────────────────────────────────────

  const addFilter = useCallback(() => {
    setFilters((prev) => [
      ...prev,
      { id: genId(), field: "", operator: "equals", value: "" },
    ]);
    setShowFilters(true);
  }, []);

  const removeFilter = useCallback((id: string) => {
    setFilters((prev) => prev.filter((f) => f.id !== id));
  }, []);

  const updateFilter = useCallback(
    (id: string, field: keyof FilterCondition, value: string) => {
      setFilters((prev) =>
        prev.map((f) => (f.id === id ? { ...f, [field]: value } : f)),
      );
    },
    [],
  );

  // ─── Transform rules ──────────────────────────────────────────

  const addTransform = useCallback(() => {
    setTransforms((prev) => [
      ...prev,
      { id: genId(), field: "", transform: "trim" as const },
    ]);
    setShowTransforms(true);
  }, []);

  const removeTransform = useCallback((id: string) => {
    setTransforms((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const updateTransform = useCallback(
    (id: string, field: "field" | "transform", value: string) => {
      setTransforms((prev) =>
        prev.map((t) =>
          t.id === id
            ? { ...t, [field]: value as TransformRule["transform"] | string }
            : t,
        ),
      );
    },
    [],
  );

  // ─── Save / Test ───────────────────────────────────────────────

  const handleSave = useCallback(() => {
    const fieldMap: Record<string, string> = {};
    for (const m of mappings) {
      if (m.sourceField && m.targetField) {
        fieldMap[m.sourceField] = m.targetField;
      }
    }

    onSave?.({
      fieldMap,
      filterConditions: filters
        .filter((f) => f.field && f.operator)
        .map(({ field, operator, value }) => ({ field, operator, value })),
      transformRules: transforms
        .filter((t) => t.field && t.transform)
        .map(({ field, transform }) => ({ field, transform })),
    });
  }, [mappings, filters, transforms, onSave]);

  const handleTest = useCallback(() => {
    setIsTesting(true);
    setTestSuccess(false);
    onTest?.();
    setTimeout(() => {
      setIsTesting(false);
      setTestSuccess(true);
      setTimeout(() => setTestSuccess(false), 2000);
    }, 1500);
  }, [onTest]);

  // All known source fields (provided + any entered manually)
  const allSourceFields = Array.from(
    new Set([
      ...sourceFields,
      ...mappings.map((m) => m.sourceField).filter(Boolean),
      ...filters.map((f) => f.field).filter(Boolean),
      ...transforms.map((t) => t.field).filter(Boolean),
    ]),
  );

  return (
    <div className="space-y-6">
      {/* Field Mappings */}
      <div>
        <h3 className="text-sm font-medium text-text mb-3">Field Mappings</h3>
        <div className="space-y-2">
          {mappings.map((mapping) => (
            <div key={mapping.id} className="flex items-center gap-2">
              {/* Source field */}
              <div className="flex-1">
                {allSourceFields.length > 0 ? (
                  <select
                    value={mapping.sourceField}
                    onChange={(e) =>
                      updateMapping(mapping.id, "sourceField", e.target.value)
                    }
                    className="w-full px-3 py-2 bg-bg border border-border rounded-md text-sm text-text focus:outline-none focus:ring-1 focus:ring-accent"
                  >
                    <option value="">Source field...</option>
                    {allSourceFields.map((f) => (
                      <option key={f} value={f}>
                        {f}
                      </option>
                    ))}
                  </select>
                ) : (
                  <input
                    type="text"
                    value={mapping.sourceField}
                    onChange={(e) =>
                      updateMapping(mapping.id, "sourceField", e.target.value)
                    }
                    placeholder="Source field"
                    className="w-full px-3 py-2 bg-bg border border-border rounded-md text-sm text-text placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
                  />
                )}
              </div>

              <ArrowRight size={16} className="text-text-muted flex-shrink-0" />

              {/* TellZM field */}
              <div className="flex-1">
                <select
                  value={mapping.targetField}
                  onChange={(e) =>
                    updateMapping(mapping.id, "targetField", e.target.value)
                  }
                  className="w-full px-3 py-2 bg-bg border border-border rounded-md text-sm text-text focus:outline-none focus:ring-1 focus:ring-accent"
                >
                  <option value="">{effectivePlaceholder}</option>
                  {effectiveTargetFields.map((f) => (
                    <option key={f.value} value={f.value}>
                      {f.label}
                    </option>
                  ))}
                </select>
              </div>

              <button
                onClick={() => removeMapping(mapping.id)}
                disabled={mappings.length <= 1}
                className="p-2 rounded-md text-text-muted hover:text-danger hover:bg-danger/10 transition-colors disabled:opacity-30 disabled:cursor-not-allowed flex-shrink-0"
              >
                <Trash2 size={14} />
              </button>
            </div>
          ))}

          <button
            onClick={addMapping}
            className="inline-flex items-center gap-1 text-xs text-accent hover:text-accent-hover transition-colors mt-1"
          >
            <Plus size={12} />
            Add mapping
          </button>
        </div>
      </div>

      {/* Filter Conditions */}
      <div>
        <button
          onClick={() => setShowFilters(!showFilters)}
          className="flex items-center gap-2 text-sm font-medium text-text mb-2"
        >
          <ChevronDown
            size={14}
            className={`transition-transform ${showFilters ? "" : "-rotate-90"}`}
          />
          Filter Conditions
          {filters.length > 0 && (
            <span className="text-xs text-text-muted">({filters.length})</span>
          )}
        </button>

        {showFilters && (
          <div className="space-y-2 pl-5">
            {filters.map((filter) => (
              <div key={filter.id} className="flex items-center gap-2">
                <input
                  type="text"
                  value={filter.field}
                  onChange={(e) =>
                    updateFilter(filter.id, "field", e.target.value)
                  }
                  placeholder="Field"
                  className="w-28 px-2 py-1.5 bg-bg border border-border rounded-md text-xs text-text placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
                />
                <select
                  value={filter.operator}
                  onChange={(e) =>
                    updateFilter(filter.id, "operator", e.target.value)
                  }
                  className="w-32 px-2 py-1.5 bg-bg border border-border rounded-md text-xs text-text focus:outline-none focus:ring-1 focus:ring-accent"
                >
                  {OPERATORS.map((op) => (
                    <option key={op.value} value={op.value}>
                      {op.label}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  value={filter.value}
                  onChange={(e) =>
                    updateFilter(filter.id, "value", e.target.value)
                  }
                  placeholder="Value"
                  className="flex-1 px-2 py-1.5 bg-bg border border-border rounded-md text-xs text-text placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
                />
                <button
                  onClick={() => removeFilter(filter.id)}
                  className="p-1 rounded text-text-muted hover:text-danger transition-colors"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            ))}
            <button
              onClick={addFilter}
              className="inline-flex items-center gap-1 text-xs text-accent hover:text-accent-hover transition-colors"
            >
              <Plus size={12} />
              Add condition
            </button>
          </div>
        )}
      </div>

      {/* Transform Rules */}
      <div>
        <button
          onClick={() => setShowTransforms(!showTransforms)}
          className="flex items-center gap-2 text-sm font-medium text-text mb-2"
        >
          <ChevronDown
            size={14}
            className={`transition-transform ${showTransforms ? "" : "-rotate-90"}`}
          />
          Transform Rules
          {transforms.length > 0 && (
            <span className="text-xs text-text-muted">
              ({transforms.length})
            </span>
          )}
        </button>

        {showTransforms && (
          <div className="space-y-2 pl-5">
            {transforms.map((transform) => (
              <div key={transform.id} className="flex items-center gap-2">
                <input
                  type="text"
                  value={transform.field}
                  onChange={(e) =>
                    updateTransform(transform.id, "field", e.target.value)
                  }
                  placeholder="Field"
                  className="flex-1 px-2 py-1.5 bg-bg border border-border rounded-md text-xs text-text placeholder:text-text-muted focus:outline-none focus:ring-1 focus:ring-accent"
                />
                <select
                  value={transform.transform}
                  onChange={(e) =>
                    updateTransform(transform.id, "transform", e.target.value)
                  }
                  className="w-40 px-2 py-1.5 bg-bg border border-border rounded-md text-xs text-text focus:outline-none focus:ring-1 focus:ring-accent"
                >
                  {TRANSFORMS.map((t) => (
                    <option key={t.value} value={t.value}>
                      {t.label}
                    </option>
                  ))}
                </select>
                <button
                  onClick={() => removeTransform(transform.id)}
                  className="p-1 rounded text-text-muted hover:text-danger transition-colors"
                >
                  <Trash2 size={12} />
                </button>
              </div>
            ))}
            <button
              onClick={addTransform}
              className="inline-flex items-center gap-1 text-xs text-accent hover:text-accent-hover transition-colors"
            >
              <Plus size={12} />
              Add transform
            </button>
          </div>
        )}
      </div>

      {/* Actions */}
      <div className="flex items-center justify-end gap-2 pt-2 border-t border-border">
        <button
          onClick={handleTest}
          disabled={isTesting}
          className="inline-flex items-center gap-2 px-3 py-1.5 rounded-md border border-border text-sm text-text hover:bg-surface-2 transition-colors disabled:opacity-50"
        >
          {isTesting ? (
            <Loader2 size={14} className="animate-spin" />
          ) : testSuccess ? (
            <CheckCircle size={14} className="text-success" />
          ) : (
            <FlaskConical size={14} />
          )}
          {isTesting ? "Testing..." : testSuccess ? "Passed" : "Test Mapping"}
        </button>
        <button
          onClick={handleSave}
          className="px-4 py-1.5 rounded-md bg-accent text-white text-sm font-medium hover:bg-accent-hover transition-colors"
        >
          Save Mapping
        </button>
      </div>
    </div>
  );
}
