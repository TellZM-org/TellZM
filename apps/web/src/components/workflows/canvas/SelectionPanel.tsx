"use client";

import { useEffect, useRef } from "react";
import { workflowV2 } from "@axon/shared-types";
import { Combobox } from "../../ui/Combobox";
import type { ComboboxOption } from "../../ui/Combobox";
import { isWorkflowPartShown } from "../../../lib/hidden-features";
import { SettingsForm } from "../settings/SettingsForm";
import { ConditionEditor } from "./ConditionEditor";
import {
  findStep,
  isActionType,
  isTriggerType,
  precedingSteps,
  ruleKeyOf,
  setActionType,
  setConditions,
  setRuleChaining,
  setStepConfig,
  setStepStopOnError,
  setTrigger,
  setWaitDuration,
  type CanvasModel,
  type RuleInput,
  type Selection,
  type Step,
} from "./model";
import { conditionsNodeId, problemFor, stepNodeId, triggerNodeId } from "./serialize";
import { CHAINING_HELP, CHAINING_LABEL } from "./chaining-copy";
import type { CanvasProblems } from "./serialize";

// The side panel of the canvas (spec 080, T050): the editor of the selected trigger, rule
// conditions, or step. It edits the same model as the outline. Every control is a Combobox,
// a SettingsForm or a plain field, so each one works from the keyboard.

const shown = (definition: { type: string }): boolean => isWorkflowPartShown(definition.type);

const TRIGGER_OPTIONS: ComboboxOption[] = Object.values(workflowV2.TRIGGERS).filter(shown).map((definition) => ({
  value: definition.type,
  label: definition.label,
  sub: definition.category,
}));

const ACTION_OPTIONS: ComboboxOption[] = Object.values(workflowV2.ACTIONS).filter(shown).map((definition) => ({
  value: definition.type,
  label: definition.label,
  sub: definition.category,
}));

const UNITS: { value: workflowV2.WaitDuration["unit"]; label: string }[] = [
  { value: "minutes", label: "minutes" },
  { value: "hours", label: "hours" },
  { value: "days", label: "days" },
];

const FIELD_CLASS =
  "w-full rounded-md border border-border bg-bg px-2 py-1 text-sm text-text outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50";

export type SelectionPanelProps = {
  model: CanvasModel;
  selection: Selection | null;
  onChange: (model: CanvasModel) => void;
  workspaceId: string | undefined;
  projectId?: string | null;
  readOnly?: boolean;
  /** Server problems, keyed by node id (and `<nodeId>#<field>` for one setting). */
  problems?: CanvasProblems;
  /** Changes when a keyboard selection asks for the focus to move here. */
  focusToken?: number;
};

/** The problems of one node's settings, keyed by field. */
function fieldProblems(problems: CanvasProblems, nodeId: string): Record<string, string> {
  const prefix = `${nodeId}#`;
  const found: Record<string, string> = {};
  for (const [key, message] of Object.entries(problems)) {
    if (key.startsWith(prefix)) found[key.slice(prefix.length)] = message;
  }
  return found;
}

export function SelectionPanel({
  model,
  selection,
  onChange,
  workspaceId,
  projectId = null,
  readOnly = false,
  problems = {},
  focusToken = 0,
}: SelectionPanelProps) {
  const panel = useRef<HTMLElement>(null);

  useEffect(() => {
    if (focusToken > 0) panel.current?.focus();
  }, [focusToken]);

  const ruleIndex = selection === null ? -1 : model.rules.findIndex((rule, index) => ruleKeyOf(rule, index) === selection.ruleKey);
  const rule = ruleIndex >= 0 ? model.rules[ruleIndex] : undefined;

  return (
    <aside
      ref={panel}
      tabIndex={-1}
      aria-label="Selected item settings"
      className="flex h-full w-96 min-w-[24rem] flex-col gap-4 overflow-y-auto border-l border-border bg-surface p-4 outline-none"
    >
      {selection === null || rule === undefined ? (
        <p className="text-sm text-text-muted">Select a trigger, a conditions box or a step to edit it.</p>
      ) : (
        <SelectedEditor
          model={model}
          rule={rule}
          ruleKey={selection.ruleKey}
          selection={selection}
          onChange={onChange}
          workspaceId={workspaceId}
          projectId={projectId}
          readOnly={readOnly}
          problems={problems}
        />
      )}
    </aside>
  );
}

