"use client";

import { useState } from "react";
import { AlertCircle, Check, Loader2, X } from "lucide-react";
import { workflowV2 } from "@axon/shared-types";
import { Combobox, type ComboboxOption } from "../../ui/Combobox";
import { useProjectTasks } from "../../../hooks/useTasks";
import { errorMessage, useTestRule } from "../../../hooks/useWorkflowMutation";
import { ConditionResultList } from "../runs/ConditionResultList";
import { TEST_STEP_LABEL } from "../runs/labels";
import { ruleKeyOf, type RuleInput } from "./model";
import { api } from "../../../lib/api-client";

// The canvas test panel (spec 080, T069, FR-017, R16). It runs the rule as it is on the canvas now,
// saved or not, against one item the person picks, or against a sample event for a trigger that has
// no item (a schedule or a webhook). It changes nothing: the server answers and writes nothing.

type TaskRow = { id: string; title: string; status?: string };

export type TestPanelProps = {
  workflowId: string;
  workspaceId: string | null;
  projectId: string | null;
  /** The rules as the canvas shows them: the unsaved draft, not the saved workflow. */
  rules: RuleInput[];
  /** The rule the canvas has selected, so the panel opens on it. */
  initialRuleKey: string | null;
  onClose: () => void;
};

/** A trigger whose events carry no item of their own: the test is run against a JSON sample. */
function takesSample(itemKind: workflowV2.WorkflowItemKind): boolean {
  return itemKind === "none" || itemKind === "webhook";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The sample the API reads (`TestSampleSchema` in the workflow routes): `before`, `after`, `changed`
 * and `data`. The server drops every other key, so the panel sends only these.
 */
type SampleBody = {
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  changed?: string[];
  data?: Record<string, unknown>;
};

function isStringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

/** The sample as the API reads it, or the reason it cannot be read. Keys other than the four are left out. */
function parseSample(text: string): { ok: true; value: SampleBody } | { ok: false; message: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, message: "The sample is not valid JSON." };
  }
  if (!isRecord(parsed)) return { ok: false, message: "The sample must be a JSON object, such as {}." };

  const value: SampleBody = {};
  for (const key of ["before", "after", "data"] as const) {
    const part = parsed[key];
    if (part === undefined) continue;
    if (!isRecord(part)) return { ok: false, message: `"${key}" must be a JSON object.` };
    value[key] = part;
  }
  const changed = parsed["changed"];
  if (changed !== undefined) {
    if (!isStringList(changed)) return { ok: false, message: '"changed" must be a list of field names.' };
    value.changed = changed;
  }
  return { ok: true, value };
}

const FIELD_CLASS =
  "w-full rounded-md border border-border bg-bg px-2 py-1 text-sm text-text outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50";

async function searchWorkspaceTasks(workspaceId: string, query: string): Promise<ComboboxOption[]> {
  const q = query.trim();
  if (!q) return [];
  const rows = await api.get<TaskRow[]>(
    `/workspaces/${workspaceId}/tasks?search=${encodeURIComponent(q)}&limit=15`,
  );
  // A pasted id matches no title; the server says so if there is no such task.
  if (rows.length === 0 && /^c[a-z0-9]{20,}$/.test(q)) return [{ value: q, label: q, sub: "Task ID" }];
  return rows.map((task) => ({ value: task.id, label: task.title, sub: task.status }));
}

