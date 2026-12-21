"use client";

/**
 * Read-only DAG visualizer for FormProcessTemplate.
 *
 * Used in two places:
 *   - Template detail page: just the structure (no state overlay)
 *   - Instance status page: nodes painted by their NodeState (active/completed/etc)
 *
 * Editing is intentionally out of scope. Layout is auto-computed by dagre so
 * authors don't have to position anything. ReactFlow handles pan/zoom/fit-view.
 */

import { useMemo } from "react";
import {
  ReactFlow,
  Background,
  Controls,
  MarkerType,
  BackgroundVariant,
  type Node as RfNode,
  type Edge as RfEdge,
  type EdgeProps,
  type NodeProps,
  BaseEdge,
  EdgeLabelRenderer,
  getBezierPath,
  Handle,
  Position,
} from "@xyflow/react";
import dagre from "@dagrejs/dagre";
import {
  Play, CheckCircle2, Circle, Clock, AlertTriangle, XCircle,
  Shield, ArrowLeftCircle, GitMerge, Hourglass,
} from "lucide-react";
import "@xyflow/react/dist/style.css";
import { ownerLabel, type OwnerResolver } from "./owner-label";

// ─── Types ──────────────────────────────────────────────────

type NodeDef = {
  ref: string;
  formId: string;
  label: string;
  labelAr?: string;
  ownerResolver: OwnerResolver;
  joinBehaviour?: "wait_all" | "wait_any" | "fire_on_first";
  isTerminal?: boolean;
  slaHours?: number;
  nodeType?: "form" | "project_step" | "checklist";
  processChecklistId?: string;
  processTemplateId?: string;
};

type EdgeCondition = {
  conditions: { field: string; operator: string; value: unknown }[];
  logic?: string;
};

type EdgeDef = {
  fromRef: string;
  toRef: string;
  trigger: string;
  kind: "forward" | "back" | "skip";
  condition?: EdgeCondition;
  invalidatesDownstream?: string[];
};

type NodeRuntimeState = {
  ref: string;
  status: "pending" | "active" | "completed" | "skipped" | "stale" | "blocked";
  assigneeName?: string | null;
};

type FormSummary = { id: string; name: string };

type Props = {
  nodes: NodeDef[];
  edges: EdgeDef[];
  triggerNodeRef: string;
  /** Form id → display name. Pass an empty map to fall back to "(missing form)". */
  formsById: Map<string, FormSummary>;
  checklistsById?: Map<string, FormSummary>;
  processTemplatesById?: Map<string, FormSummary>;
  /** Optional per-node state overlay. If omitted, all nodes render in their stage-type color. */
  nodeStates?: NodeRuntimeState[];
  /** Pixel height of the canvas container. Default 480. */
  height?: number;
  /** The workspace's people by id. */
  names: Record<string, string>;
};

// ─── Edge condition formatting ──────────────────────────────

function conditionLabel(condition: EdgeCondition | undefined): string | null {
  if (!condition?.conditions || condition.conditions.length === 0) return null;
  const parts = condition.conditions.slice(0, 2).map(c => {
    const value = Array.isArray(c.value)
      ? `[${c.value.slice(0, 2).join(", ")}${c.value.length > 2 ? "…" : ""}]`
      : typeof c.value === "string" ? `"${c.value}"` : String(c.value);
    return `${c.field} ${c.operator} ${value}`;
  });
  const more = condition.conditions.length - parts.length;
  let label = parts.join(` ${(condition.logic ?? "AND").toUpperCase()} `);
  if (more > 0) label += ` +${more}`;
  return label;
}

// ─── Layout (dagre) ─────────────────────────────────────────

const NODE_WIDTH = 240;
const NODE_HEIGHT = 110;

function layoutNodes(
  nodes: NodeDef[],
  edges: EdgeDef[],
): Map<string, { x: number; y: number }> {
  const g = new dagre.graphlib.Graph({ multigraph: true });
  g.setGraph({ rankdir: "LR", nodesep: 60, ranksep: 90, marginx: 20, marginy: 20 });
  g.setDefaultEdgeLabel(() => ({}));

  for (const n of nodes) {
    g.setNode(n.ref, { width: NODE_WIDTH, height: NODE_HEIGHT });
  }
  // Only forward + skip contribute to the rank order. Back-edges would invert
  // the layout if we let them — they're decoration, not topology.
  for (const e of edges) {
    if (e.kind === "back") continue;
    g.setEdge(e.fromRef, e.toRef, {}, `${e.fromRef}->${e.toRef}-${e.trigger}-${e.kind}`);
  }
  dagre.layout(g);

  const out = new Map<string, { x: number; y: number }>();
  for (const n of nodes) {
    const pos = g.node(n.ref);
    if (pos) {
      // dagre returns center coords; ReactFlow expects top-left
      out.set(n.ref, { x: pos.x - NODE_WIDTH / 2, y: pos.y - NODE_HEIGHT / 2 });
    } else {
      out.set(n.ref, { x: 0, y: 0 });
    }
  }
  return out;
}

