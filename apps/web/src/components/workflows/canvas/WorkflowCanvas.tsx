"use client";

import { useMemo, useReducer, useRef, useState, type KeyboardEvent } from "react";
import { Background, BackgroundVariant, Controls, MarkerType, ReactFlow, type Connection, type NodeChange } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { connectStep, type Anchor, type CanvasModel, type Selection } from "./model";
import { nodeTypes } from "./node-types";
import { OutlinePanel } from "./OutlinePanel";
import { SelectionPanel } from "./SelectionPanel";
import { fromCanvas, selectionOfEntry, toCanvas, type CanvasProblems, type NodeEntry } from "./serialize";

// The workflow canvas (spec 080, T050, R15). It draws the model as one flow per rule and
// edits it three ways: a drag writes a position, a connection moves a step (through
// `connectStep`), and the side panel edits the content. The outline does the same edits from
// the keyboard, so the canvas is never the only way to build a rule.
//
// The canvas is controlled: it draws `model` and reports every change through `onChange`.
// Positions are held while a node is dragged, and written when the drag ends.

export type WorkflowCanvasProps = {
  model: CanvasModel;
  onChange: (model: CanvasModel) => void;
  /** The workspace whose pickers the settings use. */
  workspaceId: string | undefined;
  /** The project a rule is scoped to, which a status or a custom field follows. */
  projectId?: string | null;
  readOnly?: boolean;
  /** Server problems, keyed by node id; a setting's problem is `<nodeId>#<field>`. */
  serverErrors?: CanvasProblems;
  /** The selection, when the parent holds it. Without it the canvas keeps its own. */
  selected?: Selection | null;
  onSelect?: (selection: Selection | null) => void;
  /** Steps that need an admin's approval, as `ruleKey:stepId` (spec 080, T104). They are marked on their nodes. */
  elevatedKeys?: ReadonlySet<string>;
};

const NO_PROBLEMS: CanvasProblems = {};
const NO_ELEVATED: ReadonlySet<string> = new Set();

const DEFAULT_EDGE_OPTIONS = {
  style: { stroke: "var(--color-accent)", strokeWidth: 2 },
  markerEnd: { type: MarkerType.ArrowClosed, color: "var(--color-accent)" },
};

const ARIA_LABELS = {
  "node.a11yDescription.default": "Press Enter to open this step's settings. Arrow keys move it.",
  "node.a11yDescription.keyboardDisabled": "Moving with the keyboard is turned off while the workflow is read-only.",
  "node.a11yDescription.ariaLiveMessage": ({ direction, x, y }: { direction: string; x: number; y: number }) =>
    `Moved the step ${direction}. New position: ${x}, ${y}.`,
  "edge.a11yDescription.default": "Connects two steps.",
  "controls.ariaLabel": "Canvas controls",
};

function isSelected(node: Selection, current: Selection | null): boolean {
  if (current === null || node.ruleKey !== current.ruleKey) return false;
  if (node.kind === "step") return current.kind === "step" && current.stepId === node.stepId;
  return current.kind === node.kind;
}

/** Where a connection leaves from: a trigger or conditions box (root), a step (next), or a branch arm. */
function anchorOf(entry: NodeEntry, handle: string | null): Anchor {
  if (entry.stepId === null) return { kind: "root" };
  if (entry.kind === "branch" && (handle === "then" || handle === "else")) {
    return { kind: "arm", stepId: entry.stepId, arm: handle };
  }
  return { kind: "next", stepId: entry.stepId };
}