function SelectedEditor({
  model,
  rule,
  ruleKey,
  selection,
  onChange,
  workspaceId,
  projectId,
  readOnly,
  problems,
}: {
  model: CanvasModel;
  rule: RuleInput;
  ruleKey: string;
  selection: Selection;
  onChange: (model: CanvasModel) => void;
  workspaceId: string | undefined;
  projectId: string | null;
  readOnly: boolean;
  problems: CanvasProblems;
}) {
  const triggerDefinition = workflowV2.TRIGGERS[rule.trigger.type];
  const triggerFields = triggerDefinition.conditionFields(rule.trigger.config);

  if (selection.kind === "trigger") {
    const nodeId = triggerNodeId(ruleKey);
    return (
      <section className="flex flex-col gap-4">
        <Heading title="Trigger" problem={problemFor(problems, nodeId)} />
        <Combobox
          label="Trigger"
          labelVisible
          value={rule.trigger.type}
          options={TRIGGER_OPTIONS}
          disabled={readOnly}
          onChange={(value) => {
            if (value === null || !isTriggerType(value) || value === rule.trigger.type) return;
            onChange(setTrigger(model, ruleKey, { type: value, config: {} }));
          }}
        />
        <SettingsForm
          definition={triggerDefinition}
          value={rule.trigger.config}
          workspaceId={workspaceId}
          serverErrors={fieldProblems(problems, nodeId)}
          readOnly={readOnly}
          context={{ projectId }}
          onChange={(next) => onChange(setTrigger(model, ruleKey, { type: rule.trigger.type, config: next }))}
        />
        <label className="flex items-start gap-2 text-sm text-text">
          <input
            type="checkbox"
            role="switch"
            checked={rule.runOnWorkflowChanges}
            disabled={readOnly}
            aria-labelledby={`${nodeId}-chaining-label`}
            aria-describedby={`${nodeId}-chaining-help`}
            onChange={(event) => onChange(setRuleChaining(model, ruleKey, event.target.checked))}
            className="mt-0.5 h-4 w-4 accent-accent focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
          />
          <span className="flex flex-col gap-1">
            <span id={`${nodeId}-chaining-label`}>{CHAINING_LABEL}</span>
            <span id={`${nodeId}-chaining-help`} className="text-xs text-text-muted">
              {CHAINING_HELP}
            </span>
          </span>
        </label>
      </section>
    );
  }

  if (selection.kind === "conditions") {
    const nodeId = conditionsNodeId(ruleKey);
    return (
      <section className="flex flex-col gap-4">
        <Heading title="Conditions" problem={problemFor(problems, nodeId)} />
        <ConditionEditor
          group={rule.conditions}
          fields={triggerFields}
          label="The rule runs when"
          workspaceId={workspaceId}
          readOnly={readOnly}
          problems={fieldProblems(problems, nodeId)}
          onChange={(group) => onChange(setConditions(model, ruleKey, group))}
        />
      </section>
    );
  }

  if (selection.kind !== "step") return null;
  const step = findStep(rule.steps, selection.stepId);
  if (step === undefined) {
    return <p className="text-sm text-text-muted">This step is no longer in the rule.</p>;
  }
  return <StepEditor model={model} rule={rule} ruleKey={ruleKey} step={step} onChange={onChange} workspaceId={workspaceId} projectId={projectId} readOnly={readOnly} problems={problems} />;
}

