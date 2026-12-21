"use client";

import { useMemo, useRef, useCallback } from "react";
import { X, Plus, Trash2 } from "lucide-react";
import { useParams } from "next/navigation";
import * as Dialog from "@radix-ui/react-dialog";
import type { WidgetConfig, WidgetType } from "@axon/shared-types";
import { PROJECT_METRICS_BY_WIDGET, projectMetricLabel } from "@axon/shared-types";
import { useRoutines, useRoutine } from "../../hooks/useRoutines";
import { useWorkspaceBySlug } from "../../hooks/useWorkspace";
import { useBaseTables, useBaseTable } from "../../hooks/useBaseTables";

const SOURCE_OPTIONS = [
  { value: "projects", label: "Projects" },
  { value: "routines", label: "Routines" },
  { value: "processes", label: "Processes" },
  { value: "data_tables", label: "Data tables" },
];

const DATA_TABLE_METRICS = [
  { value: "record_count", label: "Record count", group: "Counts" },
  { value: "value_aggregate", label: "Aggregate field value", group: "Counts" },
  { value: "records_by_field", label: "Records by field", group: "Breakdown" },
  { value: "records_over_time", label: "Records over time", group: "Trends" },
  { value: "records_table", label: "Records (table)", group: "Lists" },
];

const VALUE_AGGREGATIONS = [
  { value: "sum", label: "Sum" },
  { value: "avg", label: "Average" },
  { value: "min", label: "Min" },
  { value: "max", label: "Max" },
  { value: "count", label: "Count" },
];

const ROUTINE_SUMMARY_METRICS = [
  { value: "runs_completed", label: "Runs completed", group: "Counts" },
  { value: "runs_pending", label: "Runs pending", group: "Counts" },
  { value: "avg_cycle_time", label: "Avg cycle time", group: "Counts" },
  { value: "runs_by_routine", label: "Runs by routine", group: "Breakdown" },
  { value: "runs_by_assignee", label: "Runs by assignee", group: "Breakdown" },
  { value: "completion_rate_by_routine", label: "Completion rate by routine", group: "Compare" },
  { value: "avg_cycle_time_by_routine", label: "Cycle time by routine", group: "Compare" },
  { value: "runs_trend", label: "Runs over time", group: "Trends" },
  { value: "completion_rate_trend", label: "Completion rate trend", group: "Trends" },
  { value: "runs_completed_by_routine_trend", label: "Runs by routine over time", group: "Trends" },
];

const PROCESS_METRICS = [
  { value: "error_rate_trend", label: "Error rate trend", group: "Trends" },
  { value: "sla_compliance", label: "SLA compliance", group: "Counts" },
  { value: "top_failure_categories", label: "Top failure categories", group: "Breakdown" },
  { value: "queue_depth", label: "Queue depth", group: "Counts" },
  { value: "instances_completed", label: "Instances completed", group: "Counts" },
  { value: "rework_rate", label: "Rework rate", group: "Counts" },
];

const TIME_PRESETS = [
  { value: "7d", label: "Last 7 days" },
  { value: "30d", label: "Last 30 days" },
  { value: "90d", label: "Last 90 days" },
  { value: "365d", label: "Last year" },
  { value: "all", label: "All time" },
];

const AGGREGATIONS = [
  { value: "sum", label: "Sum" },
  { value: "avg", label: "Average" },
  { value: "min", label: "Min" },
  { value: "max", label: "Max" },
  { value: "count", label: "Count" },
  { value: "latest", label: "Latest" },
];

const GROUP_DIMENSIONS = [
  { value: "submission_date", label: "Submission date/time" },
  { value: "run_date", label: "Run start date" },
  { value: "assignee", label: "Assignee" },
  { value: "step", label: "Step name" },
];

const DATE_GRANULARITIES = [
  { value: "day", label: "Day" },
  { value: "week", label: "Week" },
  { value: "month", label: "Month" },
];