export function TestPanel({ workflowId, workspaceId, projectId, rules, initialRuleKey, onClose }: TestPanelProps) {
  const firstKey = rules[0] !== undefined ? ruleKeyOf(rules[0], 0) : null;
  const [ruleKey, setRuleKey] = useState<string | null>(initialRuleKey ?? firstKey);
  const [itemId, setItemId] = useState<string | null>(null);
  const [sampleText, setSampleText] = useState("{}");
  const [formError, setFormError] = useState<string | null>(null);
  const test = useTestRule(workflowId);
  const tasks = useProjectTasks(projectId ?? undefined);

  // The rule tested is the one the picker shows; a key the draft no longer has falls back to the first rule.
  const ruleIndex = rules.findIndex((candidate, index) => ruleKeyOf(candidate, index) === ruleKey);
  const activeIndex = ruleIndex >= 0 ? ruleIndex : 0;
  const rule = rules[activeIndex];

  const ruleOptions: ComboboxOption[] = rules.map((candidate, index) => ({
    value: ruleKeyOf(candidate, index),
    label: `Rule ${index + 1}: ${workflowV2.TRIGGERS[candidate.trigger.type].label}`,
  }));

  if (rule === undefined) {
    return (
      <aside aria-label="Test this rule" className="flex w-96 min-w-[24rem] shrink-0 flex-col gap-3 border-l border-border bg-surface p-4">
        <h2 className="text-sm font-semibold text-text">Test this rule</h2>
        <p className="text-sm text-text-muted">Add a rule first. Then the test can run it.</p>
      </aside>
    );
  }

  const definition = workflowV2.TRIGGERS[rule.trigger.type];
  const kind = definition.itemKind;
  const sampleMode = takesSample(kind);
  const taskPicker = kind === "task" && (projectId !== null || workspaceId !== null);

  const chooseRule = (key: string | null) => {
    if (key === null || key === ruleKey) return;
    setRuleKey(key);
    // An item picked for the last rule may be of another kind; the person picks again.
    setItemId(null);
    setFormError(null);
    test.reset();
  };

  const run = () => {
    setFormError(null);
    if (sampleMode) {
      const sample = parseSample(sampleText);
      if (!sample.ok) {
        setFormError(sample.message);
        return;
      }
      test.mutate({ rule, sample: sample.value });
      return;
    }
    const id = (itemId ?? "").trim();
    if (id === "") {
      setFormError("Choose an item to test against.");
      return;
    }
    test.mutate({ rule, item: { kind, id } });
  };

  const result = test.data;
  // A rule with conditions always reports them, so "would not run" with none reported means the
  // server stopped at the project check before any condition was read.
  const notForThisProject = result !== undefined && !result.wouldRun && result.conditionResults.length === 0;

  return (
    <aside aria-label="Test this rule" className="flex w-96 min-w-[24rem] shrink-0 flex-col gap-4 overflow-y-auto border-l border-border bg-surface p-4">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-text">Test this rule</h2>
        <button
          type="button"
          aria-label="Close test"
          onClick={onClose}
          className="rounded p-1 text-text-muted hover:bg-surface-2 hover:text-text focus-visible:ring-2 focus-visible:ring-accent"
        >
          <X size={16} aria-hidden />
        </button>
      </div>
      <p className="text-xs text-text-muted">Nothing is saved. The test uses the rule as it is on the canvas now.</p>

      <Combobox
        label="Rule to test"
        labelVisible
        value={ruleKeyOf(rule, activeIndex)}
        options={ruleOptions}
        disabled={test.isPending}
        onChange={chooseRule}
      />

      {sampleMode ? (
        <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
          Sample event (JSON)
          <textarea
            value={sampleText}
            rows={8}
            disabled={test.isPending}
            onChange={(event) => setSampleText(event.target.value)}
            className={`${FIELD_CLASS} font-mono`}
          />
          <span className="font-normal">
            This trigger has no item, so the test runs against this sample. Only before, after, changed and data are read.
          </span>
        </label>
      ) : taskPicker && projectId !== null ? (
        <Combobox
          label="Task to test against"
          labelVisible
          value={itemId}
          options={(tasks.data ?? []).map((task) => ({ value: task.id, label: task.title, sub: task.status }))}
          disabled={test.isPending}
          placeholder="Search tasks by title"
          emptyText={tasks.isPending ? "Loading tasks\u2026" : "No tasks in this project"}
          onChange={setItemId}
        />
      ) : taskPicker && workspaceId !== null ? (
        <Combobox
          label="Task to test against"
          labelVisible
          value={itemId}
          loadOptions={(query) => searchWorkspaceTasks(workspaceId, query)}
          queryScope={workspaceId}
          disabled={test.isPending}
          placeholder="Search by title or paste a task ID"
          emptyText="Type to search tasks in this workspace"
          onChange={setItemId}
        />
      ) : (
        <label className="flex flex-col gap-1 text-xs font-medium text-text-muted">
          {`${kind.replace(/_/g, " ")} ID to test against`}
          <input
            type="text"
            value={itemId ?? ""}
            disabled={test.isPending}
            onChange={(event) => setItemId(event.target.value)}
            placeholder={`Paste the ID of a ${kind.replace(/_/g, " ")}`}
            className={FIELD_CLASS}
          />
        </label>
      )}

      {formError !== null && (
        <p role="alert" className="text-sm text-danger">
          {formError}
        </p>
      )}

      <button
        type="button"
        onClick={run}
        disabled={test.isPending}
        className="inline-flex items-center justify-center gap-2 rounded-md bg-accent px-3 py-2 text-sm font-medium text-white hover:bg-accent-hover focus-visible:ring-2 focus-visible:ring-accent disabled:cursor-not-allowed disabled:opacity-50"
      >
        {test.isPending && <Loader2 size={14} className="animate-spin" aria-hidden />}
        {test.isPending ? "Testing\u2026" : "Run test"}
      </button>

      {test.isError && (
        <p role="alert" className="flex items-start gap-2 text-sm text-danger">
          <AlertCircle size={14} className="mt-0.5 shrink-0" aria-hidden />
          {errorMessage(test.error)}
        </p>
      )}

      {result !== undefined && (
        <section aria-label="Test result" role="status" aria-live="polite" className="flex flex-col gap-4">
          <p
            className={`inline-flex w-fit items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${
              result.wouldRun ? "bg-success/10 text-success" : "bg-danger/10 text-danger"
            }`}
          >
            {result.wouldRun ? <Check size={12} aria-hidden /> : <AlertCircle size={12} aria-hidden />}
            {result.wouldRun ? "Would run" : "Would not run"}
          </p>

          {notForThisProject ? (
            // The server answers a rule of another project with no conditions and no steps. A rule with
            // conditions always reports them, so an empty answer here can only mean the project.
            <p className="text-sm text-text-muted">
              This workflow is for a different project than this item&apos;s, so a change to the item would not start it.
            </p>
          ) : (
            <>
              <div className="flex flex-col gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-text-muted">Conditions</h3>
                <ConditionResultList results={result.conditionResults} />
              </div>

              <div className="flex flex-col gap-2">
                <h3 className="text-xs font-semibold uppercase tracking-wider text-text-muted">Steps</h3>
                {result.steps.length === 0 ? (
                  <p className="text-sm text-text-muted">
                    {result.wouldRun ? "This rule has no steps." : "The steps are not planned, because the conditions do not pass."}
                  </p>
                ) : (
                  <ol className="flex flex-col gap-2">
                    {result.steps.map((step) => {
                      // `plainReason` is set on a would-fail step, and may be set on a would-succeed one.
                      const reason = "plainReason" in step ? step.plainReason : undefined;
                      return (
                        <li key={step.stepId} className="flex flex-col gap-1 rounded-md border border-border px-3 py-2 text-sm">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-medium text-text">{step.label}</span>
                            <span className="rounded-full bg-surface-2 px-2 py-0.5 text-xs text-text-muted">
                              {TEST_STEP_LABEL[step.status]}
                            </span>
                          </div>
                          {reason !== undefined && (
                            <p className={`text-xs ${step.status === "would_fail" ? "text-danger" : "text-text-muted"}`}>{reason}</p>
                          )}
                        </li>
                      );
                    })}
                  </ol>
                )}
              </div>
            </>
          )}
        </section>
      )}
    </aside>
  );
}