export function WorkflowCanvas({
  model,
  onChange,
  workspaceId,
  projectId = null,
  readOnly = false,
  serverErrors = NO_PROBLEMS,
  selected,
  onSelect,
  elevatedKeys = NO_ELEVATED,
}: WorkflowCanvasProps) {
  const [ownSelection, setOwnSelection] = useState<Selection | null>(null);
  const [focusToken, setFocusToken] = useState(0);
  const [outlineOpen, setOutlineOpen] = useState(true);
  // Positions of nodes being dragged, written to the model when the drag ends.
  const dragged = useRef<Record<string, { x: number; y: number }>>({});
  const [, redraw] = useReducer((count: number) => count + 1, 0);

  const current = selected !== undefined ? selected : ownSelection;
  const graph = useMemo(() => toCanvas(model, serverErrors), [model, serverErrors]);

  const select = (next: Selection | null, options?: { focusPanel?: boolean }) => {
    setOwnSelection(next);
    if (options?.focusPanel === true) setFocusToken((token) => token + 1);
    onSelect?.(next);
  };

  const nodes = graph.nodes.map((node) => {
    const selection = node.data.selection;
    const elevated = selection.kind === "step" && elevatedKeys.has(`${selection.ruleKey}:${selection.stepId}`);
    return {
      ...node,
      data: elevated ? { ...node.data, elevated: true } : node.data,
      position: dragged.current[node.id] ?? node.position,
      selected: isSelected(selection, current),
    };
  });

  const commitDrag = () => {
    const moved = graph.nodes.map((node) => ({ id: node.id, position: dragged.current[node.id] ?? node.position }));
    dragged.current = {};
    onChange(fromCanvas(moved, graph.edges, model));
  };

  const onNodesChange = (changes: NodeChange[]) => {
    if (readOnly) return;
    let moved = false;
    let finished = false;
    for (const change of changes) {
      if (change.type !== "position" || change.position === undefined) continue;
      dragged.current[change.id] = change.position;
      moved = true;
      if (change.dragging === false) finished = true;
    }
    if (finished) commitDrag();
    else if (moved) redraw();
  };

  const onConnect = (connection: Connection) => {
    if (readOnly) return;
    const source = graph.index.get(connection.source);
    const target = graph.index.get(connection.target);
    if (source === undefined || target === undefined || target.stepId === null || source.ruleKey !== target.ruleKey) return;
    const next = connectStep(model, target.ruleKey, anchorOf(source, connection.sourceHandle ?? null), target.stepId);
    if (next !== model) onChange(next);
  };

  const onNodeClick = (_event: unknown, node: { id: string }) => {
    const entry = graph.index.get(node.id);
    if (entry !== undefined) select(selectionOfEntry(entry));
  };

  // A focused node opens its settings on Enter. The node's own id comes from the DOM attribute
  // React Flow sets, so the canvas needs no knowledge of the library's focus handling.
  const onCanvasKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Enter" || !(event.target instanceof Element)) return;
    const id = event.target.closest(".react-flow__node")?.getAttribute("data-id");
    const entry = id ? graph.index.get(id) : undefined;
    if (entry === undefined) return;
    event.preventDefault();
    select(selectionOfEntry(entry), { focusPanel: true });
  };

  return (
    <div className="flex h-full min-h-[600px] w-full overflow-hidden rounded-lg border border-border bg-bg">
      {outlineOpen && (
        <OutlinePanel
          model={model}
          onChange={onChange}
          selection={current}
          onSelect={select}
          readOnly={readOnly}
          problems={serverErrors}
        />
      )}

      <div className="relative min-w-0 flex-1" onKeyDown={onCanvasKeyDown}>
        <button
          type="button"
          onClick={() => setOutlineOpen((open) => !open)}
          aria-expanded={outlineOpen}
          className="absolute left-2 top-2 z-10 rounded-md border border-border bg-surface px-2 py-1 text-xs text-text-muted transition-colors hover:bg-surface-2 hover:text-text"
        >
          {outlineOpen ? "Hide outline" : "Show outline"}
        </button>
        <ReactFlow
          nodes={nodes}
          edges={graph.edges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onConnect={onConnect}
          onNodeClick={onNodeClick}
          onPaneClick={() => select(null)}
          nodesDraggable={!readOnly}
          nodesConnectable={!readOnly}
          nodesFocusable
          edgesFocusable
          elementsSelectable
          deleteKeyCode={null}
          fitView
          snapToGrid
          snapGrid={[16, 16]}
          defaultEdgeOptions={DEFAULT_EDGE_OPTIONS}
          ariaLabelConfig={ARIA_LABELS}
          proOptions={{ hideAttribution: true }}
          className="bg-bg"
        >
          <Background variant={BackgroundVariant.Dots} gap={20} size={1} color="var(--color-border)" />
          <Controls
            className="!rounded-lg !border-border !bg-surface !shadow-lg [&>button]:!border-border [&>button]:!bg-surface [&>button]:!text-text-muted [&>button:hover]:!bg-surface-2"
            position="bottom-left"
          />
        </ReactFlow>
      </div>

      <SelectionPanel
        model={model}
        selection={current}
        onChange={onChange}
        workspaceId={workspaceId}
        projectId={projectId}
        readOnly={readOnly}
        problems={serverErrors}
        focusToken={focusToken}
      />
    </div>
  );
}
