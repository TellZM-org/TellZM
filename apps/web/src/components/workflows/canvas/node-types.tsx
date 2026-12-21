"use client";

import { memo, type ReactNode } from "react";
import { Handle, Position, type Node, type NodeProps, type NodeTypes } from "@xyflow/react";
import { Clock, Filter, GitBranch, Play, Zap } from "lucide-react";
import type { CanvasNodeData } from "./serialize";

// The five node kinds of the canvas (T050). The nodes only draw: selection comes from the
// canvas (a click, or Enter on a focused node) and editing from the side panel and the outline.

type Tone = "trigger" | "conditions" | "action" | "branch" | "wait";

const TONE_CLASSES: Record<Tone, { border: string; text: string; fill: string }> = {
  trigger: { border: "border-success/50", text: "text-success", fill: "bg-success/10" },
  conditions: { border: "border-warning/50", text: "text-warning", fill: "bg-warning/10" },
  action: { border: "border-accent/50", text: "text-accent", fill: "bg-accent/10" },
  branch: { border: "border-warning/50", text: "text-warning", fill: "bg-warning/10" },
  wait: { border: "border-text-muted/50", text: "text-text-muted", fill: "bg-surface-2" },
};

const HANDLE_CLASS = "!h-3 !w-3 !border-2 !border-surface";

function NodeFrame({
  data,
  selected,
  tone,
  icon,
  children,
}: {
  data: CanvasNodeData;
  selected: boolean;
  tone: Tone;
  icon: ReactNode;
  children?: ReactNode;
}) {
  const classes = TONE_CLASSES[tone];
  return (
    <div
      aria-label={`${data.title}: ${data.detail}`}
      className={`min-w-[200px] max-w-[260px] rounded-xl border-2 bg-surface px-4 py-3 shadow-lg transition-colors ${
        selected ? "border-accent" : classes.border
      } ${data.problem ? "ring-2 ring-danger" : ""}`}
    >
      <div className="mb-1 flex items-center gap-2">
        <div className={`flex h-7 w-7 items-center justify-center rounded-lg ${classes.fill} ${classes.text}`}>{icon}</div>
        <span className={`text-[10px] font-semibold uppercase tracking-wider ${classes.text}`}>{data.title}</span>
      </div>
      <div className="truncate text-sm text-text">{data.detail}</div>
      {data.elevated && (
        <p className="mt-1 inline-flex items-center gap-1 rounded bg-warning/15 px-1.5 py-0.5 text-[10px] font-medium text-warning">
          Needs admin approval
        </p>
      )}
      {data.problem && (
        <p role="alert" className="mt-1 text-xs text-danger">
          {data.problem}
        </p>
      )}
      {children}
    </div>
  );
}

export const TriggerNode = memo(function TriggerNode({ data, selected }: NodeProps<Node<CanvasNodeData, "trigger">>) {
  return (
    <NodeFrame data={data} selected={selected} tone="trigger" icon={<Zap size={16} />}>
      {data.active === false && <p className="mt-1 text-[10px] text-text-muted">Off</p>}
      <Handle type="source" position={Position.Bottom} className={`${HANDLE_CLASS} !bg-success`} />
    </NodeFrame>
  );
});

export const ConditionsNode = memo(function ConditionsNode({ data, selected }: NodeProps<Node<CanvasNodeData, "conditions">>) {
  return (
    <NodeFrame data={data} selected={selected} tone="conditions" icon={<Filter size={16} />}>
      <Handle type="target" position={Position.Top} className={`${HANDLE_CLASS} !bg-warning`} />
      <Handle type="source" position={Position.Bottom} className={`${HANDLE_CLASS} !bg-warning`} />
    </NodeFrame>
  );
});

export const ActionNode = memo(function ActionNode({ data, selected }: NodeProps<Node<CanvasNodeData, "action">>) {
  return (
    <NodeFrame data={data} selected={selected} tone="action" icon={<Play size={16} />}>
      <Handle type="target" position={Position.Top} className={`${HANDLE_CLASS} !bg-accent`} />
      <Handle type="source" position={Position.Bottom} className={`${HANDLE_CLASS} !bg-accent`} />
    </NodeFrame>
  );
});

/** A branch has a `then` handle (true), an `else` handle (false) and a default handle that goes on. */
export const BranchNode = memo(function BranchNode({ data, selected }: NodeProps<Node<CanvasNodeData, "branch">>) {
  return (
    <NodeFrame data={data} selected={selected} tone="branch" icon={<GitBranch size={16} />}>
      <Handle type="target" position={Position.Top} className={`${HANDLE_CLASS} !bg-warning`} />
      <Handle id="then" type="source" position={Position.Bottom} className={`${HANDLE_CLASS} !bg-success`} style={{ left: "25%" }} />
      <Handle id="else" type="source" position={Position.Bottom} className={`${HANDLE_CLASS} !bg-danger`} style={{ left: "75%" }} />
      <Handle type="source" position={Position.Bottom} className={`${HANDLE_CLASS} !bg-warning`} style={{ left: "50%" }} />
      <div className="mt-2 flex justify-between px-2 text-[9px] text-text-muted">
        <span className="text-success">True</span>
        <span className="text-danger">False</span>
      </div>
    </NodeFrame>
  );
});

export const WaitNode = memo(function WaitNode({ data, selected }: NodeProps<Node<CanvasNodeData, "wait">>) {
  return (
    <NodeFrame data={data} selected={selected} tone="wait" icon={<Clock size={16} />}>
      <Handle type="target" position={Position.Top} className={`${HANDLE_CLASS} !bg-text-muted`} />
      <Handle type="source" position={Position.Bottom} className={`${HANDLE_CLASS} !bg-text-muted`} />
    </NodeFrame>
  );
});

/** The node type of each kind. The node's type is its kind, so the registry is keyed by kind. */
export const nodeTypes = {
  trigger: TriggerNode,
  conditions: ConditionsNode,
  action: ActionNode,
  branch: BranchNode,
  wait: WaitNode,
} satisfies NodeTypes;