function StepEditor({
  model,
  rule,
  ruleKey,
  step,
  onChange,
  workspaceId,
  projectId,
  readOnly,
  problems,
}: {
  model: CanvasModel;
  rule: RuleInput;
  ruleKey: string;
  step: Step;
  onChange: (model: CanvasModel) => void;
  workspaceId: string | undefined;
  projectId: string | null;
  readOnly: boolean;
  problems: CanvasProblems;
}) {
  const nodeId = stepNodeId(ruleKey, step.id);
  const triggerFields = workflowV2.TRIGGERS[rule.trigger.type].conditionFields(rule.trigger.config);
  const problem = problemFor(problems, nodeId);

  if (step.kind === "action") {
    const definition = isActionType(step.type) ? workflowV2.ACTIONS[step.type] : undefined;
    // The trigger's own placeholders, then the earlier action steps on this step's path. A branch
    // or a wait before it has no output a later step can read, so it is not offered.
    const earlier = (precedingSteps(rule.steps, step.id) ?? [])
      .filter((before) => before.kind === "action")
      .map((before) => `steps.${before.id}.*`);
    const placeholders = [...workflowV2.TRIGGERS[rule.trigger.type].placeholders(rule.trigger.config), ...earlier];
    return (
      <section className="flex flex-col gap-4">
        <Heading title="Action" problem={problem} />
        <Combobox
          label="Action"
          labelVisible
          value={step.type === "" ? null : step.type}
          options={ACTION_OPTIONS}
          disabled={readOnly}
          placeholder="Choose an action"
          onChange={(value) => {
            if (value === null || !isActionType(value) || value === step.type) return;
            onChange(setActionType(model, ruleKey, step.id, value));
          }}
        />
        {definition !== undefined && (
          <SettingsForm
            definition={definition}
            value={step.config}
            workspaceId={workspaceId}
            placeholders={placeholders}
            serverErrors={fieldProblems(problems, nodeId)}
            readOnly={readOnly}
            context={{ projectId }}
            onChange={(next) => onChange(setStepConfig(model, ruleKey, step.id, next))}
          />
        )}
        <label className="flex items-center gap-2 text-sm text-text">
          <input
            type="checkbox"
            role="switch"
            checked={step.stopOnError}
            disabled={readOnly}
            onChange={(event) => onChange(setStepStopOnError(model, ruleKey, step.id, event.target.checked))}
            className="h-4 w-4 accent-accent focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
          />
          Stop the rule if this step fails
        </label>
      </section>
    );
  }

  if (step.kind === "branch") {
    return (
      <section className="flex flex-col gap-4">
        <Heading title="If" problem={problem} />
        <ConditionEditor
          group={step.conditions}
          fields={triggerFields}
          label="The true path runs when"
          workspaceId={workspaceId}
          readOnly={readOnly}
          problems={fieldProblems(problems, nodeId)}
          onChange={(group) => onChange(setConditions(model, ruleKey, group, step.id))}
        />
      </section>
    );
  }

  return (
    <section className="flex flex-col gap-4">
      <Heading title="Wait" problem={problem} />
      <div className="grid grid-cols-2 gap-3">
        <label className="flex flex-col gap-1 text-xs text-text-muted">
          Amount
          <input
            type="number"
            min={1}
            value={step.duration.amount}
            disabled={readOnly}
            onChange={(event) => {
              const amount = Number(event.target.value);
              if (Number.isFinite(amount)) onChange(setWaitDuration(model, ruleKey, step.id, { amount, unit: step.duration.unit }));
            }}
            className={FIELD_CLASS}
          />
        </label>
        <label className="flex flex-col gap-1 text-xs text-text-muted">
          Unit
          <select
            value={step.duration.unit}
            disabled={readOnly}
            onChange={(event) => {
              const unit = UNITS.find((item) => item.value === event.target.value);
              if (unit !== undefined) onChange(setWaitDuration(model, ruleKey, step.id, { amount: step.duration.amount, unit: unit.value }));
            }}
            className={FIELD_CLASS}
          >
            {UNITS.map((unit) => (
              <option key={unit.value} value={unit.value}>
                {unit.label}
              </option>
            ))}
          </select>
        </label>
      </div>
    </section>
  );
}

function Heading({ title, problem }: { title: string; problem: string | undefined }) {
  return (
    <div className="flex flex-col gap-1">
      <h2 className="text-sm font-semibold text-text">{title}</h2>
      {problem && (
        <p role="alert" className="text-xs text-danger">
          {problem}
        </p>
      )}
    </div>
  );
}

