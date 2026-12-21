"use client";

/**
 * Editor-mode node and edge components.
 *
 * Visually consistent with ProcessDagViz (read-only) — same stage colours, same
 * join badges, same edge stroke conventions — but with author affordances on top:
 * red outline + issue count when validation flags the element, accent ring when
 * selected, dashed accent ring when in back-edge mode (to highlight the click
 * targets the author can pick).
 */

import {
  Play, CheckCircle2, Circle, Shield, AlertTriangle, GitMerge, Hourglass, ArrowLeftCircle,
} from "lucide-react";
import {
  BaseEdge, EdgeLabelRenderer, getBezierPath,
  Handle, Position,
  type EdgeProps, type NodeProps,
} from "@xyflow/react";
import type { SpecNode } from "./FormProcessEditor";
import { ownerLabel } from "../owner-label";

// ─── Node ───────────────────────────────────────────────────

export type ProcessNodeData = {
  node: SpecNode;
  formName: string;
  stageType: "trigger" | "intermediate" | "terminal";
  incomingCount: number;
  issueCount: number;
  isSelected: boolean;
  /** True when this node is the back-edge tool's currently-picked source. */
  backEdgeSource: boolean;
  /** True when the back-edge tool is active — used to dial up affordance. */
  backEdgeMode: boolean;
  memberNames?: Record<string, string>;
};

const STAGE_STYLES: Record<ProcessNodeData["stageType"], { border: string; bg: string; chip: string; label: string; Icon: typeof Circle }> = {
  trigger:      { border: "border-accent/60",  bg: "bg-accent/5",  chip: "bg-accent/10 text-accent border-accent/30",   label: "Trigger",  Icon: Play },
  intermediate: { border: "border-border",     bg: "bg-surface-2", chip: "bg-surface-2 text-text-muted border-border",  label: "Stage",    Icon: Shield },
  terminal:     { border: "border-success/50", bg: "bg-success/5", chip: "bg-success/10 text-success border-success/30",label: "Terminal", Icon: CheckCircle2 },
};

export function ProcessNode({ data }: NodeProps) {
  const d = data as unknown as ProcessNodeData;
  const stage = STAGE_STYLES[d.stageType];
  const StageIcon = stage.Icon;

  const showJoinBadge = d.incomingCount > 1;
  const join = d.node.joinBehaviour ?? "wait_all";
  const joinLabel = join === "wait_all" ? "wait all" : join === "wait_any" ? "wait any" : "fire on first";

  // Layered ring system: error red wins, then selection accent, then back-edge mode hint.
  const ringClass = d.issueCount > 0
    ? "ring-2 ring-danger"
    : d.isSelected
      ? "ring-2 ring-accent"
      : d.backEdgeSource
        ? "ring-2 ring-warning"
        : d.backEdgeMode
          ? "ring-1 ring-accent/40 ring-dashed"
          : "";

  const tooltipParts: string[] = [];
  if (d.issueCount > 0) tooltipParts.push(`${d.issueCount} validation issue${d.issueCount > 1 ? "s" : ""} — see inspector`);
  if (d.backEdgeMode && !d.backEdgeSource) tooltipParts.push("Click to pick as back-edge source");
  if (d.backEdgeMode && d.backEdgeSource) tooltipParts.push("Source selected — click target node next");

  return (
    <div
      className={`relative w-[240px] min-h-[110px] rounded-lg border ${stage.border} ${stage.bg} ${ringClass} px-3 py-2 shadow-sm cursor-pointer`}
      title={tooltipParts.join(" · ") || undefined}
    >
      <Handle
        type="target"
        position={Position.Left}
        className="!w-3 !h-3 !bg-surface !border-2 !border-accent"
        aria-label="Connect from a previous stage"
      />
      <Handle
        type="source"
        position={Position.Right}
        className="!w-3 !h-3 !bg-surface !border-2 !border-accent"
        aria-label="Connect to the next stage"
      />

      <div className="flex items-center justify-between gap-2 mb-1">
        <span className={`inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded border ${stage.chip}`}>
          <StageIcon size={10} /> {stage.label}
        </span>
        <div className="flex items-center gap-1">
          {showJoinBadge && (
            <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded border bg-surface text-text-muted border-border" title={`Join: ${joinLabel} (${d.incomingCount} incoming)`}>
              <GitMerge size={10} /> {joinLabel}
            </span>
          )}
          {d.issueCount > 0 && (
            <span className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded border bg-danger/15 text-danger border-danger/40">
              <AlertTriangle size={10} /> {d.issueCount}
            </span>
          )}
        </div>
      </div>

      <div className="text-sm font-medium text-text leading-tight truncate" title={d.node.label}>
        {d.node.label || <em className="text-text-muted">(unnamed)</em>}
      </div>

      <div className="text-[11px] text-text-muted mt-1 space-y-0.5">
        <div className="truncate" title={ownerSummary(d.node, d.memberNames ?? {})}>
          owner: {ownerSummary(d.node, d.memberNames ?? {})}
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
    </div>
  );
}

function ownerSummary(n: SpecNode, names: Record<string, string>): string {
  return ownerLabel(n.ownerResolver, names);
}

// ─── Edge ───────────────────────────────────────────────────

export type ProcessEdgeData = {
  kind: "forward" | "back" | "skip";
  conditionLabel: string | null;
  issueCount: number;
  isSelected: boolean;
};

export function ProcessEdge(props: EdgeProps) {
  const d = (props.data ?? { kind: "forward", conditionLabel: null, issueCount: 0, isSelected: false }) as unknown as ProcessEdgeData;
  const [path, labelX, labelY] = getBezierPath({
    sourceX: props.sourceX, sourceY: props.sourceY,
    targetX: props.targetX, targetY: props.targetY,
    sourcePosition: props.sourcePosition, targetPosition: props.targetPosition,
  });

  const baseStroke = d.kind === "back" ? "var(--color-danger, #f87171)" : "var(--color-text-muted, #888884)";
  const strokeColor = d.issueCount > 0 ? "var(--color-danger, #f87171)" : d.isSelected ? "var(--color-accent, #7C6FF7)" : baseStroke;
  const strokeDasharray = d.kind === "forward" ? undefined : "6 4";
  const strokeWidth = d.isSelected || d.issueCount > 0 ? 2.4 : 1.6;

  return (
    <>
      <BaseEdge id={props.id} path={path} markerEnd={props.markerEnd}
        style={{ stroke: strokeColor, strokeWidth, strokeDasharray }} />
      <EdgeLabelRenderer>
        <div className="absolute pointer-events-none"
          style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}>
          <div className="flex items-center gap-1 max-w-[220px]">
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
              <span className="text-[10px] px-1.5 py-0.5 rounded bg-surface text-text border border-border whitespace-nowrap overflow-hidden text-ellipsis"
                title={d.conditionLabel}>
                {d.conditionLabel}
              </span>
            )}
            {d.issueCount > 0 && (
              <span className="inline-flex items-center gap-0.5 text-[10px] px-1 py-0.5 rounded bg-danger/15 text-danger border border-danger/40">
                <AlertTriangle size={9} /> {d.issueCount}
              </span>
            )}
          </div>
        </div>
      </EdgeLabelRenderer>
    </>
  );
}
