"use client";

import { useEffect, useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { ArrowDown, ArrowUp, CornerDownRight, CornerUpLeft, GitBranch, Plus, Trash2 } from "lucide-react";
import { workflowV2 } from "@axon/shared-types";
import { ask } from "../../../lib/question";
import { CHAINING_HELP, CHAINING_LABEL } from "./chaining-copy";
import {
  addBranchAfter,
  addRule,
  addStepAfter,
  addStepToArm,
  branchBefore,
  connectStep,
  countSteps,
  deleteRule,
  deleteStep,
  enclosingBranch,
  indexOfRule,
  locate,
  MAX_RULES,
  MAX_STEPS,
  moveStep,
  newAction,
  newBranch,
  newRule,
  ruleKeyOf,
  setRuleActive,
  setRuleChaining,
  type Anchor,
  type BranchStep,
  type CanvasModel,
  type RuleInput,
  type Selection,
  type Step,
} from "./model";
import {
  conditionsNodeId,
  describeStep,
  describeTrigger,
  problemFor,
  stepNodeId,
  summaryOfGroup,
  triggerNodeId,
  type CanvasProblems,
} from "./serialize";

// The outline (spec 080, T051, R15): every rule's steps as one keyboard-navigable tree, with
// the same edits as the canvas. It follows the WAI-ARIA tree pattern. One row holds the focus
// (roving tabindex); arrow keys move it; Enter opens the row's settings in the side panel.
// The keys on a row, and its buttons, edit the model directly. Nothing needs a pointer.
//
// The row buttons are out of the Tab order (tabIndex -1): the keys reach the same actions, so
// Tab leaves the tree in one stop. A button that the model would refuse is disabled, and its
// title says why.

export type OutlinePanelProps = {
  model: CanvasModel;
  onChange: (model: CanvasModel) => void;
  selection: Selection | null;
  onSelect: (selection: Selection, options?: { focusPanel?: boolean }) => void;
  readOnly?: boolean;
  /** Server problems, keyed by node id (and `<nodeId>#<field>`), shown on the matching row. */
  problems?: CanvasProblems;
};

type RowActions = {
  open: () => void;
  addStep?: () => void;
  branch?: () => void;
  move?: (direction: "up" | "down") => void;
  intoTrue?: () => void;
  intoFalse?: () => void;
  outOfBranch?: () => void;
  remove?: () => void;
  /** ArrowLeft: collapse an open branch, otherwise move to the parent row. */
  left?: () => void;
  /** ArrowRight: expand a closed branch, otherwise move to the first child row. */
  right?: () => void;
};

type Context = { ruleKey: string; root: Step[] };

const ARM_NAMES = { then: "If true", else: "If false" } as const;

function rowElements(root: HTMLElement | null | undefined): HTMLElement[] {
  return root ? Array.from(root.querySelectorAll<HTMLElement>('[role="treeitem"]')) : [];
}

/**
 * Whether a click opens the row it landed on. Only a click on the row's own text does: a click
 * on one of its buttons or switches acts on that control, and a click on a nested row belongs to
 * that row (it bubbles up through this one).
 */
function opensRow(target: EventTarget, row: HTMLElement): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest('[role="treeitem"]') !== row) return false;
  return target.closest("button, [role='switch'], input, select, textarea, a") === null;
}

function moveFocus(current: HTMLElement, delta: number): void {
  const rows = rowElements(current.closest<HTMLElement>('[role="tree"]'));
  const at = rows.indexOf(current);
  rows[at + delta]?.focus();
}

function ruleOf(model: CanvasModel, ruleKey: string): RuleInput | undefined {
  return model.rules[indexOfRule(model, ruleKey)];
}

/** Every visible row id, in the order the rows are drawn. A collapsed branch hides its steps. */
function collectRowIds(model: CanvasModel, collapsed: ReadonlySet<string>): string[] {
  const ids: string[] = [];
  const walk = (ruleKey: string, steps: Step[]): void => {
    for (const step of steps) {
      const id = stepNodeId(ruleKey, step.id);
      ids.push(id);
      if (step.kind === "branch" && !collapsed.has(id)) {
        walk(ruleKey, step.then);
        walk(ruleKey, step.else);
      }
    }
  };
  model.rules.forEach((rule, index) => {
    const ruleKey = ruleKeyOf(rule, index);
    ids.push(triggerNodeId(ruleKey), conditionsNodeId(ruleKey));
    walk(ruleKey, rule.steps);
  });
  return ids;
}

