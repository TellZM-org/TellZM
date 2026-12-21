"use client";

/**
 * FormProcessEditor — drag-drop authoring for FormProcessTemplate DAGs.
 *
 * Built on top of the read-only ProcessDagViz visual primitives (same node and
 * edge components, same dagre layout) — extended with:
 *   - Sidebar palette of published Forms v2 forms (drag onto canvas → new node)
 *   - Click-drag between node handles → new forward edge
 *   - Back-edge mode: click source then target, with topology validation
 *   - Right-side inspectors for selected node / edge
 *   - Live dry-run validation on every change (debounced); errors painted on
 *     the offending node/edge with a red ring + tooltip
 *   - Save (PATCH /from-spec, dryRun: false) and Publish (POST /publish)
 *
 * What this is NOT:
 *   - There is no JSON-edit fallback. The editor is the only way to edit.
 *   - No template versioning, no draft-vs-published forking. Edit-in-place on
 *     drafts; published templates show "Clone & edit" upstream of this editor.
 *   - No real-time collaboration. Single editor at a time. The schema doesn't
 *     carry a version column today, so we can't optimistic-lock — call this
 *     out in the toolbar with a "last edited at" stamp.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ReactFlow, ReactFlowProvider, Background, Controls, BackgroundVariant,
  MarkerType, useNodesState, useEdgesState, useReactFlow,
  type Node as RfNode, type Edge as RfEdge, type Connection, type NodeMouseHandler, type EdgeMouseHandler,
  type OnConnect,
} from "@xyflow/react";
import dagre from "@dagrejs/dagre";
import {
  Save, Send, AlertTriangle, CheckCircle2, ArrowLeftCircle, Plus, Loader2, ArrowLeft,
} from "lucide-react";
import Link from "next/link";
import "@xyflow/react/dist/style.css";

import { useQueries } from "@tanstack/react-query";
import { useForms } from "../../../hooks/useForms";
import { useMemberNames } from "../../../hooks/useWorkspace";
import { useProcessTemplates } from "../../../hooks/useProcessTemplates";
import {
  useChecklistTemplates,
  checklistKeys,
  type ChecklistTemplateFull,
} from "../../../hooks/useProcessChecklists";
import { api } from "../../../lib/api-client";
import {
  useUpdateFormProcessTemplate,
  useValidateFormProcessTemplateSpec,
  usePublishFormProcessTemplate,
} from "../../../hooks/useFormProcess";
import { ProcessNode, ProcessEdge, type ProcessNodeData, type ProcessEdgeData } from "./editor-rendering";
import { reconcileTerminalMarkers } from "./terminal-markers";
import { EditorPalette } from "./EditorPalette";
import { NodeInspector } from "./NodeInspector";
import { EdgeInspector } from "./EdgeInspector";
import { ActionButtonPalette } from "./ActionButtonPalette";
import { ActionButtonCard } from "./ActionButtonCard";
import { ActionDropZone } from "./ActionDropZone";
import { NamePartsPicker, type StageOption } from "./NamePartsPicker";
import type { FormProcessActionType, NameTemplateConfig, StageActionDef } from "@axon/shared-types";
import { useCompanySlug } from "../../../hooks/useCompanySlug";

// ─── Types ──────────────────────────────────────────────────

export type SpecNode = {
  ref: string;
  /** "form" (default) — bound to a form.
   *  "project_step" — spawns a project from `processTemplateId`.
   *  "checklist"    — spawns a checklist run from `processChecklistId`. */
  nodeType?: "form" | "project_step" | "checklist";
  formId: string;
  /** Required when nodeType === "project_step". */
  processTemplateId?: string;
  /** Required when nodeType === "checklist". */
  processChecklistId?: string;
  label: string;
  labelAr?: string;
  ownerResolver:
    | { type: "user"; userId: string }
    | { type: "role"; roleKey: string }
    | { type: "field"; nodeRef: string; fieldKey: string }
    | { type: "submitter"; nodeRef: string };
  detailTableId?: string;
  joinBehaviour?: "wait_all" | "wait_any" | "fire_on_first";
  isTerminal?: boolean;
  slaHours?: number;
  onCompleteActions?: { type: string; config: Record<string, unknown> }[];
};

export type SpecEdge = {
  fromRef: string;
  toRef: string;
  trigger: "on_submit" | "on_approve" | "on_reject" | "on_field_value";
  kind: "forward" | "back" | "skip";
  condition?: { conditions: { field: string; operator: string; value: unknown }[]; logic?: string };
  invalidatesDownstream?: string[];
};

export type EditableTemplate = {
  id: string;
  workspaceId: string;
  name: string;
  nameAr?: string | null;
  description?: string | null;
  status: "DRAFT" | "PUBLISHED" | "ARCHIVED";
  triggerFormRef: string;
  masterTableId: string;
  slaHours: number;
  nameTemplate?: string | null;
  /** Structured per-template instance-naming config. Takes precedence over
   *  `nameTemplate` when set with a non-empty parts[]. */
  nameParts?: import("@axon/shared-types").NameTemplateConfig | null;
  slaPolicy?: unknown;
  nodes: SpecNode[];
  edges: SpecEdge[];
  actions?: import("@axon/shared-types").StageActionDef[];
  updatedAt: string;
};