// ─── Custom node ────────────────────────────────────────────

type ProcessNodeData = {
  node: NodeDef;
  formName: string;
  stageType: "trigger" | "intermediate" | "terminal";
  state?: NodeRuntimeState;
  incomingCount: number;
  names: Record<string, string>;
};

const STAGE_STYLES: Record<ProcessNodeData["stageType"], { border: string; bg: string; chip: string; label: string; Icon: typeof Circle }> = {
  trigger:      { border: "border-accent/60",  bg: "bg-accent/5",  chip: "bg-accent/10 text-accent border-accent/30",   label: "Trigger",      Icon: Play },
  intermediate: { border: "border-border",     bg: "bg-surface-2", chip: "bg-surface-2 text-text-muted border-border",  label: "Stage",        Icon: Shield },
  terminal:     { border: "border-success/50", bg: "bg-success/5", chip: "bg-success/10 text-success border-success/30",label: "Terminal",     Icon: CheckCircle2 },
};

const STATE_OVERLAY: Record<NonNullable<NodeRuntimeState["status"]>, { ring: string; chip: string; chipLabel: string; Icon: typeof Circle }> = {
  pending:   { ring: "",                      chip: "bg-surface-2 text-text-muted border-border",      chipLabel: "Pending",   Icon: Circle },
  active:    { ring: "ring-2 ring-accent",    chip: "bg-accent/15 text-accent border-accent/40",       chipLabel: "Active",    Icon: Clock },
  completed: { ring: "ring-2 ring-success/60", chip: "bg-success/15 text-success border-success/40",   chipLabel: "Completed", Icon: CheckCircle2 },
  skipped:   { ring: "ring-1 ring-border",    chip: "bg-surface-2 text-text-muted border-border border-dashed", chipLabel: "Skipped", Icon: Circle },
  stale:     { ring: "ring-2 ring-warning/60", chip: "bg-warning/15 text-warning border-warning/40",   chipLabel: "Needs revision", Icon: AlertTriangle },
  blocked:   { ring: "ring-2 ring-danger/70", chip: "bg-danger/15 text-danger border-danger/50",       chipLabel: "Blocked",   Icon: XCircle },
};

function ProcessNode({ data }: NodeProps) {
  const d = data as unknown as ProcessNodeData;
  const stage = STAGE_STYLES[d.stageType];
  const state = d.state ? STATE_OVERLAY[d.state.status] : null;
  const StageIcon = stage.Icon;

  // Join badge appears on any node with >1 incoming edge — makes parallel-merge
  // points obvious at a glance, which is one of the acceptance bullets.
  const showJoinBadge = d.incomingCount > 1;
  const join = d.node.joinBehaviour ?? "wait_all";
  const joinLabel = join === "wait_all" ? "wait all" : join === "wait_any" ? "wait any" : "fire on first";

  return (
    <div
      className={`relative w-[240px] min-h-[110px] rounded-lg border ${stage.border} ${stage.bg} ${state?.ring ?? ""} px-3 py-2 shadow-sm`}
    >
      {/* Handles for ReactFlow's edge anchoring. Hidden visually. */}
      <Handle type="target" position={Position.Left} style={{ visibility: "hidden" }} />
      <Handle type="source" position={Position.Right} style={{ visibility: "hidden" }} />

      <div className="flex items-center justify-between gap-2 mb-1">
        <span className={`inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded border ${stage.chip}`}>
          <StageIcon size={10} /> {stage.label}
        </span>
        {showJoinBadge && (
          <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded border bg-surface text-text-muted border-border" title={`Join: ${joinLabel} (${d.incomingCount} incoming)`}>
            <GitMerge size={10} /> {joinLabel}
          </span>
        )}
      </div>

      <div className="text-sm font-medium text-text leading-tight truncate" title={d.node.label}>
        {d.node.label}
      </div>

      <div className="text-[11px] text-text-muted mt-1 space-y-0.5">
        <div className="truncate" title={ownerLabel(d.node.ownerResolver, d.names)}>
          owner: {ownerLabel(d.node.ownerResolver, d.names)}
        </div>
        {d.node.nodeType === "project_step" ? (
          <div className="truncate text-accent/80" title={d.node.processTemplateId ?? ""}>
            project step → {d.formName}
          </div>
        ) : d.node.nodeType === "checklist" ? (
          <div className="truncate text-accent/80" title={d.node.processChecklistId ?? ""}>
            checklist: {d.formName}
          </div>
        ) : (
          <div className="truncate" title={d.formName}>
            form: {d.formName}
          </div>
        )}
        {d.node.slaHours && (
          <div className="text-text-muted/80 inline-flex items-center gap-1">
            <Hourglass size={9} /> stage SLA {d.node.slaHours}h
          </div>
        )}
      </div>

      {state && (
        <div className="absolute -top-2 right-2">
          <span className={`inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded border ${state.chip}`}>
            <state.Icon size={10} /> {state.chipLabel}
            {d.state?.assigneeName && d.state.status === "active" ? ` · ${d.state.assigneeName}` : ""}
          </span>
        </div>
      )}
    </div>
  );
}