/** The action an Alt+key chord runs on a row, or undefined when the row has none for it. */
function altRun(key: string, shift: boolean, actions: RowActions): (() => void) | undefined {
  const { move, intoTrue, intoFalse, outOfBranch } = actions;
  if (key === "ArrowUp" || key === "ArrowDown") {
    const direction = key === "ArrowUp" ? "up" : "down";
    return move && (() => move(direction));
  }
  if (key === "ArrowRight") return shift ? intoFalse : intoTrue;
  if (key === "ArrowLeft") return outOfBranch;
  return undefined;
}

/**
 * The keys of a row. They act only when the row itself has the focus, not a button inside it.
 * Ctrl and Meta chords belong to the browser and are left alone; so are the letter keys when
 * Alt is held, so a chord never adds a step by accident.
 */
function rowKeys(actions: RowActions): (event: KeyboardEvent<HTMLLIElement>) => void {
  return (event) => {
    if (event.target !== event.currentTarget) return;
    if (event.ctrlKey || event.metaKey) return;
    const { key } = event;
    if (event.altKey) {
      const run = altRun(key, event.shiftKey, actions);
      if (run === undefined) return;
      event.preventDefault();
      run();
      return;
    }
    switch (key) {
      case "ArrowDown":
      case "ArrowUp":
        event.preventDefault();
        moveFocus(event.currentTarget, key === "ArrowDown" ? 1 : -1);
        return;
      case "ArrowLeft":
        event.preventDefault();
        actions.left?.();
        return;
      case "ArrowRight":
        event.preventDefault();
        actions.right?.();
        return;
      case "Home":
      case "End": {
        event.preventDefault();
        const rows = rowElements(event.currentTarget.closest<HTMLElement>('[role="tree"]'));
        const target = key === "Home" ? rows[0] : rows[rows.length - 1];
        target?.focus();
        return;
      }
      case "Enter":
        event.preventDefault();
        actions.open();
        return;
      case "a":
        if (actions.addStep === undefined) return;
        event.preventDefault();
        actions.addStep();
        return;
      case "b":
        if (actions.branch === undefined) return;
        event.preventDefault();
        actions.branch();
        return;
      case "Delete":
      case "Backspace":
        if (actions.remove === undefined) return;
        event.preventDefault();
        actions.remove();
        return;
      default:
    }
  };
}

/**
 * The row to focus after a step is deleted: its next sibling, else its previous sibling, else
 * the branch it sat in, else the rule's trigger row. Read from the model before the delete.
 */
function rowAfterDelete(model: CanvasModel, ruleKey: string, stepId: string): string {
  const rule = ruleOf(model, ruleKey);
  if (rule !== undefined) {
    const at = locate(rule.steps, stepId);
    const sibling = at === null ? undefined : (at.list[at.index + 1] ?? at.list[at.index - 1]);
    if (sibling !== undefined) return stepNodeId(ruleKey, sibling.id);
    const parent = enclosingBranch(rule.steps, stepId);
    if (parent !== null) return stepNodeId(ruleKey, parent.id);
  }
  return triggerNodeId(ruleKey);
}

function TreeRow({
  rowId,
  level,
  label,
  selected,
  tabStop,
  expanded,
  onFocusRow,
  onKey,
  onOpen,
  children,
}: {
  rowId: string;
  level: number;
  label: string;
  selected: boolean;
  tabStop: boolean;
  expanded?: boolean;
  onFocusRow: (id: string) => void;
  onKey: (event: KeyboardEvent<HTMLLIElement>) => void;
  /** A mouse click on the row opens its settings, as Enter does (UI-D9). */
  onOpen: () => void;
  children: ReactNode;
}) {
  return (
    <li
      role="treeitem"
      aria-level={level}
      aria-label={label}
      aria-selected={selected}
      aria-expanded={expanded}
      data-row-id={rowId}
      tabIndex={tabStop ? 0 : -1}
      onFocus={(event) => {
        if (event.target === event.currentTarget) onFocusRow(rowId);
      }}
      onKeyDown={onKey}
      onClick={(event) => {
        if (opensRow(event.target, event.currentTarget)) onOpen();
      }}
      className={`rounded-md px-2 py-1.5 outline-none focus-visible:ring-2 focus-visible:ring-accent ${
        selected ? "bg-accent/10" : "hover:bg-surface-2"
      }`}
    >
      {children}
    </li>
  );
}

