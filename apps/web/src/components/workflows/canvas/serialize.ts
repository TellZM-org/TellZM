import type { Edge, Node } from "@xyflow/react";
import { workflowV2 } from "@axon/shared-types";
import { conditionsWords, type SentenceContext } from "../summary/sentences";
import {
  hasOwn,
  isActionType,
  ruleKeyOf,
  type CanvasModel,
  type ConditionGroup,
  type RuleInput,
  type Selection,
  type Step,
} from "./model";


// Model ⇄ canvas (spec 080, T050, R2). `toCanvas` draws a model; `fromCanvas` reads the
// positions and the step order back from a drawn canvas. The round trip is lossless: for any
// model, `fromCanvas(toCanvas(m), m)` equals `m`, including a layout that is missing (no
// position is written unless it differs from the automatic one).
//
// The flow of a rule is one chain: trigger → conditions → the root steps. A branch has three
// source handles: `then` and `else` start its arms, and the default handle goes on to the
// next step of its own list. Every other step has one default handle.

export type CanvasNodeKind = "trigger" | "conditions" | "action" | "branch" | "wait";

export type CanvasNodeData = {
  selection: Selection;
  title: string;
  detail: string;
  /** A problem the server reported for this node. */
  problem?: string;
  /** The rule is switched on (trigger node). */
  active?: boolean;
  /** This step needs an admin's approval before it runs with the owner's reach (set by the canvas, from the approval). */
  elevated?: boolean;
};

export type CanvasNode = Node<CanvasNodeData, CanvasNodeKind>;

/** What a node stands for, looked up by the node id. */
export type NodeEntry = { ruleKey: string; kind: CanvasNodeKind; stepId: string | null };

export type CanvasGraph = {
  nodes: CanvasNode[];
  edges: Edge[];
  index: Map<string, NodeEntry>;
};

/** Server problems keyed by node id; a field problem is keyed `<nodeId>#<fieldKey>`. */
export type CanvasProblems = Record<string, string>;

export const COLUMN_WIDTH = 320;
export const ROW_HEIGHT = 150;

/**
 * The problem to show on a node: the one keyed by its id, or else the first one keyed
 * `<nodeId>#<field>` (the server reports a field's problem under the node that holds it).
 */
export function problemFor(problems: CanvasProblems, nodeId: string): string | undefined {
  if (hasOwn(problems, nodeId)) return problems[nodeId];
  const prefix = `${nodeId}#`;
  for (const key of Object.keys(problems)) {
    if (key.startsWith(prefix)) return problems[key];
  }
  return undefined;
}

export function triggerNodeId(ruleKey: string): string {
  return `trigger:${ruleKey}`;
}

export function conditionsNodeId(ruleKey: string): string {
  return `conditions:${ruleKey}`;
}

export function stepNodeId(ruleKey: string, stepId: string): string {
  return `step:${ruleKey}:${stepId}`;
}

// ─── Plan ────────────────────────────────────────────────────────────

type PlannedNode = {
  id: string;
  kind: CanvasNodeKind;
  ruleIndex: number;
  ruleKey: string;
  /** The step, or null for the trigger and conditions nodes. */
  step: Step | null;
  /** The key the node's position has in the rule's layout. */
  layoutKey: string;
  column: number;
  row: number;
};

type PlannedEdge = { source: string; sourceHandle: string | null; target: string };

type Plan = { nodes: PlannedNode[]; edges: PlannedEdge[] };

/**
 * Walks the model once and lists every node and edge. Both `toCanvas` and `fromCanvas` read
 * this, so the ids and the automatic positions are the same on the way in and out.
 */
