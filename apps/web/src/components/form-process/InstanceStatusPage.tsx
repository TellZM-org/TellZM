"use client";

import { useState, useMemo } from "react";
import { useForms } from "../../hooks/useForms";
import { useMemberNames } from "../../hooks/useWorkspace";
import { ProcessDagViz } from "./ProcessDagViz";
import { ChevronDown, ChevronRight, Send, MessageSquare, User } from "lucide-react";
import { useAddProcessComment } from "../../hooks/useFormProcess";
import { useAttachmentEvents } from "../../hooks/useAttachmentEvents";
import { EntityCalendarLinker } from "../calendar/EntityCalendarLinker";
import { StoredLink } from "../ui/StoredLink";

// ─── Types ──────────────────────────────────────────────────

type NodeState = {
  ref: string;
  status: string;
  assigneeId?: string | null;
  assigneeFallback?: boolean;
  assigneeRoleKey?: string;
  blockedReason?: string;
  currentRevision: number;
  submissions: { submissionId: string; revisionNumber: number; submitterId: string; completedAt: string }[];
  activatedAt?: string;
  slaNotificationsSent?: number[];
};

type NodeDef = {
  ref: string;
  formId: string;
  label: string;
  labelAr?: string;
  ownerResolver: { type: string; roleKey?: string; userId?: string };
  joinBehaviour?: string;
  isTerminal?: boolean;
  slaHours?: number;
};

type EdgeDef = {
  fromRef: string;
  toRef: string;
  trigger: string;
  kind: string;
  condition?: unknown;
  invalidatesDownstream?: string[];
};

type Comment = {
  id: string;
  nodeRef?: string;
  authorName: string;
  content: unknown;
  createdAt: string;
};

type TransitionEntry = {
  fromRef: string;
  toRef: string;
  kind: string;
  trigger: string;
  firedAt: string;
  byUserId: string;
  comment?: string;
};

type SpawnedProject = {
  id: string;
  name: string;
  slug: string;
  color: string | null;
  icon: string | null;
  workspaceSlug: string;
  processTemplateName: string | null;
  createdAt: string;
};

type InstanceData = {
  id: string;
  templateId: string;
  templateName: string;
  workspaceId: string;
  masterRecordId: string;
  triggeredBy: { id: string; name: string; email: string };
  triggeredById?: string;
  triggeredAt: string;
  slaDeadline: string | null;
  status: string;
  activeNodeRefs: string[];
  nodeStates: NodeState[];
  completedNodes: unknown[];
  transitionLog: TransitionEntry[];
  nodes: NodeDef[];
  edges: EdgeDef[];
  // Feature 054: action buttons frozen at trigger time, fall back to template actions for older instances
  actions?: import("@axon/shared-types").StageActionDef[];
  comments: Comment[];
  completedAt: string | null;
  spawnedProjects?: SpawnedProject[];
};

type Props = {
  instance: InstanceData;
};

// ─── Main Component ─────────────────────────────────────────