type ValidationIssue = {
  path: string;
  code: string;
  message: string;
  severity: "error" | "warning";
};

type Props = {
  template: EditableTemplate;
  workspaceSlug: string;
};

// ─── Layout ─────────────────────────────────────────────────

const NODE_WIDTH = 240;
const NODE_HEIGHT = 110;

function autoLayout(nodes: SpecNode[], edges: SpecEdge[]): Map<string, { x: number; y: number }> {
  const g = new dagre.graphlib.Graph({ multigraph: true });
  g.setGraph({ rankdir: "LR", nodesep: 60, ranksep: 90, marginx: 20, marginy: 20 });
  g.setDefaultEdgeLabel(() => ({}));
  for (const n of nodes) g.setNode(n.ref, { width: NODE_WIDTH, height: NODE_HEIGHT });
  for (const e of edges) {
    if (e.kind === "back") continue;
    g.setEdge(e.fromRef, e.toRef, {}, `${e.fromRef}->${e.toRef}-${e.kind}`);
  }
  dagre.layout(g);
  const out = new Map<string, { x: number; y: number }>();
  for (const n of nodes) {
    const pos = g.node(n.ref);
    if (pos) out.set(n.ref, { x: pos.x - NODE_WIDTH / 2, y: pos.y - NODE_HEIGHT / 2 });
  }
  return out;
}

/** Topological "is A downstream of B?" check via forward + skip edges only.
 *  Used by the back-edge tool to reject an attempted back-edge whose source
 *  isn't reachable from the target via forward topology. */
function isDownstream(sourceRef: string, targetRef: string, edges: SpecEdge[]): boolean {
  const adj = new Map<string, string[]>();
  for (const e of edges) {
    if (e.kind === "back") continue;
    if (!adj.has(e.fromRef)) adj.set(e.fromRef, []);
    adj.get(e.fromRef)!.push(e.toRef);
  }
  const visited = new Set<string>();
  const stack = [targetRef];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur === sourceRef) return true;
    if (visited.has(cur)) continue;
    visited.add(cur);
    for (const next of adj.get(cur) ?? []) stack.push(next);
  }
  return false;
}

// ─── Slug generator for new node refs ───────────────────────

function generateNodeRef(label: string, existing: Set<string>): string {
  const base = label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "") || "stage";
  if (!existing.has(base)) return base;
  let i = 2;
  while (existing.has(`${base}_${i}`)) i++;
  return `${base}_${i}`;
}

// ─── Component ──────────────────────────────────────────────

const NODE_TYPES = { processNode: ProcessNode };
const EDGE_TYPES = { processEdge: ProcessEdge };

export function FormProcessEditor(props: Props) {
  const companySlug = useCompanySlug();
  return (
    <ReactFlowProvider>
      <FormProcessEditorInner {...props} />
    </ReactFlowProvider>
  );
}