type Props = {
  open: boolean;
  widgetType: WidgetType;
  config: WidgetConfig;
  title: string;
  onClose: () => void;
  onSave: (config: WidgetConfig, title: string) => void;
};

export function WidgetConfigPanel({ open, widgetType, config, title, onClose, onSave }: Props) {
  const params = useParams<{ workspaceSlug: string }>();
  const { data: workspace } = useWorkspaceBySlug(params?.workspaceSlug);
  const workspaceId = workspace?.id;

  // Use a ref to always have the latest config, avoiding stale closure issues
  // when multiple updates happen in quick succession
  const configRef = useRef(config);
  configRef.current = config;

  const update = useCallback((patch: Partial<WidgetConfig>) => {
    onSave({ ...configRef.current, ...patch }, title);
  }, [onSave, title]);

  return (
    <Dialog.Root open={open} onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/60 z-50" />
        <Dialog.Content className="fixed right-0 top-0 h-full w-full sm:w-96 bg-surface border-l border-border shadow-2xl z-50 overflow-y-auto">
          <div className="sticky top-0 bg-surface border-b border-border px-4 py-3 flex items-center justify-between z-10">
            <Dialog.Title className="text-sm font-semibold text-text">
              Configure Widget
            </Dialog.Title>
            <button onClick={onClose} className="text-text-muted hover:text-text">
              <X size={16} />
            </button>
          </div>

          <div className="p-4 space-y-5">
            <Field label="Title">
              <input
                value={title}
                onChange={(e) => onSave(config, e.target.value)}
                className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text focus:outline-none focus:border-accent"
              />
            </Field>

            <Field label="Data source">
              <select
                value={config.sourceKind}
                onChange={(e) =>
                  onSave({
                    sourceKind: e.target.value as WidgetConfig["sourceKind"],
                    metric: e.target.value === "projects" ? PROJECT_METRICS_BY_WIDGET[widgetType][0]! : "",
                    timeRange: config.timeRange,
                  }, title)
                }
                className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text focus:outline-none focus:border-accent"
              >
                {SOURCE_OPTIONS.map((o) => (
                  <option key={o.value} value={o.value}>{o.label}</option>
                ))}
              </select>
            </Field>

            {config.sourceKind === "routines" && workspaceId ? (
              <RoutineQueryBuilder
                workspaceId={workspaceId}
                config={config}
                onUpdate={update}
              />
            ) : config.sourceKind === "data_tables" && workspaceId ? (
              <DataTableQueryBuilder
                workspaceId={workspaceId}
                config={config}
                onUpdate={update}
              />
            ) : (
              <Field label="Metric">
                <select
                  value={config.metric}
                  onChange={(e) => update({ metric: e.target.value })}
                  className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text focus:outline-none focus:border-accent"
                >
                  <option value="">Select metric…</option>
                  {config.sourceKind === "projects"
                    ? PROJECT_METRICS_BY_WIDGET[widgetType].map((metric) => (
                        <option key={metric} value={metric}>{projectMetricLabel(metric)}</option>
                      ))
                    : PROCESS_METRICS.map((m) => (
                        <option key={m.value} value={m.value}>{m.label}</option>
                      ))}
                </select>
              </Field>
            )}

            {widgetType === "GOAL_TRACKER" && (
              <Field label="Goal">
                <input
                  type="number"
                  aria-label="Goal"
                  value={config.targetValue ?? ""}
                  onChange={(e) => update({ targetValue: e.target.value ? Number(e.target.value) : undefined })}
                  className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text focus:outline-none focus:border-accent"
                />
              </Field>
            )}

            <Field label="Time range">
              <select
                value={config.timeRange.preset ?? "30d"}
                onChange={(e) =>
                  update({ timeRange: { preset: e.target.value as WidgetConfig["timeRange"]["preset"] } })
                }
                className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text focus:outline-none focus:border-accent"
              >
                {TIME_PRESETS.map((t) => (
                  <option key={t.value} value={t.value}>{t.label}</option>
                ))}
              </select>
            </Field>

            {config.targetLine !== undefined && (
              <Field label="Target line">
                <input
                  type="number"
                  value={config.targetLine ?? ""}
                  onChange={(e) => update({ targetLine: e.target.value ? Number(e.target.value) : undefined })}
                  placeholder="e.g. 8.0"
                  className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text placeholder:text-text-muted focus:outline-none focus:border-accent"
                />
              </Field>
            )}

            <button
              onClick={onClose}
              className="w-full px-3 py-2 text-sm bg-accent text-white rounded hover:bg-accent-hover"
            >
              Done
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

// ─── Routine Query Builder ──────────────────────────────────
// Full BI-style query builder: routine → steps → measures → dimensions → filters

type StepInfo = {
  id: string;
  title: string;
  taskType: string;
  fields: Array<{ name: string; type: string }>;
  formula?: string;
};

function RoutineQueryBuilder({
  workspaceId,
  config,
  onUpdate,
}: {
  workspaceId: string;
  config: WidgetConfig;
  onUpdate: (patch: Partial<WidgetConfig>) => void;
}) {
  const { data: routines } = useRoutines(workspaceId);
  const selectedRoutineId = config.sourceIds?.[0];
  const { data: routine } = useRoutine(selectedRoutineId);

  const steps = useMemo<StepInfo[]>(() => {
    if (!routine?.tasks) return [];
    return routine.tasks
      .filter((t) => t.taskType === "DATA_COLLECTION" || t.taskType === "CALCULATION")
      .map((t) => {
        const cfg = t.config as Record<string, unknown> | null;
        const fields = Array.isArray(cfg?.fields)
          ? (cfg!.fields as Array<{ name: string; type: string }>)
          : [];
        return {
          id: t.id,
          title: t.title,
          taskType: t.taskType,
          fields,
          formula: typeof cfg?.formula === "string" ? cfg.formula : undefined,
        };
      });
  }, [routine]);

  // All available field names across all selected steps (for grouping by field values)
  const allFields = useMemo(() => {
    const fields: Array<{ stepId: string; stepTitle: string; name: string; type: string }> = [];
    for (const step of steps) {
      for (const f of step.fields) {
        fields.push({ stepId: step.id, stepTitle: step.title, name: f.name, type: f.type });
      }
      if (step.taskType === "CALCULATION") {
        fields.push({ stepId: step.id, stepTitle: step.title, name: `${step.title} (result)`, type: "number" });
      }
    }
    return fields;
  }, [steps]);

  // Select-type fields available for grouping by field value
  const selectFields = allFields.filter((f) => f.type === "select");

  // Date/datetime fields available as date dimensions for grouping
  const dateFields = allFields.filter((f) => f.type === "date" || f.type === "datetime");

  // Current pivot columns
  const pivotColumns = config.pivotColumns ?? [];
  const pivotGroupBy = config.pivotGroupBy ?? [];

  const addMeasure = (field: string, aggregation: string) => {
    const existing = pivotColumns.filter((c) => c.field !== field || c.aggregation !== aggregation);
    onUpdate({
      metric: "pivot",
      pivotColumns: [...existing, { field, aggregation: aggregation as "sum" | "avg" | "min" | "max" | "count" }],
    });
  };

  const removeMeasure = (idx: number) => {
    onUpdate({ pivotColumns: pivotColumns.filter((_, i) => i !== idx) });
  };

  const addDimension = (dimension: string, granularity?: string) => {
    const existing = pivotGroupBy.filter((d) => d.dimension !== dimension);
    onUpdate({
      pivotGroupBy: [...existing, { dimension, granularity: granularity as "day" | "week" | "month" | undefined }],
    });
  };

  const removeDimension = (idx: number) => {
    onUpdate({ pivotGroupBy: pivotGroupBy.filter((_, i) => i !== idx) });
  };

  return (
    <div className="space-y-4">
      {/* 1. Pick routine */}
      <Field label="Routine">
        <select
          value={selectedRoutineId ?? ""}
          onChange={(e) => {
            onUpdate({
              sourceIds: e.target.value ? [e.target.value] : undefined,
              metric: "",
              routineStepId: undefined,
              pivotColumns: undefined,
              pivotGroupBy: undefined,
            });
          }}
          className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text focus:outline-none focus:border-accent"
        >
          <option value="">All routines (summary)</option>
          {routines?.map((r) => (
            <option key={r.id} value={r.id}>{r.name}</option>
          ))}
        </select>
      </Field>

      {/* Summary metrics — available without selecting a specific routine */}
      {!selectedRoutineId && (
        <Field label="Metric">
          <select
            value={config.metric}
            onChange={(e) => onUpdate({ metric: e.target.value })}
            className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text focus:outline-none focus:border-accent"
          >
            <option value="">Select metric…</option>
            {Object.entries(
              ROUTINE_SUMMARY_METRICS.reduce((acc, m) => {
                (acc[m.group] ??= []).push(m);
                return acc;
              }, {} as Record<string, typeof ROUTINE_SUMMARY_METRICS>)
            ).map(([group, metrics]) => (
              <optgroup key={group} label={group}>
                {metrics.map((m) => (
                  <option key={m.value} value={m.value}>{m.label}</option>
                ))}
              </optgroup>
            ))}
          </select>
        </Field>
      )}

      {selectedRoutineId && steps.length === 0 && routine && (
        <p className="text-[10px] text-text-muted italic px-1">
          No Data Collection or Calculation steps found. Add some in the routine editor.
        </p>
      )}

      {selectedRoutineId && steps.length > 0 && (
        <>
          {/* 2. Pick step to focus on */}
          <Field label="Step">
            <select
              value={config.routineStepId ?? ""}
              onChange={(e) => {
                const stepId = e.target.value || undefined;
                onUpdate({ routineStepId: stepId, pivotColumns: [], pivotGroupBy: [] });
              }}
              className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text focus:outline-none focus:border-accent"
            >
              <option value="">All steps</option>
              {steps.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.taskType === "DATA_COLLECTION" ? "📊" : "🔢"} {s.title}
                </option>
              ))}
            </select>
          </Field>

          {/* 3. Quick metric presets */}
          <Field label="Quick preset">
            <div className="flex flex-wrap gap-1">
              {[
                { label: "Trend", metric: "field:" + (allFields[0]?.name ?? ""), desc: "Line chart of values over time" },
                { label: "Pivot", metric: "pivot", desc: "Table with custom grouping" },
                { label: "Runs", metric: "runs_completed", desc: "Count of completed runs" },
                { label: "Cycle time", metric: "avg_cycle_time", desc: "Average run duration" },
              ].map((preset) => (
                <button
                  key={preset.metric}
                  onClick={() => onUpdate({ metric: preset.metric })}
                  className={`px-2 py-1 text-[10px] rounded border transition-colors ${
                    config.metric === preset.metric
                      ? "border-accent bg-accent/10 text-accent"
                      : "border-border text-text-muted hover:text-text hover:border-accent/50"
                  }`}
                  title={preset.desc}
                >
                  {preset.label}
                </button>
              ))}
            </div>
          </Field>

          {/* 4. Measures — what to calculate */}
          <div className="border border-border rounded-lg p-3 bg-bg/50">
            <div className="flex items-center justify-between mb-2">
              <span className="text-[10px] uppercase tracking-wide text-text-muted font-medium">
                Measures — what to calculate
              </span>
              <span className="text-[9px] text-text-muted/50">
                {pivotColumns.length === 0 ? "Add at least one" : pivotColumns.length === 1 ? "Add 2nd for right Y-axis" : `${pivotColumns.length} measures`}
              </span>
            </div>

            {pivotColumns.length > 0 && (
              <div className="space-y-1 mb-2">
                {pivotColumns.map((col, i) => (
                  <div key={i} className="flex items-center gap-2 text-xs bg-surface rounded px-2 py-1">
                    <span className="text-accent font-mono flex-1">{col.aggregation.toUpperCase()}({col.field})</span>
                    <button onClick={() => removeMeasure(i)} className="text-text-muted hover:text-danger">
                      <Trash2 size={10} />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="flex gap-1">
              <select
                id="measure-field"
                defaultValue=""
                className="flex-1 px-2 py-1 text-[11px] bg-bg border border-border rounded text-text focus:outline-none focus:border-accent"
              >
                <option value="">Field…</option>
                {allFields.map((f, i) => (
                  <option key={`${f.stepId}-${f.name}-${i}`} value={f.name}>{f.stepTitle}: {f.name}</option>
                ))}
              </select>
              <select
                id="measure-agg"
                defaultValue="sum"
                className="w-20 px-2 py-1 text-[11px] bg-bg border border-border rounded text-text focus:outline-none focus:border-accent"
              >
                {AGGREGATIONS.map((a) => (
                  <option key={a.value} value={a.value}>{a.label}</option>
                ))}
              </select>
              <button
                onClick={() => {
                  const fieldEl = document.getElementById("measure-field") as HTMLSelectElement;
                  const aggEl = document.getElementById("measure-agg") as HTMLSelectElement;
                  if (fieldEl?.value) {
                    addMeasure(fieldEl.value, aggEl?.value ?? "sum");
                    fieldEl.value = "";
                  }
                }}
                className="px-2 py-1 text-[11px] bg-accent text-white rounded hover:bg-accent-hover"
              >
                <Plus size={10} />
              </button>
            </div>
          </div>

          {/* 5. Dimensions — how to group */}
          <div className="border border-border rounded-lg p-3 bg-bg/50">
            <div className="text-[10px] uppercase tracking-wide text-text-muted font-medium mb-2">
              Dimensions — how to group rows
            </div>

            {pivotGroupBy.length > 0 && (
              <div className="space-y-1 mb-2">
                {pivotGroupBy.map((dim, i) => (
                  <div key={i} className="flex items-center gap-2 text-xs bg-surface rounded px-2 py-1">
                    <span className="text-text flex-1">
                      {dim.dimension}
                      {dim.granularity && <span className="text-text-muted ml-1">({dim.granularity})</span>}
                    </span>
                    <button onClick={() => removeDimension(i)} className="text-text-muted hover:text-danger">
                      <Trash2 size={10} />
                    </button>
                  </div>
                ))}
              </div>
            )}

            <div className="flex gap-1">
              <select
                id="dim-field"
                defaultValue=""
                className="flex-1 px-2 py-1 text-[11px] bg-bg border border-border rounded text-text focus:outline-none focus:border-accent"
              >
                <option value="">Dimension…</option>
                <optgroup label="Time dimensions">
                  {GROUP_DIMENSIONS.filter((d) => d.value === "submission_date" || d.value === "run_date").map((d) => (
                    <option key={d.value} value={d.value}>{d.label}</option>
                  ))}
                  {dateFields.map((f, i) => (
                    <option key={`df-${i}`} value={`field_date:${f.name}`}>
                      📅 {f.stepTitle}: {f.name}
                    </option>
                  ))}
                </optgroup>
                <optgroup label="Category dimensions">
                  {GROUP_DIMENSIONS.filter((d) => d.value === "assignee" || d.value === "step").map((d) => (
                    <option key={d.value} value={d.value}>{d.label}</option>
                  ))}
                  {selectFields.map((f, i) => (
                    <option key={`sf-${i}`} value={f.name}>{f.stepTitle}: {f.name}</option>
                  ))}
                </optgroup>
              </select>
              <select
                id="dim-gran"
                defaultValue=""
                className="w-20 px-2 py-1 text-[11px] bg-bg border border-border rounded text-text focus:outline-none focus:border-accent"
              >
                <option value="">—</option>
                {DATE_GRANULARITIES.map((g) => (
                  <option key={g.value} value={g.value}>{g.label}</option>
                ))}
              </select>
              <button
                onClick={() => {
                  const dimEl = document.getElementById("dim-field") as HTMLSelectElement;
                  const granEl = document.getElementById("dim-gran") as HTMLSelectElement;
                  if (dimEl?.value) {
                    addDimension(dimEl.value, granEl?.value || undefined);
                    dimEl.value = "";
                  }
                }}
                className="px-2 py-1 text-[11px] bg-accent text-white rounded hover:bg-accent-hover"
              >
                <Plus size={10} />
              </button>
            </div>
          </div>

          {/* 6. Target line (for trend charts) */}
          <Field label="Target line (optional)">
            <input
              type="number"
              value={config.targetLine ?? ""}
              onChange={(e) => onUpdate({ targetLine: e.target.value ? Number(e.target.value) : undefined })}
              placeholder="Reference value (e.g. 8.0)"
              className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text placeholder:text-text-muted focus:outline-none focus:border-accent"
            />
          </Field>

          {/* Summary */}
          <div className="border-t border-border pt-3">
            <div className="text-[10px] text-text-muted">
              {pivotColumns.length > 0 && (
                <div>
                  <span className="text-text font-medium">{pivotColumns.length}</span> measure{pivotColumns.length === 1 ? "" : "s"}
                  {pivotGroupBy.length > 0 && (
                    <> grouped by <span className="text-text font-medium">{pivotGroupBy.length}</span> dimension{pivotGroupBy.length === 1 ? "" : "s"}</>
                  )}
                </div>
              )}
              {config.metric?.startsWith("field:") && (
                <div>Tracking: <span className="text-accent">{config.metric.replace("field:", "")}</span> over time</div>
              )}
              {config.routineStepId && (
                <div>Step: <span className="text-accent">{steps.find((s) => s.id === config.routineStepId)?.title ?? "—"}</span></div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <label className="block text-[10px] uppercase tracking-wide text-text-muted mb-1 font-medium">
        {label}
      </label>
      {children}
    </div>
  );
}

// ─── Data Table Query Builder ───────────────────────────────

function DataTableQueryBuilder({
  workspaceId,
  config,
  onUpdate,
}: {
  workspaceId: string;
  config: WidgetConfig;
  onUpdate: (patch: Partial<WidgetConfig>) => void;
}) {
  const { data: tables } = useBaseTables(workspaceId);
  const { data: table } = useBaseTable(config.dataTableId);
  const fields = table?.fields ?? [];
  const numericFields = fields.filter((f) => f.type === "number");
  const dateFields = fields.filter((f) => f.type === "date" || f.type === "datetime");

  const metric = config.metric;
  const needsGroupField = metric === "records_by_field";
  const needsValueField = metric === "value_aggregate";
  const isOverTime = metric === "records_over_time";

  return (
    <div className="space-y-4">
      <Field label="Data table">
        <select
          value={config.dataTableId ?? ""}
          onChange={(e) =>
            onUpdate({
              dataTableId: e.target.value || undefined,
              metric: "",
              dataTableGroupFieldId: undefined,
              dataTableValueFieldId: undefined,
            })
          }
          className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text focus:outline-none focus:border-accent"
        >
          <option value="">Select table…</option>
          {tables?.map((t) => (
            <option key={t.id} value={t.id}>
              {t.icon ? `${t.icon} ` : ""}
              {t.name}
            </option>
          ))}
        </select>
      </Field>

      <Field label="Metric">
        <select
          value={metric}
          onChange={(e) => onUpdate({ metric: e.target.value })}
          disabled={!config.dataTableId}
          className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text focus:outline-none focus:border-accent disabled:opacity-50"
        >
          <option value="">Select metric…</option>
          {Object.entries(
            DATA_TABLE_METRICS.reduce((acc, m) => {
              (acc[m.group] ??= []).push(m);
              return acc;
            }, {} as Record<string, typeof DATA_TABLE_METRICS>)
          ).map(([group, metrics]) => (
            <optgroup key={group} label={group}>
              {metrics.map((m) => (
                <option key={m.value} value={m.value}>{m.label}</option>
              ))}
            </optgroup>
          ))}
        </select>
      </Field>

      {needsGroupField && (
        <>
          <Field label="Group by field">
            <select
              value={config.dataTableGroupFieldId ?? ""}
              onChange={(e) => onUpdate({ dataTableGroupFieldId: e.target.value || undefined })}
              className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text focus:outline-none focus:border-accent"
            >
              <option value="">Select field…</option>
              <optgroup label="System">
                <option value="__createdAt">Created at (date)</option>
                <option value="__updatedAt">Updated at (date)</option>
              </optgroup>
              <optgroup label="Fields">
                {fields.map((f) => (
                  <option key={f.id} value={f.id}>{f.name}</option>
                ))}
              </optgroup>
            </select>
          </Field>
          {(config.dataTableGroupFieldId === "__createdAt" ||
            config.dataTableGroupFieldId === "__updatedAt") && (
            <Field label="Granularity">
              <select
                value={config.groupGranularity ?? "day"}
                onChange={(e) =>
                  onUpdate({ groupGranularity: e.target.value as WidgetConfig["groupGranularity"] })
                }
                className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text focus:outline-none focus:border-accent"
              >
                <option value="day">Day</option>
                <option value="week">Week</option>
                <option value="month">Month</option>
              </select>
            </Field>
          )}
        </>
      )}

      {needsValueField && (
        <>
          <Field label="Numeric field">
            <select
              value={config.dataTableValueFieldId ?? ""}
              onChange={(e) => onUpdate({ dataTableValueFieldId: e.target.value || undefined })}
              className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text focus:outline-none focus:border-accent"
            >
              <option value="">Select field…</option>
              {numericFields.map((f) => (
                <option key={f.id} value={f.id}>{f.name}</option>
              ))}
            </select>
          </Field>
          <Field label="Aggregation">
            <select
              value={config.dataTableValueAggregation ?? "sum"}
              onChange={(e) =>
                onUpdate({ dataTableValueAggregation: e.target.value as WidgetConfig["dataTableValueAggregation"] })
              }
              className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text focus:outline-none focus:border-accent"
            >
              {VALUE_AGGREGATIONS.map((a) => (
                <option key={a.value} value={a.value}>{a.label}</option>
              ))}
            </select>
          </Field>
        </>
      )}

      {config.dataTableId && (
        <Field label="Date dimension (time range applies to)">
          <select
            value={config.dataTableDateFieldId ?? "__createdAt"}
            onChange={(e) => onUpdate({ dataTableDateFieldId: e.target.value })}
            className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text focus:outline-none focus:border-accent"
          >
            <optgroup label="System">
              <option value="__createdAt">Created at</option>
              <option value="__updatedAt">Updated at</option>
            </optgroup>
            {dateFields.length > 0 && (
              <optgroup label="Date fields">
                {dateFields.map((f) => (
                  <option key={f.id} value={f.id}>{f.name}</option>
                ))}
              </optgroup>
            )}
          </select>
        </Field>
      )}

      {isOverTime && (
        <Field label="Granularity">
          <select
            value={config.groupGranularity ?? "day"}
            onChange={(e) =>
              onUpdate({ groupGranularity: e.target.value as WidgetConfig["groupGranularity"] })
            }
            className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text focus:outline-none focus:border-accent"
          >
            <option value="day">Day</option>
            <option value="week">Week</option>
            <option value="month">Month</option>
          </select>
        </Field>
      )}
    </div>
  );
}