// ─── Custom edges ───────────────────────────────────────────

type ProcessEdgeData = {
  kind: "forward" | "back" | "skip";
  conditionLabel: string | null;
};

function ProcessEdge(props: EdgeProps) {
  const d = (props.data ?? { kind: "forward", conditionLabel: null }) as unknown as ProcessEdgeData;
  const [path, labelX, labelY] = getBezierPath({
    sourceX: props.sourceX, sourceY: props.sourceY,
    targetX: props.targetX, targetY: props.targetY,
    sourcePosition: props.sourcePosition, targetPosition: props.targetPosition,
  });

  // Stroke styles per spec: forward solid, skip dashed muted, back dashed red with icon
  const strokeColor = d.kind === "back" ? "var(--color-danger, #f87171)"
    : d.kind === "skip" ? "var(--color-text-muted, #888884)"
      : "var(--color-text-muted, #888884)";
  const strokeDasharray = d.kind === "forward" ? undefined : "6 4";
  const strokeWidth = 1.6;

  return (
    <>
      <BaseEdge
        id={props.id}
        path={path}
        markerEnd={props.markerEnd}
        style={{ stroke: strokeColor, strokeWidth, strokeDasharray }}
      />
      <EdgeLabelRenderer>
        <div
          className="absolute pointer-events-none"
          style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
        >
          <div className="flex items-center gap-1 max-w-[200px]">
            {d.kind === "back" && (
              <span className="inline-flex items-center gap-0.5 text-[10px] px-1 py-0.5 rounded bg-danger/10 text-danger border border-danger/30">
                <ArrowLeftCircle size={10} /> back
              </span>
            )}
            {d.kind === "skip" && (
              <span className="inline-flex items-center gap-0.5 text-[10px] px-1 py-0.5 rounded bg-surface-2 text-text-muted border border-border border-dashed">
                skip
              </span>
            )}
            {d.conditionLabel && (
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-surface text-text border border-border whitespace-nowrap overflow-hidden text-ellipsis" title={d.conditionLabel}>
                {d.conditionLabel}
              </span>
            )}
          </div>
        </div>
      </EdgeLabelRenderer>
    </>
  );
}

// ─── Main component ─────────────────────────────────────────

const NODE_TYPES = { processNode: ProcessNode };
const EDGE_TYPES = { processEdge: ProcessEdge };