function FormProcessEditorInner({ template, workspaceSlug }: Props) {
  const companySlug = useCompanySlug();
  // ── Spec state (the editor is a thin layer over this) ──────
  const [specNodes, setSpecNodes] = useState<SpecNode[]>(template.nodes);
  const [specEdges, setSpecEdges] = useState<SpecEdge[]>(template.edges);
  const [specActions, setSpecActions] = useState<StageActionDef[]>(template.actions ?? []);
  const [actionPickerType, setActionPickerType] = useState<FormProcessActionType | null>(null);
  const [triggerFormRef, setTriggerFormRef] = useState<string>(template.triggerFormRef);
  // Structured instance-naming config (feature: nameParts). When parts.length > 0,
  // the engine uses this; otherwise the legacy `nameTemplate` string applies.
  const [specNameParts, setSpecNameParts] = useState<NameTemplateConfig | null>(
    template.nameParts ?? null,
  );

  const [selectedNodeRef, setSelectedNodeRef] = useState<string | null>(null);
  const [selectedEdgeIdx, setSelectedEdgeIdx] = useState<number | null>(null);
  const [backEdgeMode, setBackEdgeMode] = useState(false);
  const [backEdgeSource, setBackEdgeSource] = useState<string | null>(null);

  const [isDirty, setIsDirty] = useState(false);

  // ── Forms palette ──────────────────────────────────────────
  const memberNames = useMemberNames(template.workspaceId);
  const { data: forms } = useForms(template.workspaceId);
  const formsList = useMemo(() => {
    return ((forms ?? []) as { id: string; name: string; status?: string }[])
      .filter(f => f.status === "published" || !f.status); // tolerate either shape
  }, [forms]);
  const formsById = useMemo(() => {
    const m = new Map<string, { id: string; name: string }>();
    for (const f of formsList) m.set(f.id, { id: f.id, name: f.name });
    return m;
  }, [formsList]);
  // Build a map of form id → field keys for the NamePartsPicker. The listForms
  // endpoint returns `fields: FormFieldDef[]` already; we just pull the key
  // strings out, dropping non-string / unkeyed entries defensively.
  const formFieldKeysById = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const f of (forms ?? []) as { id: string; fields?: unknown }[]) {
      const fields = Array.isArray(f.fields) ? f.fields : [];
      const keys = fields
        .map((x: unknown) => (x && typeof x === "object" && typeof (x as { key?: unknown }).key === "string"
          ? (x as { key: string }).key
          : ""))
        .filter(Boolean);
      m.set(f.id, keys);
    }
    return m;
  }, [forms]);

  // ── Process-template palette (for project_step nodes) ─────
  const { data: processTemplates } = useProcessTemplates(template.workspaceId);
  const processTemplatesList = useMemo(() => {
    return (processTemplates ?? [])
      .filter((pt) => !pt.archivedAt)
      .map((pt) => ({ id: pt.id, name: pt.project?.name ?? pt.id }));
  }, [processTemplates]);
  const processTemplatesById = useMemo(() => {
    const m = new Map<string, { id: string; name: string }>();
    for (const pt of processTemplatesList) m.set(pt.id, pt);
    return m;
  }, [processTemplatesList]);

  // ── Checklist palette (for checklist nodes) ───────────────
  const { data: checklistTemplates } = useChecklistTemplates(template.workspaceId);
  const checklistsList = useMemo(() => {
    return (checklistTemplates ?? [])
      .filter((c) => !c.archivedAt && c.isActive)
      .map((c) => ({ id: c.id, name: c.name }));
  }, [checklistTemplates]);
  const checklistsById = useMemo(() => {
    const m = new Map<string, { id: string; name: string }>();
    for (const c of checklistsList) m.set(c.id, c);
    return m;
  }, [checklistsList]);

  // ── Checklist items for nameParts picker ───────────────────
  // For every checklist node in the template, fetch the underlying
  // ProcessChecklistTemplate (which carries items[]). NamePartsPicker stores
  // each itemKey as ProcessChecklistItem.id — stable under renames.
  //
  // useChecklistTemplate is a single-id hook, and React Hooks can't loop, so
  // we use React Query's useQueries with one entry per distinct id.
  const checklistNodeIds = useMemo(() => {
    const ids = new Set<string>();
    for (const n of specNodes) {
      if (n.nodeType === "checklist" && n.processChecklistId) {
        ids.add(n.processChecklistId);
      }
    }
    return [...ids];
  }, [specNodes]);

  const checklistTemplateQueries = useQueries({
    queries: checklistNodeIds.map((id) => ({
      queryKey: checklistKeys.template(id),
      queryFn: () => api.get<ChecklistTemplateFull>(`/process-checklists/${id}`),
      enabled: !!id,
      staleTime: 60_000,
    })),
  });

  /** Flat list of every item across every checklist node, with the parent
   *  checklist template's name attached for picker-side disambiguation when
   *  multiple checklist nodes are present.
   *  Shape: { id, title, checklistName } where `id` is the value stored on
   *  the NamePart.itemKey and matches what the engine resolves against. */
  const checklistItemsForPicker = useMemo(() => {
    const out: { id: string; title: string; checklistName: string }[] = [];
    for (const q of checklistTemplateQueries) {
      const tpl = q.data;
      if (!tpl) continue;
      for (const item of tpl.items ?? []) {
        out.push({ id: item.id, title: item.title, checklistName: tpl.name });
      }
    }
    return out;
  }, [checklistTemplateQueries]);

  // ── Live validation (debounced) ────────────────────────────
  const validate = useValidateFormProcessTemplateSpec(template.id);
  const [issues, setIssues] = useState<ValidationIssue[]>([]);
  const validateTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (validateTimer.current) clearTimeout(validateTimer.current);
    validateTimer.current = setTimeout(() => {
      const spec = {
        name: template.name,
        triggerFormRef,
        masterTableId: template.masterTableId,
        slaHours: template.slaHours,
        nameTemplate: template.nameTemplate ?? undefined,
        nameParts: specNameParts,
        slaPolicy: template.slaPolicy ?? undefined,
        nodes: specNodes,
        edges: specEdges,
        actions: specActions,
      };
      validate.mutate(spec, {
        onSuccess: (res: any) => setIssues((res?.issues ?? []) as ValidationIssue[]),
        onError: () => { /* network error — leave previous issues until next pass */ },
      });
    }, 400);
    return () => { if (validateTimer.current) clearTimeout(validateTimer.current); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [specNodes, specEdges, specActions, specNameParts, triggerFormRef]);

  // Index issues by JSON path so the renderer can paint them on nodes/edges.
  const issuesByNode = useMemo(() => {
    const m = new Map<string, ValidationIssue[]>();
    for (const i of issues) {
      const match = i.path.match(/^nodes\/([^/]+)/);
      if (match) {
        const ref = match[1]!;
        if (!m.has(ref)) m.set(ref, []);
        m.get(ref)!.push(i);
      }
    }
    return m;
  }, [issues]);
  const issuesByEdge = useMemo(() => {
    const m = new Map<string, ValidationIssue[]>();
    for (const i of issues) {
      const match = i.path.match(/edges?\[(\d+)\]/) ?? i.path.match(/edges\/([^/]+)->([^/]+)/);
      if (match) {
        const key = match.length === 2 ? `idx:${match[1]}` : `${match[1]}->${match[2]}`;
        if (!m.has(key)) m.set(key, []);
        m.get(key)!.push(i);
      }
    }
    return m;
  }, [issues]);

  // ── ReactFlow nodes/edges (computed from spec) ─────────────
  const positionsByRef = useMemo(() => autoLayout(specNodes, specEdges), [specNodes, specEdges]);
  const positionOverrides = useRef<Map<string, { x: number; y: number }>>(new Map());

  const incomingCounts = useMemo(() => {
    const m = new Map<string, number>();
    for (const e of specEdges) {
      if (e.kind === "back") continue;
      m.set(e.toRef, (m.get(e.toRef) ?? 0) + 1);
    }
    return m;
  }, [specEdges]);

  const rfNodes = useMemo<RfNode<ProcessNodeData>[]>(() => {
    return specNodes.map(n => {
      const stageType = n.ref === triggerFormRef ? "trigger" : n.isTerminal ? "terminal" : "intermediate";
      const overridePos = positionOverrides.current.get(n.ref);
      const pos = overridePos ?? positionsByRef.get(n.ref) ?? { x: 0, y: 0 };
      const formName =
        n.nodeType === "checklist"
          ? checklistsById.get(n.processChecklistId ?? "")?.name ?? "(missing checklist)"
          : n.nodeType === "project_step"
            ? processTemplatesById.get(n.processTemplateId ?? "")?.name ?? "(missing process template)"
            : (formsById.get(n.formId)?.name ?? "(missing form)");
      return {
        id: n.ref,
        type: "processNode",
        position: pos,
        data: {
          node: n,
          formName,
          stageType,
          incomingCount: incomingCounts.get(n.ref) ?? 0,
          issueCount: issuesByNode.get(n.ref)?.length ?? 0,
          isSelected: selectedNodeRef === n.ref,
          backEdgeSource: backEdgeMode && backEdgeSource === n.ref,
          backEdgeMode,
          memberNames,
        },
        draggable: true,
        connectable: true,
        selectable: true,
      };
    });
  }, [specNodes, positionsByRef, formsById, processTemplatesById, checklistsById, incomingCounts, issuesByNode, selectedNodeRef, backEdgeMode, backEdgeSource, triggerFormRef, memberNames]);

  const rfEdges = useMemo<RfEdge<ProcessEdgeData>[]>(() => {
    return specEdges.map((e, i) => {
      const markerColor = e.kind === "back" ? "var(--color-danger, #f87171)" : "var(--color-text-muted, #888884)";
      const issuesForEdge = [
        ...(issuesByEdge.get(`idx:${i}`) ?? []),
        ...(issuesByEdge.get(`${e.fromRef}->${e.toRef}`) ?? []),
      ];
      return {
        id: `${e.fromRef}->${e.toRef}-${e.kind}-${i}`,
        source: e.fromRef,
        target: e.toRef,
        type: "processEdge",
        data: {
          kind: e.kind,
          conditionLabel: conditionToLabel(e.condition),
          issueCount: issuesForEdge.length,
          isSelected: selectedEdgeIdx === i,
        },
        markerEnd: { type: MarkerType.ArrowClosed, color: markerColor, width: 18, height: 18 },
        zIndex: e.kind === "back" ? 2 : 1,
      };
    });
  }, [specEdges, issuesByEdge, selectedEdgeIdx]);

  const [, , onRfNodesChange] = useNodesState(rfNodes);
  const [, , onRfEdgesChange] = useEdgesState(rfEdges);

  // ── Node + edge handlers ───────────────────────────────────

  const applyEdgesAndTerminals = useCallback((nextEdges: SpecEdge[]) => {
    setSpecEdges(nextEdges);
    setSpecNodes((prev) => reconcileTerminalMarkers(prev, nextEdges));
    setIsDirty(true);
  }, []);

  const onNodeClick: NodeMouseHandler = useCallback((_, node) => {
    if (backEdgeMode) {
      // Back-edge tool: first click sets source, second creates the edge.
      if (!backEdgeSource) {
        setBackEdgeSource(node.id);
        return;
      }
      const sourceRef = backEdgeSource;
      const targetRef = node.id;
      if (sourceRef === targetRef) {
        alert("Back edge can't loop a node to itself.");
        setBackEdgeSource(null);
        return;
      }
      // Topology rule: source must be downstream of target via forward edges,
      // i.e. target must be reachable from target's perspective forward into source.
      if (!isDownstream(sourceRef, targetRef, specEdges)) {
        alert(`Cannot create back-edge: '${sourceRef}' is not downstream of '${targetRef}' in the forward topology.`);
        setBackEdgeSource(null);
        return;
      }
      applyEdgesAndTerminals([...specEdges, {
        fromRef: sourceRef, toRef: targetRef, kind: "back", trigger: "on_reject",
      }]);
      setBackEdgeSource(null);
      setBackEdgeMode(false);
      return;
    }
    setSelectedNodeRef(node.id);
    setSelectedEdgeIdx(null);
  }, [backEdgeMode, backEdgeSource, specEdges, applyEdgesAndTerminals]);

  const onEdgeClick: EdgeMouseHandler = useCallback((_, edge) => {
    const idx = parseInt(edge.id.split("-").pop() ?? "0", 10);
    setSelectedEdgeIdx(Number.isNaN(idx) ? null : idx);
    setSelectedNodeRef(null);
  }, []);

  /** A forward edge without a condition, once per pair of stages. */
  const linkNodeToNext = useCallback((fromRef: string, toRef: string) => {
    if (specEdges.some((e) => e.fromRef === fromRef && e.toRef === toRef && (e.kind === "forward" || e.kind === "skip"))) return;
    applyEdgesAndTerminals([...specEdges, { fromRef, toRef, kind: "forward", trigger: "on_submit" }]);
  }, [applyEdgesAndTerminals, specEdges]);

  const onConnect: OnConnect = useCallback((conn: Connection) => {
    if (!conn.source || !conn.target) return;
    if (conn.source === conn.target) {
      alert("A stage cannot connect to itself.");
      return;
    }
    if (backEdgeMode) return; // back-edge mode uses click-source-then-target, not drag
    linkNodeToNext(conn.source, conn.target);
  }, [backEdgeMode, linkNodeToNext]);

  // ── Palette drag-drop → new node ───────────────────────────

  const reactFlow = useReactFlow();
  const onCanvasDrop = useCallback((evt: React.DragEvent<HTMLDivElement>) => {
    evt.preventDefault();
    const formId = evt.dataTransfer.getData("application/x-form-id");
    const formName = evt.dataTransfer.getData("application/x-form-name") || "New stage";
    const processTemplateId = evt.dataTransfer.getData("application/x-process-template-id");
    const processTemplateName = evt.dataTransfer.getData("application/x-process-template-name") || "Project step";
    const checklistId = evt.dataTransfer.getData("application/x-checklist-id");
    const checklistName = evt.dataTransfer.getData("application/x-checklist-name") || "Checklist";
    if (!formId && !processTemplateId && !checklistId) return;
    const isChecklist = !!checklistId;
    const isProjectStep = !!processTemplateId;
    const point = reactFlow.screenToFlowPosition({ x: evt.clientX, y: evt.clientY });
    setSpecNodes(prev => {
      const refs = new Set(prev.map(n => n.ref));
      const labelForRef = isChecklist ? checklistName : isProjectStep ? processTemplateName : formName;
      const ref = generateNodeRef(labelForRef, refs);
      const newNode: SpecNode = isChecklist
        ? {
            ref,
            nodeType: "checklist",
            formId: "",
            processChecklistId: checklistId,
            label: checklistName,
            ownerResolver: { type: "role", roleKey: "" },
          }
        : isProjectStep
          ? {
              ref,
              nodeType: "project_step",
              formId: "",
              processTemplateId,
              label: processTemplateName,
              ownerResolver: { type: "role", roleKey: "" },
            }
          : {
              ref,
              formId,
              label: formName,
              ownerResolver: { type: "role", roleKey: "" },
            };
      // Only form nodes can be triggers (they seed the master record).
      if (prev.length === 0 && !isProjectStep && !isChecklist) {
        setTriggerFormRef(ref);
      }
      // Pin the freshly-dropped node at the drop location so dagre doesn't relayout
      // it on the next render.
      positionOverrides.current.set(ref, { x: point.x - NODE_WIDTH / 2, y: point.y - NODE_HEIGHT / 2 });
      return [...prev, newNode];
    });
    setIsDirty(true);
  }, [reactFlow]);
  const onCanvasDragOver = useCallback((evt: React.DragEvent<HTMLDivElement>) => {
    evt.preventDefault();
    evt.dataTransfer.dropEffect = "copy";
  }, []);

  // ── Node + edge mutators (used by inspectors) ──────────────

  const updateNode = useCallback((ref: string, patch: Partial<SpecNode>) => {
    setSpecNodes(prev => prev.map(n => n.ref === ref ? { ...n, ...patch } : n));
    setIsDirty(true);
  }, []);

  const deleteNode = useCallback((ref: string) => {
    const referencingEdges = specEdges.filter(e => e.fromRef === ref || e.toRef === ref);
    if (referencingEdges.length > 0) {
      const ok = confirm(
        `'${ref}' is referenced by ${referencingEdges.length} edge(s):\n\n` +
        referencingEdges.map(e => `  ${e.fromRef} → ${e.toRef} [${e.kind}]`).join("\n") +
        `\n\nDeleting the node will also delete these edges. Continue?`,
      );
      if (!ok) return;
    }
    const nextEdges = specEdges.filter(e => e.fromRef !== ref && e.toRef !== ref);
    setSpecNodes(prev => reconcileTerminalMarkers(prev.filter(n => n.ref !== ref), nextEdges));
    setSpecEdges(nextEdges);
    setSelectedNodeRef(null);
    if (triggerFormRef === ref) setTriggerFormRef(""); // breaks validation on purpose
    setIsDirty(true);
  }, [specEdges, triggerFormRef]);

  const updateEdge = useCallback((idx: number, patch: Partial<SpecEdge>) => {
    setSpecEdges(prev => prev.map((e, i) => i === idx ? { ...e, ...patch } : e));
    setIsDirty(true);
  }, []);

  const deleteEdge = useCallback((idx: number) => {
    applyEdgesAndTerminals(specEdges.filter((_, i) => i !== idx));
    setSelectedEdgeIdx(null);
  }, [applyEdgesAndTerminals, specEdges]);

  const [saveError, setSaveError] = useState<string | null>(null);

  // ── Save + Publish ─────────────────────────────────────────

  const updateMutation = useUpdateFormProcessTemplate(template.id);
  const publishMutation = usePublishFormProcessTemplate(template.id);
  const errorIssues = issues.filter(i => i.severity === "error");
  const warningIssues = issues.filter(i => i.severity === "warning");

  /** True when the template is saved; otherwise the reason is in the toolbar. */
  const onSave = useCallback(async (): Promise<boolean> => {
    const nodes = reconcileTerminalMarkers(specNodes, specEdges);
    const spec = {
      triggerFormRef,
      nodes,
      edges: specEdges,
      actions: specActions,
      nameParts: specNameParts,
    };
    try {
      setSaveError(null);
      const result = await updateMutation.mutateAsync(spec) as
        | { updated: boolean; warnings: string[] }
        | { valid: boolean; issues: ValidationIssue[] };
      if ("valid" in result && result.valid === false) {
        const summary = result.issues
          .filter((i) => i.severity === "error")
          .map((i) => i.message)
          .slice(0, 5)
          .join(" ");
        setSaveError(
          summary || "This template has validation errors and was not saved. Fix the highlighted issues and try again.",
        );
        return false;
      }
      setSpecNodes(nodes);
      setIsDirty(false);
      return true;
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : String(err));
      return false;
    }
  }, [triggerFormRef, specNodes, specEdges, specActions, specNameParts, updateMutation]);

  const onPublish = useCallback(async () => {
    if (errorIssues.length > 0) {
      alert(`Cannot publish: ${errorIssues.length} validation error(s). Fix the highlighted nodes/edges first.`);
      return;
    }
    if (isDirty) {
      const ok = confirm("You have unsaved changes. Save before publishing?");
      if (!ok) return;
      if (!(await onSave())) return;
    }
    try {
      await publishMutation.mutateAsync();
    } catch (err) {
      alert("Publish failed: " + (err instanceof Error ? err.message : String(err)));
    }
  }, [errorIssues, isDirty, onSave, publishMutation]);

  // ── Render ─────────────────────────────────────────────────

  const selectedNode = specNodes.find(n => n.ref === selectedNodeRef) ?? null;
  const selectedEdge = selectedEdgeIdx !== null ? specEdges[selectedEdgeIdx] ?? null : null;

  return (
    <div className="h-full flex flex-col bg-bg">
      {/* Toolbar */}
      <div className="flex items-center justify-between gap-3 px-4 py-2 border-b border-border bg-surface shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <Link href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/processes/templates/${template.id}`} className="text-text-muted hover:text-text inline-flex items-center gap-1 text-sm">
            <ArrowLeft size={14} /> Back
          </Link>
          <div className="text-sm font-medium text-text truncate">{template.name}</div>
          <span className="text-[10px] px-1.5 py-0.5 rounded border border-border bg-surface-2 text-text-muted">
            {template.status}
          </span>
          {isDirty && <span className="text-[10px] text-warning">● unsaved</span>}
          {saveError && <span className="text-[10px] text-danger max-w-md truncate" title={saveError}>{saveError}</span>}
        </div>
        <div className="flex items-center gap-2">
          <ValidationSummary errors={errorIssues.length} warnings={warningIssues.length} loading={validate.isPending} />
          <button
            type="button"
            onClick={() => { setBackEdgeMode(m => !m); setBackEdgeSource(null); }}
            className={`text-xs px-2 py-1 rounded border ${backEdgeMode ? "border-danger bg-danger/10 text-danger" : "border-border text-text-muted hover:bg-surface-2"}`}
            title="Click two nodes (downstream → upstream) to draw a back edge"
          >
            <ArrowLeftCircle size={12} className="inline mr-1" />
            {backEdgeMode ? (backEdgeSource ? "Pick target…" : "Pick source…") : "Back edge"}
          </button>
          <button
            type="button"
            onClick={onSave}
            disabled={updateMutation.isPending || !isDirty}
            className="text-xs px-2.5 py-1 rounded border border-border bg-surface-2 hover:bg-surface text-text disabled:opacity-50 inline-flex items-center gap-1"
          >
            {updateMutation.isPending ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />}
            Save
          </button>
          <button
            type="button"
            onClick={onPublish}
            disabled={publishMutation.isPending || errorIssues.length > 0}
            className="text-xs px-2.5 py-1 rounded border border-accent bg-accent/10 text-accent hover:bg-accent/20 disabled:opacity-50 inline-flex items-center gap-1"
            title={errorIssues.length > 0 ? "Resolve all errors before publishing" : "Publish this template"}
          >
            {publishMutation.isPending ? <Loader2 size={12} className="animate-spin" /> : <Send size={12} />}
            Publish
          </button>
        </div>
      </div>

      <div className="flex-1 flex min-h-0">
        {/* Palette */}
        <EditorPalette forms={formsList} processTemplates={processTemplatesList} checklists={checklistsList} />

        {/* Canvas */}
        <div className="flex-1 relative" onDrop={onCanvasDrop} onDragOver={onCanvasDragOver}>
          <ReactFlow
            nodes={rfNodes}
            edges={rfEdges}
            nodeTypes={NODE_TYPES}
            edgeTypes={EDGE_TYPES}
            onNodesChange={onRfNodesChange}
            onEdgesChange={onRfEdgesChange}
            onNodeClick={onNodeClick}
            onEdgeClick={onEdgeClick}
            onConnect={onConnect}
            onNodeDragStop={(_, node) => {
              positionOverrides.current.set(node.id, node.position);
            }}
            fitView
            fitViewOptions={{ padding: 0.15 }}
            proOptions={{ hideAttribution: true }}
          >
            <Background variant={BackgroundVariant.Dots} gap={16} size={1} color="var(--color-border, #2E2E2E)" />
            <Controls showInteractive={false} />
          </ReactFlow>
          {specNodes.length === 0 && (
            <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
              <div className="text-center text-text-muted text-sm">
                <Plus size={28} className="mx-auto mb-2 opacity-40" />
                <p>Drag a form from the palette to start.</p>
                <p className="text-[11px] mt-1">First dropped form becomes the trigger.</p>
              </div>
            </div>
          )}
        </div>

        {/* Inspector */}
        <div className="w-[340px] border-l border-border bg-surface overflow-y-auto shrink-0">
          {selectedNode && (
            <NodeInspector
              node={selectedNode}
              issues={issuesByNode.get(selectedNode.ref) ?? []}
              isTriggerNode={selectedNode.ref === triggerFormRef}
              allNodes={specNodes}
              workspaceId={template.workspaceId}
              formsById={formsById}
              processTemplatesById={processTemplatesById}
              checklistsById={checklistsById}
              forwardTargetRefs={
                specEdges.filter(
                  (e) => e.fromRef === selectedNode.ref && (e.kind === "forward" || e.kind === "skip"),
                ).map((e) => e.toRef)
              }
              onLinkToNext={(toRef) => linkNodeToNext(selectedNode.ref, toRef)}
              onUpdate={(patch) => updateNode(selectedNode.ref, patch)}
              onMakeTrigger={() => { setTriggerFormRef(selectedNode.ref); setIsDirty(true); }}
              onDelete={() => deleteNode(selectedNode.ref)}
            />
          )}
          {!selectedNode && selectedEdge && selectedEdgeIdx !== null && (
            <EdgeInspector
              edge={selectedEdge}
              edgeIdx={selectedEdgeIdx}
              issues={[
                ...(issuesByEdge.get(`idx:${selectedEdgeIdx}`) ?? []),
                ...(issuesByEdge.get(`${selectedEdge.fromRef}->${selectedEdge.toRef}`) ?? []),
              ]}
              sourceNode={specNodes.find(n => n.ref === selectedEdge.fromRef) ?? null}
              allNodes={specNodes}
              onUpdate={(patch) => updateEdge(selectedEdgeIdx, patch)}
              onDelete={() => deleteEdge(selectedEdgeIdx)}
            />
          )}
          {!selectedNode && !selectedEdge && (
            <div className="p-4 text-xs text-text-muted space-y-4">
              <div>Select a node or edge to edit its properties.</div>

              {/* Instance name (nameParts) — structured per-template naming */}
              <InstanceNamePanel
                value={specNameParts}
                templateName={template.name}
                legacyNameTemplate={template.nameTemplate ?? null}
                triggerFormFieldKeys={
                  (() => {
                    const triggerNode = specNodes.find((n) => n.ref === triggerFormRef);
                    return triggerNode?.formId
                      ? (formFieldKeysById.get(triggerNode.formId) ?? [])
                      : [];
                  })()
                }
                stages={specNodes
                  .filter((n) => n.ref !== triggerFormRef && (n.nodeType ?? "form") === "form" && n.formId)
                  .map<StageOption>((n) => ({
                    id: n.ref,
                    label: n.label || n.ref,
                    fieldKeys: formFieldKeysById.get(n.formId) ?? [],
                  }))}
                checklistItems={checklistItemsForPicker}
                checklistNodeCount={checklistNodeIds.length}
                onChange={(next) => {
                  setSpecNameParts(next);
                  setIsDirty(true);
                }}
              />

              {/* Feature 054: stage action buttons */}
              <ActionButtonPalette
                onPick={(t) => {
                  setActionPickerType(t);
                }}
                disabled={specNodes.length === 0}
              />
              <div className="pt-1">
                <h4 className="text-[10px] uppercase tracking-wide text-text-muted mb-1.5">
                  Placed actions ({specActions.length})
                </h4>
                <ActionButtonCard
                  actions={specActions}
                  stages={specNodes.map((n) => ({ ref: n.ref, label: n.label }))}
                  onDelete={(id) => {
                    setSpecActions((prev) => prev.filter((a) => a.id !== id));
                    setIsDirty(true);
                  }}
                />
              </div>

              {issues.length > 0 && (
                <div className="mt-3 pt-3 border-t border-border">
                  <div className="text-[10px] uppercase tracking-wide text-text-muted mb-1.5">Issues</div>
                  <ul className="space-y-1.5">
                    {issues.slice(0, 12).map((i, idx) => (
                      <li key={idx} className={`text-[11px] flex items-start gap-1.5 ${i.severity === "error" ? "text-danger" : "text-warning"}`}>
                        {i.severity === "error" ? <AlertTriangle size={11} className="shrink-0 mt-px" /> : <AlertTriangle size={11} className="shrink-0 mt-px" />}
                        <span><span className="font-mono opacity-70">{i.path}</span> — {i.message}</span>
                      </li>
                    ))}
                    {issues.length > 12 && <li className="text-[10px] text-text-muted">…and {issues.length - 12} more</li>}
                  </ul>
                </div>
              )}
            </div>
          )}
        </div>
        <ActionDropZone
          open={actionPickerType !== null}
          actionType={actionPickerType}
          stages={specNodes.map((n) => ({ ref: n.ref, label: n.label }))}
          triggerStageRef={triggerFormRef}
          existingActions={specActions}
          onClose={() => setActionPickerType(null)}
          onSubmit={async (def) => {
            // Auto-create the underlying edge so engine traversal matches the
            // button placement (VAL-3 / VAL-4 require it). Skip if an edge of
            // the right kind already exists.
            if ((def.actionType === "request" || def.actionType === "review") && def.targetStageRef) {
              const wantedKind = def.actionType === "request" ? "forward" : "back";
              const exists = specEdges.some(
                (e) => e.fromRef === def.sourceStageRef && e.toRef === def.targetStageRef && e.kind === wantedKind,
              );
              if (!exists) {
                setSpecEdges((prev) => [
                  ...prev,
                  {
                    fromRef: def.sourceStageRef,
                    toRef: def.targetStageRef!,
                    kind: wantedKind as "forward" | "back",
                    trigger: def.actionType === "review" ? "on_reject" : "on_submit",
                  },
                ]);
              }
            }
            setSpecActions((prev) => [...prev, def]);
            setIsDirty(true);
          }}
        />
      </div>
    </div>
  );
}