/** A row's action button. Out of the Tab order; a refused action is disabled and its title says why. */
function IconButton({
  label,
  icon,
  onClick,
  disabled = false,
  reason,
}: {
  label: string;
  icon: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  /** Why the action is refused, shown in the title while it is disabled. */
  reason?: string;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={disabled && reason ? `${label}. ${reason}` : label}
      disabled={disabled}
      tabIndex={-1}
      onClick={onClick}
      className="rounded p-1 text-text-muted hover:bg-surface hover:text-text focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-40"
    >
      {icon}
    </button>
  );
}

/** A row's text, with its problem and its buttons. */
function rowLine(title: string, detail: string, problem: string | undefined, buttons: ReactNode) {
  return (
    <div className="flex items-start gap-2">
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium text-text">{title}</div>
        <div className="truncate text-xs text-text-muted">{detail}</div>
        {problem && (
          <p role="alert" className="text-xs text-danger">
            {problem}
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-0.5">{buttons}</div>
    </div>
  );
}

export function OutlinePanel({ model, onChange, selection, onSelect, readOnly = false, problems = {} }: OutlinePanelProps) {
  const treeRef = useRef<HTMLUListElement>(null);
  const pendingFocus = useRef<string | null>(null);
  // The model of this render. A confirmation is awaited before a delete, so the delete reads
  // the latest model from here, never the one the question was asked about.
  const latest = useRef(model);
  latest.current = model;
  const [focusId, setFocusId] = useState<string | null>(null);
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set());
  const hintId = useId();

  // A change may ask for a row to take the focus (the row a keyboard action came from).
  useEffect(() => {
    const wanted = pendingFocus.current;
    if (wanted === null) return;
    pendingFocus.current = null;
    rowElements(treeRef.current).find((row) => row.dataset["rowId"] === wanted)?.focus();
  }, [model]);

  const focusRowById = (id: string) => {
    rowElements(treeRef.current).find((row) => row.dataset["rowId"] === id)?.focus();
  };

  const setRowCollapsed = (id: string, closed: boolean) =>
    setCollapsed((previous) => {
      if (previous.has(id) === closed) return previous;
      const next = new Set(previous);
      if (closed) next.add(id);
      else next.delete(id);
      return next;
    });

  const rowIds = collectRowIds(model, collapsed);
  const stopId = focusId !== null && rowIds.includes(focusId) ? focusId : (rowIds[0] ?? null);

  const commit = (next: CanvasModel, options: { focusRow?: string; select?: Selection; focusPanel?: boolean } = {}) => {
    if (next === latest.current) return;
    pendingFocus.current = options.focusRow ?? null;
    onChange(next);
    if (options.select !== undefined) onSelect(options.select, { focusPanel: options.focusPanel === true });
  };

  // ─── Refusals ──────────────────────────────────────────────────
  // Each check asks the model itself: an edit it refuses comes back as the same object.

  const limitReason = (ruleKey: string, branch: boolean): string => {
    const rule = ruleOf(model, ruleKey);
    if (rule !== undefined && countSteps(rule.steps) >= MAX_STEPS) return `This rule already has ${MAX_STEPS} steps.`;
    return branch ? `A branch can nest only ${workflowV2.MAX_BRANCH_DEPTH} levels deep.` : "This rule is full.";
  };

  const addBlocked = (ruleKey: string, after: string, branch: boolean): string | null => {
    const next = branch ? addBranchAfter(model, ruleKey, after) : addStepAfter(model, ruleKey, after, newAction());
    return next === model ? limitReason(ruleKey, branch) : null;
  };

  const armBlocked = (ruleKey: string, branchId: string, arm: "then" | "else"): string | null =>
    addStepToArm(model, ruleKey, branchId, arm, newAction()) === model ? limitReason(ruleKey, false) : null;

  const moveBlocked = (ruleKey: string, stepId: string, direction: "up" | "down"): string | null => {
    if (moveStep(model, ruleKey, stepId, direction) !== model) return null;
    return direction === "up" ? "It is already first in its list." : "It is already last in its list.";
  };

  const intoBlocked = (ruleKey: string, stepId: string, anchor: Anchor): string | null =>
    connectStep(model, ruleKey, anchor, stepId) === model
      ? "It is already there, or the move would nest branches too deep."
      : null;

  // ─── Edits ─────────────────────────────────────────────────────

  /** A new action step after `after`; it is selected and the panel takes the focus, so its type can be chosen. */
  const addStep = (ruleKey: string, after: string) => {
    const step = newAction();
    commit(addStepAfter(model, ruleKey, after, step), {
      select: { kind: "step", ruleKey, stepId: step.id },
      focusPanel: true,
    });
  };

  const addBranch = (ruleKey: string, after: string) => {
    const branch = newBranch();
    commit(addBranchAfter(model, ruleKey, after, branch), {
      select: { kind: "step", ruleKey, stepId: branch.id },
      focusPanel: true,
    });
  };

  const addToArm = (ruleKey: string, branchId: string, arm: "then" | "else") => {
    const step = newAction();
    commit(addStepToArm(model, ruleKey, branchId, arm, step), {
      select: { kind: "step", ruleKey, stepId: step.id },
      focusPanel: true,
    });
  };

  const move = (ruleKey: string, stepId: string, direction: "up" | "down") => {
    commit(moveStep(model, ruleKey, stepId, direction), { focusRow: stepNodeId(ruleKey, stepId) });
  };

  /** Moves a step into the true or false path of the branch before it (FR-046). */
  const moveInto = (ruleKey: string, stepId: string, branchId: string, arm: "then" | "else") => {
    commit(connectStep(model, ruleKey, { kind: "arm", stepId: branchId, arm }, stepId), {
      focusRow: stepNodeId(ruleKey, stepId),
    });
  };

  /** Moves a step out of its branch, to just after the branch (FR-046). */
  const moveOut = (ruleKey: string, stepId: string, branchId: string) => {
    commit(connectStep(model, ruleKey, { kind: "next", stepId: branchId }, stepId), {
      focusRow: stepNodeId(ruleKey, stepId),
    });
  };

  const removeStep = (ruleKey: string, stepId: string, title: string) => {
    void (async () => {
      const yes = await ask({
        title: "Delete this step?",
        message: `${title} and anything inside it will be removed from the rule. Nothing is saved until you save the workflow.`,
        confirm: "Delete step",
        tone: "danger",
      });
      if (!yes) return;
      const current = latest.current;
      commit(deleteStep(current, ruleKey, stepId), { focusRow: rowAfterDelete(current, ruleKey, stepId) });
    })();
  };

  const removeRule = (ruleKey: string, number: number) => {
    void (async () => {
      const yes = await ask({
        title: `Delete rule ${number}?`,
        message: "The rule and all its steps will be removed from the workflow.",
        confirm: "Delete rule",
        tone: "danger",
      });
      if (!yes) return;
      const current = latest.current;
      const at = indexOfRule(current, ruleKey);
      const neighbour = current.rules[at + 1] ?? current.rules[at - 1];
      const focusRow = neighbour === undefined ? undefined : triggerNodeId(ruleKeyOf(neighbour, at + 1));
      commit(deleteRule(current, ruleKey), focusRow === undefined ? {} : { focusRow });
    })();
  };

  const addRuleRow = () => {
    const rule = newRule();
    const key = ruleKeyOf(rule, model.rules.length);
    commit(addRule(model, rule), { focusRow: triggerNodeId(key), select: { kind: "trigger", ruleKey: key } });
  };

  /** The last root step, so "add step" appends. The trigger anchor puts the step first. */
  const endAnchor = (rule: RuleInput): string => {
    const last = rule.steps[rule.steps.length - 1];
    return last === undefined ? "trigger" : last.id;
  };

  // ─── Rendering ─────────────────────────────────────────────────

  const renderArms = (context: Context, branch: BranchStep, level: number) => (
    <div role="group" aria-label={`Paths of ${describeStep(branch).title}`} className="mt-2 flex flex-col gap-2">
      {(["then", "else"] as const).map((arm) => {
        const blocked = readOnly ? null : armBlocked(context.ruleKey, branch.id, arm);
        return (
          <div key={arm} className="ml-4 border-l border-border pl-3">
            <div className="text-xs font-medium text-text-muted">{ARM_NAMES[arm]}</div>
            <ul role="group" aria-label={ARM_NAMES[arm]} className="flex flex-col gap-1">
              {renderSteps(context, branch[arm], level + 1)}
            </ul>
            {!readOnly && (
              <button
                type="button"
                aria-label={`Add step to ${ARM_NAMES[arm]}`}
                title={blocked ? `Add step to ${ARM_NAMES[arm]}. ${blocked}` : `Add step to ${ARM_NAMES[arm]}`}
                disabled={blocked !== null}
                tabIndex={-1}
                onClick={() => addToArm(context.ruleKey, branch.id, arm)}
                className="mt-1 text-xs text-accent hover:text-accent-hover focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-40"
              >
                + Add step to {ARM_NAMES[arm]}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );

  const renderStep = (context: Context, step: Step, level: number): ReactNode => {
    const { ruleKey, root } = context;
    const rowId = stepNodeId(ruleKey, step.id);
    const { title, detail } = describeStep(step);
    const selected = selection?.kind === "step" && selection.stepId === step.id && selection.ruleKey === ruleKey;
    const closed = collapsed.has(rowId);

    const parent = enclosingBranch(root, step.id);
    const parentId = parent === null ? triggerNodeId(ruleKey) : stepNodeId(ruleKey, parent.id);
    const before = branchBefore(root, step.id);
    const firstChild = step.kind === "branch" ? (step.then[0] ?? step.else[0]) : undefined;

    const addBlock = readOnly ? null : addBlocked(ruleKey, step.id, false);
    const branchBlock = readOnly ? null : addBlocked(ruleKey, step.id, true);
    const upBlock = readOnly ? null : moveBlocked(ruleKey, step.id, "up");
    const downBlock = readOnly ? null : moveBlocked(ruleKey, step.id, "down");
    const trueBlock = before === null || readOnly ? null : intoBlocked(ruleKey, step.id, { kind: "arm", stepId: before.id, arm: "then" });
    const falseBlock = before === null || readOnly ? null : intoBlocked(ruleKey, step.id, { kind: "arm", stepId: before.id, arm: "else" });
    const outBlock = parent === null || readOnly ? null : intoBlocked(ruleKey, step.id, { kind: "next", stepId: parent.id });

    const actions: RowActions = {
      open: () => onSelect({ kind: "step", ruleKey, stepId: step.id }, { focusPanel: true }),
      addStep: readOnly || addBlock !== null ? undefined : () => addStep(ruleKey, step.id),
      branch: readOnly || branchBlock !== null ? undefined : () => addBranch(ruleKey, step.id),
      move: readOnly ? undefined : (direction) => move(ruleKey, step.id, direction),
      intoTrue: readOnly || before === null || trueBlock !== null ? undefined : () => moveInto(ruleKey, step.id, before.id, "then"),
      intoFalse: readOnly || before === null || falseBlock !== null ? undefined : () => moveInto(ruleKey, step.id, before.id, "else"),
      outOfBranch: readOnly || parent === null || outBlock !== null ? undefined : () => moveOut(ruleKey, step.id, parent.id),
      remove: readOnly ? undefined : () => removeStep(ruleKey, step.id, title),
      left: () => {
        if (step.kind === "branch" && !closed) setRowCollapsed(rowId, true);
        else focusRowById(parentId);
      },
      right: () => {
        if (step.kind === "branch" && closed) setRowCollapsed(rowId, false);
        else if (firstChild !== undefined) focusRowById(stepNodeId(ruleKey, firstChild.id));
      },
    };

    const buttons = readOnly ? null : (
      <>
        <IconButton label="Add step after" icon={<Plus size={14} />} disabled={addBlock !== null} reason={addBlock ?? undefined} onClick={() => addStep(ruleKey, step.id)} />
        <IconButton label="Add branch" icon={<GitBranch size={14} />} disabled={branchBlock !== null} reason={branchBlock ?? undefined} onClick={() => addBranch(ruleKey, step.id)} />
        <IconButton label="Move up" icon={<ArrowUp size={14} />} disabled={upBlock !== null} reason={upBlock ?? undefined} onClick={() => move(ruleKey, step.id, "up")} />
        <IconButton label="Move down" icon={<ArrowDown size={14} />} disabled={downBlock !== null} reason={downBlock ?? undefined} onClick={() => move(ruleKey, step.id, "down")} />
        {before !== null && (
          <IconButton label="Move into the true path" icon={<CornerDownRight size={14} />} disabled={trueBlock !== null} reason={trueBlock ?? undefined} onClick={() => moveInto(ruleKey, step.id, before.id, "then")} />
        )}
        {before !== null && (
          <IconButton label="Move into the false path" icon={<CornerDownRight size={14} />} disabled={falseBlock !== null} reason={falseBlock ?? undefined} onClick={() => moveInto(ruleKey, step.id, before.id, "else")} />
        )}
        {parent !== null && (
          <IconButton label="Move out of the branch" icon={<CornerUpLeft size={14} />} disabled={outBlock !== null} reason={outBlock ?? undefined} onClick={() => moveOut(ruleKey, step.id, parent.id)} />
        )}
        <IconButton label="Delete step" icon={<Trash2 size={14} />} onClick={() => removeStep(ruleKey, step.id, title)} />
      </>
    );

    return (
      <TreeRow
        key={rowId}
        rowId={rowId}
        level={level}
        label={title}
        selected={selected}
        tabStop={stopId === rowId}
        expanded={step.kind === "branch" ? !closed : undefined}
        onFocusRow={setFocusId}
        onKey={rowKeys(actions)}
        onOpen={actions.open}
      >
        {rowLine(title, detail, problemFor(problems, rowId), buttons)}
        {step.kind === "branch" && !closed && renderArms(context, step, level)}
      </TreeRow>
    );
  };

  const renderSteps = (context: Context, steps: Step[], level: number): ReactNode =>
    steps.map((step) => renderStep(context, step, level));

  const renderRule = (rule: RuleInput, index: number): ReactNode => {
    const ruleKey = ruleKeyOf(rule, index);
    const rowId = triggerNodeId(ruleKey);
    const conditionsId = conditionsNodeId(ruleKey);
    const number = index + 1;
    const selected = selection?.ruleKey === ruleKey && selection.kind !== "step";
    const context: Context = { ruleKey, root: rule.steps };
    const detail = describeTrigger(rule);
    const endBlock = readOnly ? null : addBlocked(ruleKey, endAnchor(rule), false);
    const conditionsBlock = readOnly ? null : addBlocked(ruleKey, "trigger", false);

    const openConditions = () => onSelect({ kind: "conditions", ruleKey }, { focusPanel: true });
    const actions: RowActions = {
      open: () => onSelect({ kind: "trigger", ruleKey }, { focusPanel: true }),
      addStep: readOnly || endBlock !== null ? undefined : () => addStep(ruleKey, endAnchor(rule)),
      remove: readOnly ? undefined : () => removeRule(ruleKey, number),
      right: () => focusRowById(conditionsId),
    };
    const buttons = readOnly ? null : (
      <>
        <IconButton label="Add step to the end of this rule" icon={<Plus size={14} />} disabled={endBlock !== null} reason={endBlock ?? undefined} onClick={() => addStep(ruleKey, endAnchor(rule))} />
        <IconButton label={`Delete rule ${number}`} icon={<Trash2 size={14} />} onClick={() => removeRule(ruleKey, number)} />
      </>
    );
    const switches = (
      <div className="mt-1 flex flex-wrap gap-2 text-xs">
        <button
          type="button"
          role="switch"
          aria-checked={rule.isActive}
          aria-label={`Rule ${number} is on`}
          disabled={readOnly}
          onClick={() => commit(setRuleActive(model, ruleKey, !rule.isActive))}
          className="rounded-md border border-border px-2 py-0.5 text-text hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
        >
          {rule.isActive ? "On" : "Off"}
        </button>
        <button
          type="button"
          role="switch"
          aria-checked={rule.runOnWorkflowChanges}
          aria-labelledby={`${rowId}-chaining-label`}
          aria-describedby={`${rowId}-chaining-help`}
          disabled={readOnly}
          onClick={() => commit(setRuleChaining(model, ruleKey, !rule.runOnWorkflowChanges))}
          className="rounded-md border border-border px-2 py-0.5 text-text hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
        >
          <span id={`${rowId}-chaining-label`}>{CHAINING_LABEL}</span>{" "}
          <span aria-hidden="true" className="text-text-muted">{rule.runOnWorkflowChanges ? "On" : "Off"}</span>
          <span id={`${rowId}-chaining-help`} className="sr-only">{CHAINING_HELP}</span>
        </button>
      </div>
    );
    return (
      <TreeRow
        key={rowId}
        rowId={rowId}
        level={1}
        label={`Rule ${number}: ${detail}`}
        selected={selected}
        tabStop={stopId === rowId}
        expanded
        onFocusRow={setFocusId}
        onKey={rowKeys(actions)}
        onOpen={actions.open}
      >
        {rowLine(`Rule ${number}${rule.isActive ? "" : " (off)"}`, detail, problemFor(problems, rowId), buttons)}
        {switches}
        <ul role="group" aria-label={`Rule ${number} steps`} className="mt-2 flex flex-col gap-1">
          <TreeRow
            rowId={conditionsId}
            level={2}
            label="Conditions"
            selected={selection?.kind === "conditions" && selection.ruleKey === ruleKey}
            tabStop={stopId === conditionsId}
            onFocusRow={setFocusId}
            onKey={rowKeys({
              open: openConditions,
              addStep: readOnly || conditionsBlock !== null ? undefined : () => addStep(ruleKey, "trigger"),
              left: () => focusRowById(rowId),
            })}
            onOpen={openConditions}
          >
            {rowLine(
              "Conditions",
              summaryOfGroup(rule.conditions),
              problemFor(problems, conditionsId),
              readOnly ? null : (
                <IconButton
                  label="Add step after conditions"
                  icon={<Plus size={14} />}
                  disabled={conditionsBlock !== null}
                  reason={conditionsBlock ?? undefined}
                  onClick={() => addStep(ruleKey, "trigger")}
                />
              ),
            )}
          </TreeRow>
          {renderSteps(context, rule.steps, 2)}
        </ul>
      </TreeRow>
    );
  };

  return (
    <section aria-label="Outline" className="flex w-80 min-w-[20rem] flex-col gap-3 overflow-y-auto border-r border-border bg-surface p-3">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-sm font-semibold text-text">Outline</h2>
        <button
          type="button"
          onClick={addRuleRow}
          disabled={readOnly || model.rules.length >= MAX_RULES}
          className="rounded-md bg-accent px-2.5 py-1 text-xs font-medium text-white hover:bg-accent-hover focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-50"
        >
          Add rule
        </button>
      </div>
      <p id={hintId} className="text-[11px] leading-snug text-text-muted">
        Arrow keys move between rows; Home and End go to the first and last. Left and Right collapse and open a branch. Enter opens
        a row&apos;s settings. On a step, A adds a step after it and B adds a branch. Alt with Up or Down moves it; Alt with Right
        moves it into the branch before it (Shift for the false path); Alt with Left moves it out of its branch. Delete removes it.
      </p>
      {model.rules.length === 0 && <p className="text-xs text-text-muted">No rules yet. Add a rule to start.</p>}
      <ul ref={treeRef} role="tree" aria-label="Rules and steps" aria-describedby={hintId} aria-multiselectable={false} className="flex flex-col gap-1">
        {model.rules.map((rule, index) => renderRule(rule, index))}
      </ul>
    </section>
  );
}