function planModel(model: CanvasModel): Plan {
  const nodes: PlannedNode[] = [];
  const edges: PlannedEdge[] = [];
  let row = 0;

  model.rules.forEach((rule, ruleIndex) => {
    const ruleKey = ruleKeyOf(rule, ruleIndex);
    const trigger = triggerNodeId(ruleKey);
    const conditions = conditionsNodeId(ruleKey);
    nodes.push({ id: trigger, kind: "trigger", ruleIndex, ruleKey, step: null, layoutKey: "trigger", column: 0, row: row++ });
    nodes.push({ id: conditions, kind: "conditions", ruleIndex, ruleKey, step: null, layoutKey: "conditions", column: 0, row: row++ });
    edges.push({ source: trigger, sourceHandle: null, target: conditions });

    const visit = (list: Step[], start: string, startHandle: string | null, depth: number): void => {
      let previous = start;
      let handle = startHandle;
      for (const step of list) {
        const id = stepNodeId(ruleKey, step.id);
        nodes.push({ id, kind: step.kind, ruleIndex, ruleKey, step, layoutKey: step.id, column: depth, row: row++ });
        edges.push({ source: previous, sourceHandle: handle, target: id });
        if (step.kind === "branch") {
          visit(step.then, id, "then", depth + 1);
          visit(step.else, id, "else", depth + 1);
        }
        previous = id;
        handle = null;
      }
    };
    visit(rule.steps, conditions, null, 1);
    row++; // a blank row between two rules
  });

  return { nodes, edges };
}

function autoPosition(node: PlannedNode): { x: number; y: number } {
  return { x: node.column * COLUMN_WIDTH, y: node.row * ROW_HEIGHT };
}

function positionOf(rule: RuleInput, node: PlannedNode): { x: number; y: number } {
  return hasOwn(rule.layout, node.layoutKey) ? rule.layout[node.layoutKey] ?? autoPosition(node) : autoPosition(node);
}

// ─── Words ───────────────────────────────────────────────────────────

const UNIT_WORDS: Record<workflowV2.WaitDuration["unit"], string> = {
  minutes: "minute",
  hours: "hour",
  days: "day",
};

/**
 * A short line for a rule-level or branch condition group. Given the trigger's field labels (and
 * the names of its ids), the line spells the conditions out in words, as the summary does; without
 * them it stays a count.
 */
export function summaryOfGroup(group: ConditionGroup, context?: SentenceContext): string {
  const count = group.items.length;
  if (count === 0) return "Always runs";
  if (context !== undefined) return conditionsWords(group, context);
  return `${count} ${count === 1 ? "condition" : "conditions"}, ${group.match === "all" ? "all" : "any"} must pass`;
}

/** The plain-words description of a rule's trigger, from the catalogue. */
export function describeTrigger(rule: RuleInput): string {
  return workflowV2.TRIGGERS[rule.trigger.type].describe(rule.trigger.config);
}

export function describeStep(step: Step): { title: string; detail: string } {
  if (step.kind === "action") {
    if (!isActionType(step.type)) return { title: "Choose an action", detail: "Pick what this step does" };
    const definition = workflowV2.ACTIONS[step.type];
    return { title: definition.label, detail: definition.describe(step.config) };
  }
  if (step.kind === "branch") return { title: "If", detail: summaryOfGroup(step.conditions) };
  const { amount, unit } = step.duration;
  return { title: "Wait", detail: `${amount} ${UNIT_WORDS[unit]}${amount === 1 ? "" : "s"}` };
}

function describeNode(rule: RuleInput, node: PlannedNode): { title: string; detail: string } {
  if (node.step !== null) return describeStep(node.step);
  if (node.kind === "trigger") return { title: "Trigger", detail: describeTrigger(rule) };
  return { title: "Conditions", detail: summaryOfGroup(rule.conditions) };
}

function selectionOf(node: PlannedNode): Selection {
  if (node.step !== null) return { kind: "step", ruleKey: node.ruleKey, stepId: node.step.id };
  return { kind: node.kind === "trigger" ? "trigger" : "conditions", ruleKey: node.ruleKey };
}

/** The selection a node stands for. */
export function selectionOfEntry(entry: NodeEntry): Selection {
  if (entry.stepId !== null) return { kind: "step", ruleKey: entry.ruleKey, stepId: entry.stepId };
  return { kind: entry.kind === "trigger" ? "trigger" : "conditions", ruleKey: entry.ruleKey };
}

// ─── Model → canvas ──────────────────────────────────────────────────