/**
 * InstanceNamePanel — collapsible section in the right-side inspector that
 * houses the NamePartsPicker. Renders a note when the legacy `nameTemplate`
 * is set: the picker's structured config takes precedence, so the legacy
 * value is informational only until the user clears the picker.
 */
function InstanceNamePanel({
  value,
  templateName,
  legacyNameTemplate,
  triggerFormFieldKeys,
  stages,
  checklistItems,
  checklistNodeCount,
  onChange,
}: {
  value: NameTemplateConfig | null;
  templateName: string;
  legacyNameTemplate: string | null;
  triggerFormFieldKeys: string[];
  stages: StageOption[];
  checklistItems: { id: string; title: string; checklistName?: string }[];
  checklistNodeCount: number;
  onChange: (next: NameTemplateConfig | null) => void;
}) {
  const [open, setOpen] = useState<boolean>(!!value && Array.isArray(value.parts) && value.parts.length > 0);
  const isActive = !!value && (
    value.prependTemplateName === true ||
    (Array.isArray(value.parts) && value.parts.length > 0)
  );
  return (
    <div className="border border-border rounded bg-bg">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        className="w-full flex items-center justify-between gap-2 px-3 py-2 text-xs text-text hover:bg-surface-2"
      >
        <span className="inline-flex items-center gap-2">
          <span className="font-medium">Instance name</span>
          {isActive ? (
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-accent/15 text-accent">structured</span>
          ) : legacyNameTemplate ? (
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-surface-2 text-text-muted">legacy template</span>
          ) : (
            <span className="text-[10px] px-1.5 py-0.5 rounded bg-surface-2 text-text-muted">default</span>
          )}
        </span>
        <span className="text-text-muted">{open ? "−" : "+"}</span>
      </button>
      {open && (
        <div className="p-3 border-t border-border space-y-3">
          {legacyNameTemplate && (
            <div className="text-[10px] text-text-muted">
              {isActive ? (
                <>
                  Using structured name (below). Legacy template{" "}
                  <code className="bg-surface-2 px-1 py-0.5 rounded">{legacyNameTemplate}</code>{" "}
                  is ignored until the parts list is cleared.
                </>
              ) : (
                <>
                  Legacy template{" "}
                  <code className="bg-surface-2 px-1 py-0.5 rounded">{legacyNameTemplate}</code>{" "}
                  in use. Configure parts below to override.
                </>
              )}
            </div>
          )}
          <NamePartsPicker
            value={value}
            templateName={templateName}
            triggerFormFieldKeys={triggerFormFieldKeys}
            stages={stages}
            checklistItems={checklistItems}
            checklistNodeCount={checklistNodeCount}
            onChange={onChange}
          />
        </div>
      )}
    </div>
  );
}