export function ProcessDagViz({
  nodes,
  edges,
  triggerNodeRef,
  formsById,
  checklistsById,
  processTemplatesById,
  nodeStates,
  height = 480,
  names,
}: Props) {
  const positions = useMemo(() => layoutNodes(nodes, edges), [nodes, edges]);
  const incomingCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const e of edges) {
      if (e.kind === "back") continue;
      counts.set(e.toRef, (counts.get(e.toRef) ?? 0) + 1);
    }
    return counts;
  }, [edges]);

  const stateByRef = useMemo(() => {
    const m = new Map<string, NodeRuntimeState>();
    for (const s of nodeStates ?? []) m.set(s.ref, s);
    return m;
  }, [nodeStates]);

  const rfNodes = useMemo<RfNode<ProcessNodeData>[]>(() => {
    return nodes.map(n => {
      const stageType: ProcessNodeData["stageType"] =
        n.ref === triggerNodeRef ? "trigger"
          : n.isTerminal ? "terminal"
            : "intermediate";
      const pos = positions.get(n.ref) ?? { x: 0, y: 0 };
      const formName =
        n.nodeType === "checklist"
          ? checklistsById?.get(n.processChecklistId ?? "")?.name ?? "(missing checklist)"
          : n.nodeType === "project_step"
            ? processTemplatesById?.get(n.processTemplateId ?? "")?.name ?? "(missing process template)"
            : formsById.get(n.formId)?.name ?? "(missing form)";
      return {
        id: n.ref,
        type: "processNode",
        position: pos,
        data: {
          node: n,
          formName,
          stageType,
          state: stateByRef.get(n.ref),
          incomingCount: incomingCounts.get(n.ref) ?? 0,
          names,
        },
        // Read-only: explicit over implicit so future devs don't accidentally turn editing on.
        draggable: false,
        connectable: false,
        selectable: true,
      };
    });
  }, [nodes, positions, formsById, checklistsById, processTemplatesById, stateByRef, incomingCounts, triggerNodeRef, names]);

  const rfEdges = useMemo<RfEdge<ProcessEdgeData>[]>(() => {
    return edges.map((e, i) => {
      const markerColor = e.kind === "back" ? "var(--color-danger, #f87171)" : "var(--color-text-muted, #888884)";
      return {
        id: `${e.fromRef}->${e.toRef}-${e.trigger}-${e.kind}-${i}`,
        source: e.fromRef,
        target: e.toRef,
        type: "processEdge",
        data: { kind: e.kind, conditionLabel: conditionLabel(e.condition) },
        markerEnd: { type: MarkerType.ArrowClosed, color: markerColor, width: 18, height: 18 },
        // Render back edges on top so the icon doesn't get hidden behind forward arrows
        zIndex: e.kind === "back" ? 2 : 1,
      };
    });
  }, [edges]);

  return (
    <div className="border border-border rounded-lg overflow-hidden bg-bg flex flex-col" style={{ height }}>
      <div className="flex-1 min-h-0">
        <ReactFlow
          nodes={rfNodes}
          edges={rfEdges}
          nodeTypes={NODE_TYPES}
          edgeTypes={EDGE_TYPES}
          fitView
          fitViewOptions={{ padding: 0.15 }}
          // Read-only: turn off every interaction that mutates state.
          nodesDraggable={false}
          nodesConnectable={false}
          edgesReconnectable={false}
          elementsSelectable
          proOptions={{ hideAttribution: true }}
        >
          <Background variant={BackgroundVariant.Dots} gap={16} size={1} color="var(--color-border, #2E2E2E)" />
          <Controls showInteractive={false} />
        </ReactFlow>
      </div>
      <ProcessDagLegend />
    </div>
  );
}

// ─── Legend ─────────────────────────────────────────────────

/** Legend sits below the canvas so it never covers nodes in the top-right. */
export function ProcessDagLegend() {
  return (
    <div
      data-testid="process-dag-legend"
      className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border bg-surface/95 px-3 py-2 text-[10px] text-text-muted"
    >
      <div className="flex items-center gap-1.5">
        <span className="w-3 h-3 rounded border border-accent/60 bg-accent/10" /> trigger
      </div>
      <div className="flex items-center gap-1.5">
        <span className="w-3 h-3 rounded border border-border bg-surface-2" /> stage
      </div>
      <div className="flex items-center gap-1.5">
        <span className="w-3 h-3 rounded border border-success/50 bg-success/10" /> terminal
      </div>
      <div className="flex items-center gap-1.5">
        <svg width="20" height="6" aria-hidden><line x1="0" y1="3" x2="20" y2="3" stroke="currentColor" strokeWidth="1.5" /></svg>
        forward
      </div>
      <div className="flex items-center gap-1.5">
        <svg width="20" height="6" aria-hidden><line x1="0" y1="3" x2="20" y2="3" stroke="currentColor" strokeWidth="1.5" strokeDasharray="3 2" /></svg>
        skip
      </div>
      <div className="flex items-center gap-1.5">
        <svg width="20" height="6" aria-hidden><line x1="0" y1="3" x2="20" y2="3" stroke="var(--color-danger, #f87171)" strokeWidth="1.5" strokeDasharray="3 2" /></svg>
        back
      </div>
    </div>
  );
}