export function InstanceStatusPage({ instance }: Props) {
  const [showTransitionLog, setShowTransitionLog] = useState(false);

  return (
    <div className="max-w-4xl mx-auto px-4 py-6 space-y-6">
      {/* ─── Sub-calendar memberships ───────────────────────── */}
      <div className="border border-border rounded-xl bg-surface px-5 py-3">
        <EntityCalendarLinker
          workspaceId={instance.workspaceId}
          entityType="PROCESS_INSTANCE"
          entityId={instance.id}
          canEdit
          compact
        />
      </div>

      {/* ─── DAG Visualisation ──────────────────────────────── */}
      <ProcessDagSection instance={instance} />

      {/* ─── Comments Thread ────────────────────────────────── */}
      <CommentsSection instanceId={instance.id} comments={instance.comments} />

      {/* ─── Attachment History ─────────────────────────────── */}
      <AttachmentHistorySection instanceId={instance.id} />

      {/* ─── Transition Log (collapsed) ─────────────────────── */}
      <div className="border border-border rounded-xl bg-surface overflow-hidden">
        <button
          type="button"
          onClick={() => setShowTransitionLog(!showTransitionLog)}
          className="w-full px-5 py-3 flex items-center justify-between text-sm font-medium text-text-muted hover:text-text"
        >
          <span>Transition Log ({instance.transitionLog.length})</span>
          {showTransitionLog ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        </button>
        {showTransitionLog && (
          <div className="px-5 pb-4 space-y-2">
            {instance.transitionLog.length === 0 && (
              <p className="text-xs text-text-muted">No transitions yet</p>
            )}
            {[...instance.transitionLog].reverse().map((t, i) => (
              <div key={i} className="flex items-start gap-2 text-xs">
                <div className={`mt-1 w-1.5 h-1.5 rounded-full shrink-0 ${
                  t.kind === "back" ? "bg-danger" : t.kind === "skip" ? "bg-text-muted" : "bg-accent"
                }`} />
                <div>
                  <span className="text-text">
                    {t.fromRef} → {t.toRef}
                  </span>
                  <span className={`ml-1.5 px-1 py-0.5 rounded text-[9px] font-medium ${
                    t.kind === "back" ? "bg-danger/10 text-danger" : t.kind === "skip" ? "bg-surface-2 text-text-muted" : "bg-accent/10 text-accent"
                  }`}>
                    {t.kind}
                  </span>
                  <span className="text-text-muted ml-2">{new Date(t.firedAt).toLocaleString()}</span>
                  {t.comment && <p className="text-text-muted mt-0.5 italic">&quot;{t.comment}&quot;</p>}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ─── DAG Visualisation Section ──────────────────────────────

/**
 * Wraps ProcessDagViz with the data lookups specific to a live instance:
 * - Builds a formId → name map from the workspace's published forms
 * - Derives the trigger node ref from edge topology (the node with no incoming
 *   forward/skip edges — the engine output doesn't carry triggerFormRef on the
 *   instance, only on the template)
 * - Projects nodeStates into the simpler runtime-state shape the viz consumes
 */
function ProcessDagSection({ instance }: { instance: InstanceData }) {
  const { data: forms } = useForms(instance.workspaceId);
  const names = useMemberNames(instance.workspaceId);
  const formsById = useMemo(() => {
    const m = new Map<string, { id: string; name: string }>();
    for (const f of (forms ?? []) as { id: string; name: string }[]) {
      m.set(f.id, { id: f.id, name: f.name });
    }
    return m;
  }, [forms]);

  const triggerNodeRef = useMemo(() => {
    const incoming = new Set<string>();
    for (const e of instance.edges) {
      if (e.kind === "forward" || e.kind === "skip") incoming.add(e.toRef);
    }
    const candidate = instance.nodes.find(n => !incoming.has(n.ref));
    return candidate?.ref ?? instance.nodes[0]?.ref ?? "";
  }, [instance.nodes, instance.edges]);

  const runtimeStates = useMemo(() => instance.nodeStates.map(ns => ({
    ref: ns.ref,
    status: ns.status as "pending" | "active" | "completed" | "skipped" | "stale" | "blocked",
  })), [instance.nodeStates]);

  return (
    <div className="border border-border rounded-xl bg-surface overflow-hidden">
      <div className="px-5 py-3 border-b border-border">
        <h2 className="text-sm font-medium text-text">Process flow</h2>
        <p className="text-[11px] text-text-muted mt-0.5">
          Live state overlay — drag to pan, scroll to zoom, click a node for details.
        </p>
      </div>
      <ProcessDagViz
        nodes={instance.nodes as any}
        edges={instance.edges as any}
        triggerNodeRef={triggerNodeRef}
        formsById={formsById}
        names={names}
        nodeStates={runtimeStates}
        height={520}
      />
    </div>
  );
}

// ─── Comments Section ───────────────────────────────────────

function CommentsSection({ instanceId, comments }: { instanceId: string; comments: Comment[] }) {
  const [newComment, setNewComment] = useState("");
  const addComment = useAddProcessComment(instanceId);

  const handleSubmit = async () => {
    if (!newComment.trim()) return;
    await addComment.mutateAsync({ content: { text: newComment } });
    setNewComment("");
  };

  return (
    <div className="border border-border rounded-xl bg-surface overflow-hidden">
      <div className="px-5 py-3 border-b border-border flex items-center gap-2">
        <MessageSquare size={14} className="text-text-muted" />
        <h2 className="text-sm font-medium text-text">Comments ({comments.length})</h2>
      </div>
      <div className="p-4 space-y-3 max-h-[400px] overflow-y-auto">
        {comments.length === 0 && (
          <p className="text-xs text-text-muted text-center py-4">No comments yet</p>
        )}
        {comments.map(c => (
          <div key={c.id} className="flex gap-2">
            <div className="w-6 h-6 rounded-full bg-accent/10 flex items-center justify-center shrink-0">
              <User size={12} className="text-accent" />
            </div>
            <div className="flex-1">
              <div className="flex items-baseline gap-2">
                <span className="text-xs font-medium text-text">{c.authorName ?? "User"}</span>
                <span className="text-[10px] text-text-muted">{new Date(c.createdAt).toLocaleString()}</span>
              </div>
              <p className="text-xs text-text mt-0.5">{typeof c.content === "string" ? c.content : (c.content as any)?.text ?? JSON.stringify(c.content)}</p>
            </div>
          </div>
        ))}
      </div>
      <div className="px-4 py-3 border-t border-border flex gap-2">
        <input
          type="text"
          value={newComment}
          onChange={e => setNewComment(e.target.value)}
          onKeyDown={e => e.key === "Enter" && handleSubmit()}
          placeholder="Add a comment..."
          className="flex-1 px-3 py-1.5 text-sm bg-bg border border-border rounded-lg text-text placeholder:text-text-muted focus:outline-none focus:border-accent"
        />
        <button
          type="button"
          onClick={handleSubmit}
          disabled={!newComment.trim() || addComment.isPending}
          className="px-3 py-1.5 bg-accent text-white text-sm rounded-lg hover:bg-accent-hover disabled:opacity-50"
        >
          <Send size={14} />
        </button>
      </div>
    </div>
  );
}

// ─── Attachment History (audit log) ──────────────────────────────

export function AttachmentHistorySection({ instanceId }: { instanceId: string }) {
  const [open, setOpen] = useState(false);
  const { data } = useAttachmentEvents(instanceId);
  const events = (data as Array<{
    id: string; stageRef: string; fieldKey: string; action: string;
    fileId: string; fileName: string; mimeType: string; size: number;
    dataUrl?: string | null; storageUrl?: string | null;
    byUserName?: string | null; createdAt: string;
  }> | undefined) ?? [];
  return (
    <div className="border border-border rounded-xl bg-surface overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="w-full px-5 py-3 flex items-center justify-between text-sm font-medium text-text-muted hover:text-text"
      >
        <span>Attachment history ({events.length})</span>
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
      </button>
      {open && (
        <div className="px-5 pb-4 space-y-1.5">
          {events.length === 0 && <p className="text-xs text-text-muted">No attachment events yet.</p>}
          {[...events].reverse().map((e) => {
            const href = e.dataUrl ?? e.storageUrl ?? null;
            const color = e.action === "added" ? "text-success" : e.action === "removed" ? "text-danger" : "text-info";
            return (
              <div key={e.id} className="flex items-start gap-2 text-xs">
                <div className={`mt-1 w-1.5 h-1.5 rounded-full shrink-0 ${
                  e.action === "added" ? "bg-success" : e.action === "removed" ? "bg-danger" : "bg-info"
                }`} />
                <div className="flex-1 min-w-0">
                  <div>
                    <span className={`font-medium ${color}`}>{e.action}</span>
                    <span className="text-text mx-1.5 break-all">
                      <StoredLink href={href} kind="attachment" className="hover:underline" textClassName="">
                        {e.fileName}
                      </StoredLink>
                    </span>
                    <span className="text-[10px] text-text-muted">({formatBytes(e.size)})</span>
                  </div>
                  <div className="text-[10px] text-text-muted">
                    on <code className="font-mono">{e.stageRef}</code>·<code className="font-mono">{e.fieldKey}</code>
                    {" · "}{e.byUserName ?? "system"}{" · "}
                    {new Date(e.createdAt).toLocaleString()}
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

function formatBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}