function ValidationSummary({ errors, warnings, loading }: { errors: number; warnings: number; loading: boolean }) {
  if (loading) {
    return <span className="text-[11px] text-text-muted inline-flex items-center gap-1"><Loader2 size={11} className="animate-spin" /> validating…</span>;
  }
  if (errors === 0 && warnings === 0) {
    return <span className="text-[11px] text-success inline-flex items-center gap-1"><CheckCircle2 size={11} /> valid</span>;
  }
  return (
    <span className="text-[11px] inline-flex items-center gap-2">
      {errors > 0 && <span className="text-danger inline-flex items-center gap-1"><AlertTriangle size={11} /> {errors} error{errors > 1 ? "s" : ""}</span>}
      {warnings > 0 && <span className="text-warning inline-flex items-center gap-1"><AlertTriangle size={11} /> {warnings} warning{warnings > 1 ? "s" : ""}</span>}
    </span>
  );
}

function conditionToLabel(condition: SpecEdge["condition"]): string | null {
  if (!condition?.conditions || condition.conditions.length === 0) return null;
  const c = condition.conditions[0]!;
  const v = Array.isArray(c.value)
    ? `[${c.value.slice(0, 2).join(", ")}${c.value.length > 2 ? "…" : ""}]`
    : typeof c.value === "string" ? `"${c.value}"` : String(c.value);
  const more = condition.conditions.length - 1;
  return `${c.field} ${c.operator} ${v}${more > 0 ? ` +${more}` : ""}`;
}