export function toCanvas(model: CanvasModel, problems: CanvasProblems = {}): CanvasGraph {
  const plan = planModel(model);
  const index = new Map<string, NodeEntry>();
  const nodes: CanvasNode[] = [];

  for (const node of plan.nodes) {
    const rule = model.rules[node.ruleIndex];
    if (rule === undefined) continue;
    const { title, detail } = describeNode(rule, node);
    index.set(node.id, { ruleKey: node.ruleKey, kind: node.kind, stepId: node.step?.id ?? null });
    nodes.push({
      id: node.id,
      type: node.kind,
      position: positionOf(rule, node),
      data: {
        selection: selectionOf(node),
        title,
        detail,
        problem: problemFor(problems, node.id),
        active: node.kind === "trigger" ? rule.isActive : undefined,
      },
    });
  }

  const edges: Edge[] = plan.edges.map((edge) => ({
    id: `${edge.source}>${edge.sourceHandle ?? ""}>${edge.target}`,
    source: edge.source,
    target: edge.target,
    sourceHandle: edge.sourceHandle ?? undefined,
  }));

  return { nodes, edges, index };
}

// ─── Canvas → model ──────────────────────────────────────────────────

/** The part of a React Flow node that `fromCanvas` reads. */
export type CanvasNodeLike = { id: string; position: { x: number; y: number } };
/** The part of a React Flow edge that `fromCanvas` reads. */
export type CanvasEdgeLike = { source: string; sourceHandle?: string | null; target: string };

function outKey(source: string, handle: string | null): string {
  return `${source}\u0000${handle ?? ""}`;
}

/**
 * Reads a drawn canvas back into a model. Positions come from the nodes. The step order and
 * each branch's arms come from the edges. Everything else (the configs, the conditions, the
 * trigger, each step's id) comes from `model`. A step no edge reaches is kept at the end of
 * its list, never dropped.
 */
export function fromCanvas(nodes: readonly CanvasNodeLike[], edges: readonly CanvasEdgeLike[], model: CanvasModel): CanvasModel {
  const plan = planModel(model);
  const positions = new Map(nodes.map((node) => [node.id, node.position] as const));

  // The first edge out of each (node, handle) pair. A pair with two edges is read by its first one.
  const following = new Map<string, string>();
  for (const edge of edges) {
    const key = outKey(edge.source, edge.sourceHandle ?? null);
    if (!following.has(key)) following.set(key, edge.target);
  }

  const rules = model.rules.map((rule, ruleIndex) => {
    const ruleKey = ruleKeyOf(rule, ruleIndex);
    const ruleNodes = plan.nodes.filter((node) => node.ruleIndex === ruleIndex);
    const originalOf = new Map<string, Step>();
    for (const node of ruleNodes) {
      if (node.step !== null && !originalOf.has(node.id)) originalOf.set(node.id, node.step);
    }

    const visited = new Set<string>();
    const armsOf = new Map<string, { then: string[]; else: string[] }>();

    // The node ids of one chain, from `start` through `handle`, following the edges.
    const readChain = (start: string, handle: string | null): string[] => {
      const ids: string[] = [];
      let cursor = following.get(outKey(start, handle));
      while (cursor !== undefined && !visited.has(cursor)) {
        const step = originalOf.get(cursor);
        if (step === undefined) break;
        visited.add(cursor);
        ids.push(cursor);
        if (step.kind === "branch") {
          armsOf.set(cursor, { then: readChain(cursor, "then"), else: readChain(cursor, "else") });
        }
        cursor = following.get(outKey(cursor, null));
      }
      return ids;
    };

    const rootIds = readChain(conditionsNodeId(ruleKey), null);

    // Rebuilds one list in the order the edges give. Steps no edge reached go at its end.
    const rebuild = (original: Step[], ids: string[]): Step[] => {
      const out: Step[] = [];
      for (const id of ids) {
        const step = originalOf.get(id);
        if (step === undefined) continue;
        if (step.kind === "branch") {
          const arms = armsOf.get(id);
          out.push({
            ...step,
            then: rebuild(step.then, arms?.then ?? []),
            else: rebuild(step.else, arms?.else ?? []),
          });
        } else {
          out.push(step);
        }
      }
      for (const step of original) {
        if (!visited.has(stepNodeId(ruleKey, step.id))) out.push(step);
      }
      return out;
    };

    const steps = rebuild(rule.steps, rootIds);

    const layout: RuleInput["layout"] = { ...rule.layout };
    for (const node of ruleNodes) {
      const position = positions.get(node.id);
      if (position === undefined) continue;
      const automatic = autoPosition(node);
      const stored = hasOwn(rule.layout, node.layoutKey);
      if (stored || position.x !== automatic.x || position.y !== automatic.y) {
        layout[node.layoutKey] = { x: position.x, y: position.y };
      }
    }

    return { ...rule, steps, layout };
  });

  return { rules };
}
