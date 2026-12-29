"use client";

/**
 * InstanceProcessView — multi-stage editor for an in-flight instance.
 *
 * Mirrors the trigger surface (DraftTriggerEditor): every stage rendered as a
 * card; editable for active/stale/blocked stages, read-only preview for
 * completed/skipped stages. ONE overall "Save" button persists working values
 * for all editable stages in one shot. Action buttons (Request, Review,
 * Reject, Cancel, Complete) live on the active stage card and consume the
 * saved values when fired.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { personName } from "../../../lib/person-name";
import { useRecordAttachmentEvent } from "../../../hooks/useAttachmentEvents";
import type { AttachmentEventPayload } from "../../forms/AttachmentInput";
import {
  CheckCircle2,
  Circle,
  Loader2,
  Lock,
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Save,
  RotateCcw,
  Printer,
} from "lucide-react";
import { useParams } from "next/navigation";
import type { FormFieldDef, FormLayoutBlock, StageActionDef } from "@axon/shared-types";
import { useForm } from "../../../hooks/useForms";
import { useWorkRights } from "../../../hooks/useWorkRights";
import { useToast } from "../../ui/Toast";
import { useMyCapabilities } from "../../../hooks/useCapabilities";
import { useAcceptPrefills } from "../../../hooks/useAcceptPrefills";
import { api, errorText } from "../../../lib/api-client";
import { RejectedBanner, type TransitionEntry } from "./RejectedBanner";
import { StageActionGroup } from "./StageActionGroup";
import { PrefillAcceptBanner } from "../draft/PrefillAcceptBanner";
import { StageSection } from "../draft/StageSection";
import { patchForDirtyStages } from "./working-values-patch";
import { useStageAutosave } from "./useStageAutosave";

type NodeDef = {
  ref: string;
  label: string;
  labelAr?: string | null;
  formId: string;
  nodeType?: "form" | "project_step" | "checklist";
  processTemplateId?: string | null;
  processChecklistId?: string | null;
  isTerminal?: boolean;
};

type NodeState = {
  ref: string;
  status: string;
  assigneeId?: string | null;
  assigneeRoleKey?: string | null;
  currentRevision: number;
  isNew?: boolean;
  workingValues?: Record<string, unknown>;
  prefills?: { values: Record<string, unknown>; byUserId: string; draftedAt: string; accepted: boolean };
  /** Set when the engine has spawned a project for a project_step node. */
  spawnedProjectId?: string | null;
  /** There is a project, and the person cannot open it: its id is left out (spec 086). */
  projectClosed?: true;
  /** Set when the engine has spawned a checklist run for a checklist node. */
  spawnedChecklistRunId?: string | null;
};

type CompletedEntry = { nodeRef: string; submissionId: string; submitterId: string; completedAt: string; revisionNumber: number };
type Submission = { submissionId: string; values: Record<string, unknown>; submitterName?: string };

type InstanceShape = {
  id: string;
  workspaceId: string;
  templateName: string;
  status: string;
  activeNodeRefs: string[];
  nodeStates: NodeState[];
  completedNodes: CompletedEntry[];
  nodes: NodeDef[];
  actions?: StageActionDef[];
  submissionsById?: Record<string, Submission>;
  masterRecordValues?: Record<string, unknown>;
  triggeredBy?: { id: string; name: string; email: string } | null;
  triggeredAt?: string;
  transitionLog?: TransitionEntry[];
};

type Props = {
  instance: InstanceShape;
  currentUserId: string;
};

const STATUS_BADGE: Record<string, string> = {
  active: "bg-info/10 text-info border-info/30",
  completed: "bg-success/10 text-success border-success/30",
  pending: "bg-surface-2 text-text-muted border-border",
  stale: "bg-warning/10 text-warning border-warning/30",
  blocked: "bg-danger/10 text-danger border-danger/30",
  skipped: "bg-text-muted/10 text-text-muted border-border",
  incomplete: "bg-warning/10 text-warning border-warning/30",
};

/**
 * True when every required field on the form has a non-empty value.
 * The "completed" status badge is suppressed until this holds.
 */
function isFullyFilled(
  fields: Array<{ key: string; required?: boolean; type?: string }>,
  values: Record<string, unknown>,
): boolean {
  for (const f of fields) {
    if (!f.required) continue;
    const v = values[f.key];
    if (v === undefined || v === null || v === "") return false;
    if (Array.isArray(v) && v.length === 0) return false;
    if (typeof v === "object" && !Array.isArray(v) && Object.keys(v as Record<string, unknown>).length === 0) return false;
  }
  return true;
}

function isInstanceEditable(instanceStatus: string): boolean {
  // Editable until the process reaches a terminal state. Completed and
  // skipped node *statuses* don't lock the stage on their own — only the
  // instance reaching COMPLETED / CANCELLED does. Stages can be amended
  // mid-flow until the user formally submits the process via the Complete
  // action.
  const s = instanceStatus.toUpperCase();
  return s === "ACTIVE" || s === "REJECTED";
}

export function InstanceProcessView({ instance, currentUserId }: Props) {
  const recordAttachmentEvent = useRecordAttachmentEvent(instance.id);

  // Seed local working values from each node's persisted workingValues + prefills.
  // For completed nodes that don't have workingValues (older instances), fall
  // back to the FormSubmission row keyed by completedEntry.submissionId.
  // The trigger node is special: its submissionId is the sentinel "trigger"
  // (no FormSubmission row exists) — its values live on the master record.
  const initialValues = useMemo(() => {
    const v: Record<string, Record<string, unknown>> = {};
    const masterValues = instance.masterRecordValues ?? {};
    for (const ns of instance.nodeStates ?? []) {
      const fromWV = ns.workingValues ?? {};
      const fromPrefills = ns.prefills?.values ?? {};
      let fromSubmission: Record<string, unknown> = {};
      if ((ns.status === "completed" || ns.status === "skipped") && Object.keys(fromWV).length === 0) {
        const ce = (instance.completedNodes ?? []).find((c) => c.nodeRef === ns.ref);
        if (ce?.submissionId === "trigger") {
          fromSubmission = masterValues;
        } else if (ce?.submissionId) {
          const sub = instance.submissionsById?.[ce.submissionId];
          if (sub) fromSubmission = sub.values ?? {};
        }
      }
      v[ns.ref] = { ...fromPrefills, ...fromSubmission, ...fromWV };
    }
    return v;
  }, [instance.nodeStates, instance.completedNodes, instance.submissionsById, instance.masterRecordValues]);

  const [values, setValues] = useState<Record<string, Record<string, unknown>>>(initialValues);
  const [dirtyStages, setDirtyStages] = useState<Set<string>>(new Set());
  const dirty = dirtyStages.size > 0;

  const valuesRef = useRef(values);
  valuesRef.current = values;
  const dirtyRef = useRef(dirtyStages);
  dirtyRef.current = dirtyStages;

  // When the server's stages change (a save, an action, a colleague), take them over and keep what
  // is typed but not saved in stages that are still open.
  useEffect(() => {
    const kept = new Set([...dirtyRef.current].filter((ref) =>
      (instance.nodeStates ?? []).some((s) => s.ref === ref && (s.status === "active" || s.status === "stale")),
    ));
    setValues((prev) => ({ ...initialValues, ...patchForDirtyStages(prev, kept) }));
    setDirtyStages(kept);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- initialValues follows nodeStates
  }, [initialValues]);

  const setFieldValue = (
    stageRef: string,
    fieldKey: string,
    v: unknown,
    pickedExtra?: Record<string, unknown>,
    fields?: Array<{ key: string; type?: string; cascadeRules?: Array<{ parentFieldKey: string; prefillFromExtra?: string }> }>,
  ) => {
    setValues((prev) => {
      const stage = { ...(prev[stageRef] ?? {}), [fieldKey]: v };
      // Apply prefill / clear cascades within the same stage.
      for (const f of fields ?? []) {
        const cs = f.cascadeRules;
        if (!cs?.length) continue;
        for (const c of cs) {
          if (c.parentFieldKey !== fieldKey) continue;
          const isPrefill = c.prefillFromExtra !== undefined;
          if (isPrefill) {
            const alias = c.prefillFromExtra ?? "";
            if (alias && pickedExtra && alias in pickedExtra) {
              stage[f.key] = pickedExtra[alias] as unknown;
            } else if (v === "" || v === null || v === undefined) {
              stage[f.key] = f.type === "multi_select" ? [] : "";
            }
          } else {
            stage[f.key] = f.type === "multi_select" ? [] : "";
          }
        }
      }
      return { ...prev, [stageRef]: stage };
    });
    setDirtyStages((prev) => {
      const next = new Set(prev);
      next.add(stageRef);
      return next;
    });
  };

  const { save, isSaving, hasSaved, error: saveError } = useStageAutosave(instance.id, values, dirtyStages, setDirtyStages);
  const { getScope } = useMyCapabilities(instance.workspaceId);
  // "own" reaches the person's own stages only; the API has the last word on "team".
  const actsForOthers = ["team", "workspace"].includes(getScope("act_on_process_stages"));

  const onReset = () => {
    setValues(initialValues);
    setDirtyStages(new Set());
  };

  const instanceName = (instance as unknown as { masterRecordName?: string | null }).masterRecordName;
  const triggeredAtLabel = instance.triggeredAt
    ? new Date(instance.triggeredAt).toLocaleDateString()
    : null;

  return (
    <>
      {/* Sticky save bar */}
      <div className="sticky top-0 z-10 bg-surface border-b border-border px-6 py-2">
        <div className="max-w-4xl mx-auto flex items-center gap-3">
          <div className="flex-1 min-w-0">
            <h1 className="text-sm font-semibold text-text truncate">
              {instanceName || instance.templateName}
              <span
                className={`ml-2 inline-block px-1.5 py-0.5 text-[10px] uppercase tracking-wider rounded ${
                  STATUS_BADGE[instance.status.toLowerCase()] ?? STATUS_BADGE.pending
                }`}
              >
                {instance.status}
              </span>
            </h1>
            {(instance.triggeredBy || triggeredAtLabel) && (
              <div className="text-[11px] text-text-muted truncate mt-0.5">
                {instance.triggeredBy && <>triggered by <span className="text-text">{personName(instance.triggeredBy)}</span></>}
                {instance.triggeredBy && triggeredAtLabel && " · "}
                {triggeredAtLabel}
                {instanceName && <span className="ml-2 opacity-70">({instance.templateName})</span>}
              </div>
            )}
          </div>
          <span className="text-[11px] text-text-muted" aria-live="polite">
            {isSaving ? "Saving…" : dirty ? "Not saved" : hasSaved ? "Saved" : ""}
          </span>
          {dirty && (
            <button
              type="button"
              onClick={onReset}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs border border-border rounded text-text-muted hover:text-text"
            >
              <RotateCcw size={12} /> Discard changes
            </button>
          )}
          <PrintA4Button instanceId={instance.id} />
          <button
            type="button"
            onClick={() => void save().catch(() => undefined)}
            disabled={!dirty || isSaving}
            className="inline-flex items-center gap-1 px-3 py-1.5 text-xs bg-accent text-white rounded hover:bg-accent-hover disabled:opacity-50"
          >
            {isSaving ? (
              <Loader2 size={12} className="animate-spin" />
            ) : (
              <Save size={12} />
            )}
            Save changes
          </button>
        </div>
        {saveError && (
          <div role="alert" className="max-w-4xl mx-auto text-[11px] text-danger mt-1">
            {saveError.message}
          </div>
        )}
      </div>

      <div className="max-w-4xl mx-auto px-6 py-4 space-y-3">
        {instance.status === "REJECTED" && (
          <RejectedBanner
            instanceId={instance.id}
            workspaceId={instance.workspaceId}
            transitionLog={instance.transitionLog ?? []}
            mayResume={instance.triggeredBy?.id === currentUserId}
          />
        )}
        {instance.nodes.map((node) => {
          const ns = instance.nodeStates.find((s) => s.ref === node.ref);
          if (!ns) return null;
          if (isInstanceEditable(instance.status)) {
            return (
              <EditableStage
                key={node.ref}
                instance={instance}
                node={node}
                nodeState={ns}
                currentUserId={currentUserId}
                values={values[node.ref] ?? {}}
                onFieldChange={(fk, v, extra, fields) => setFieldValue(node.ref, fk, v, extra, fields)}
                onAttachmentEvent={(fk, ev) => recordAttachmentEvent.mutate({
                  stageRef: node.ref,
                  fieldKey: fk,
                  action: ev.action,
                  file: {
                    fileId: ev.file.fileId,
                    fileName: ev.file.fileName,
                    mimeType: ev.file.mimeType,
                    size: ev.file.size,
                    dataUrl: ev.file.dataUrl,
                    storageUrl: ev.file.storageUrl,
                  },
                })}
                saveBeforeAction={save}
                mayAct={instance.status === "ACTIVE" && (ns.assigneeId === currentUserId || actsForOthers)}
              />
            );
          }
          return (
            <PreviewStage
              key={node.ref}
              instance={instance}
              node={node}
              nodeState={ns}
              previewValues={values[node.ref] ?? {}}
            />
          );
        })}
      </div>
    </>
  );
}

function StageHeader({
  node,
  nodeState,
  collapsed,
  onToggle,
  displayStatus,
}: {
  node: NodeDef;
  nodeState: NodeState;
  collapsed: boolean;
  onToggle: () => void;
  displayStatus?: string;
}) {
  const status = displayStatus ?? nodeState.status;
  return (
    <button
      type="button"
      onClick={onToggle}
      className="w-full flex items-center gap-2 px-4 py-3 text-left hover:bg-surface-2 transition-colors"
    >
      {collapsed ? (
        <ChevronRight size={14} className="text-text-muted" />
      ) : (
        <ChevronDown size={14} className="text-text-muted" />
      )}
      <StatusIcon status={status} />
      <div className="flex-1 min-w-0">
        <div className="flex items-baseline gap-2">
          <h2 className="text-sm font-semibold text-text">{node.label}</h2>
          {node.labelAr && (
            <span className="text-xs text-text-muted font-normal" dir="rtl" lang="ar">
              {node.labelAr}
            </span>
          )}
          {nodeState.isNew && (
            <span className="text-[9px] uppercase tracking-wider px-1.5 py-0.5 rounded bg-accent text-white font-bold">
              new
            </span>
          )}
        </div>
        <div className="flex items-center gap-2 text-[11px] text-text-muted mt-0.5">
          <span
            className={`px-1.5 py-0.5 text-[10px] uppercase tracking-wider rounded border ${
              STATUS_BADGE[status] ?? STATUS_BADGE.pending
            }`}
          >
            {status}
          </span>
          {node.isTerminal && (
            <span className="px-1 py-0.5 rounded bg-surface-2 text-[10px]">terminal</span>
          )}
        </div>
      </div>
    </button>
  );
}

function EditableStage({
  instance,
  node,
  nodeState,
  currentUserId,
  values,
  onFieldChange,
  onAttachmentEvent,
  saveBeforeAction,
  mayAct,
}: {
  instance: InstanceShape;
  node: NodeDef;
  nodeState: NodeState;
  currentUserId: string;
  values: Record<string, unknown>;
  onFieldChange: (
    fieldKey: string,
    value: unknown,
    pickedExtra?: Record<string, unknown>,
    fields?: Array<{ key: string; type?: string; cascadeRules?: Array<{ parentFieldKey: string; prefillFromExtra?: string }> }>,
  ) => void;
  onAttachmentEvent?: (fieldKey: string, event: AttachmentEventPayload) => void;
  saveBeforeAction: () => Promise<void>;
  mayAct: boolean;
}) {
  const isActive = nodeState.status === "active" || nodeState.status === "stale";
  const [refusedFields, setRefusedFields] = useState<Set<string>>(new Set());
  const isAlreadySubmitted = nodeState.status === "completed" || nodeState.status === "skipped";
  const [collapsed, setCollapsed] = useState(!isActive && !isAlreadySubmitted);
  const isFormNode = !node.nodeType || node.nodeType === "form";
  const { data: formData } = useForm(isFormNode ? node.formId : undefined);
  const { data: processTemplateData } = useQuery({
    queryKey: ["process-template-preview", node.processTemplateId ?? ""],
    queryFn: () =>
      api.get<{
        id: string;
        slaHours: number;
        project: { id: string; name: string; slug: string };
        ownerTeam: { id: string; name: string; color: string | null };
        responsibleUser: { id: string; name: string | null; email: string };
      }>(`/process-templates/${node.processTemplateId}`),
    enabled: node.nodeType === "project_step" && !!node.processTemplateId,
  });
  const { data: checklistData } = useQuery({
    queryKey: ["checklist-preview", node.processChecklistId ?? ""],
    queryFn: () =>
      api.get<{
        id: string;
        name: string;
        description: string | null;
        items: Array<{
          id: string;
          parentId: string | null;
          position: number;
          title: string;
          description: string | null;
          durationHours: number | null;
          assignee: { id: string; name: string | null; email: string } | null;
          outgoingDeps: { dependsOnId: string }[];
        }>;
      }>(`/process-checklists/${node.processChecklistId}`),
    enabled: node.nodeType === "checklist" && !!node.processChecklistId,
  });
  const acceptPrefillsMutation = useAcceptPrefills(instance.id);
  const prefills = nodeState.prefills;
  const prefillsLocked = !!prefills && !prefills.accepted;
  const isMine = nodeState.assigneeId === currentUserId;

  const fields = ((formData as any)?.fields ?? []) as FormFieldDef[];
  const filled = isFormNode
    ? formData
      ? isFullyFilled(fields as Array<{ key: string; required?: boolean }>, values)
      : true
    : true; // non-form nodes complete via their own engine path, not via field-fill.
  // Suppress "completed" badge until required fields are actually filled.
  const displayStatus = nodeState.status === "completed" && !filled ? "incomplete" : nodeState.status;
  const stageNode = {
    ref: node.ref,
    label: node.label,
    labelAr: node.labelAr ?? null,
    nodeType: node.nodeType,
    processTemplateId: node.processTemplateId ?? null,
    processChecklistId: node.processChecklistId ?? null,
    isTerminal: node.isTerminal,
    ownerResolver: null,
  };
  const formDef = formData
    ? {
        id: (formData as { id: string }).id,
        name: (formData as { name: string }).name,
        fields: fields as unknown as Array<Record<string, unknown>>,
        layout: (((formData as any).layout ?? []) as FormLayoutBlock[]) as unknown as Array<Record<string, unknown>>,
      }
    : undefined;
  // For non-form stages, formData is intentionally null and the StageSection
  // renders the project/checklist preview instead — so don't gate on formData.
  const showLoadingSpinner = isFormNode && !formData;

  return (
    <section className="border border-border rounded-lg bg-surface overflow-hidden">
      <StageHeader
        node={node}
        nodeState={nodeState}
        collapsed={collapsed}
        onToggle={() => setCollapsed((c) => !c)}
        displayStatus={displayStatus}
      />
      {!collapsed && (
        <div className="border-t border-border">
          {isAlreadySubmitted && !filled && (
            <div className="px-4 py-2 text-[11px] text-warning border-b border-border bg-warning/5">
              This stage was finished without all its required fields. You can still fill them in; what you type is saved.
            </div>
          )}
          {isAlreadySubmitted && filled && (
            <div className="px-4 py-2 text-[11px] text-text-muted border-b border-border bg-surface-2/40">
              This stage was already submitted (revision {nodeState.currentRevision}). Edits stay
              as draft revisions until the process is finalised — they do not re-trigger the engine.
            </div>
          )}
          {prefillsLocked && (
            <div className="px-4 py-3">
              <PrefillAcceptBanner
                triggerUserName={null}
                draftedAt={prefills!.draftedAt}
                onAccept={() => acceptPrefillsMutation.mutateAsync(node.ref)}
                pending={acceptPrefillsMutation.isPending}
              />
            </div>
          )}
          {!prefillsLocked && (
            <>
              {node.nodeType === "project_step" ? (
                <SpawnedProjectPanel
                  workspaceId={instance.workspaceId}
                  isClosed={nodeState.projectClosed === true}
                  spawnedProjectId={nodeState.spawnedProjectId ?? null}
                  templateProjectName={processTemplateData?.project.name}
                  currentUserId={currentUserId}
                />
              ) : node.nodeType === "checklist" ? (
                <SpawnedChecklistPanel
                  runId={nodeState.spawnedChecklistRunId ?? null}
                  templateName={checklistData?.name}
                  currentUserId={currentUserId}
                />
              ) : showLoadingSpinner ? (
                <div className="flex items-center gap-2 text-text-muted text-xs px-4 py-3">
                  <Loader2 size={12} className="animate-spin" /> Loading form…
                </div>
              ) : (
                <StageSection
                  node={stageNode}
                  form={formDef}
                  processTemplate={processTemplateData}
                  checklist={checklistData}
                  edgeLabel={isActive ? (isMine ? "Your turn" : "In progress") : nodeState.status}
                  isCollapsedByDefault={false}
                  hideHeader
                  values={values}
                  typingByField={new Map()}
                  onFieldChange={(fk, v, extra) => {
                    setRefusedFields((prev) => new Set([...prev].filter((key) => key !== fk)));
                    onFieldChange(fk, v, extra, fields as unknown as Array<{ key: string; type?: string; cascadeRules?: Array<{ parentFieldKey: string; prefillFromExtra?: string }> }>);
                  }}
                  onAttachmentEvent={onAttachmentEvent}
                  onFocusField={() => {}}
                  refusedFields={refusedFields}
                />
              )}
              {mayAct && nodeState.status === "active" && isFormNode && (
                <div className="px-4 py-3 border-t border-border bg-surface-2/30">
                  <p className="text-[10px] uppercase tracking-wider text-text-muted mb-2">Actions</p>
                  <StageActionGroup
                    instanceId={instance.id}
                    nodeRef={node.ref}
                    actions={instance.actions ?? []}
                    saveBeforeAction={saveBeforeAction}
                    onFieldsRefused={(keys) => setRefusedFields(new Set(keys))}
                  />
                  <p className="text-[10px] text-text-muted mt-2">
                    Your changes are saved before the action runs.
                  </p>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </section>
  );
}

function PreviewStage({
  instance,
  node,
  nodeState,
  previewValues,
}: {
  instance: InstanceShape;
  node: NodeDef;
  nodeState: NodeState;
  previewValues: Record<string, unknown>;
}) {
  const [collapsed, setCollapsed] = useState(true);
  const isFormNode = !node.nodeType || node.nodeType === "form";
  const { data: formData } = useForm(isFormNode ? node.formId : undefined);
  const { data: previewProcessTemplate } = useQuery({
    queryKey: ["process-template-preview", node.processTemplateId ?? ""],
    queryFn: () =>
      api.get<{
        id: string;
        slaHours: number;
        project: { id: string; name: string; slug: string };
        ownerTeam: { id: string; name: string; color: string | null };
        responsibleUser: { id: string; name: string | null; email: string };
      }>(`/process-templates/${node.processTemplateId}`),
    enabled: node.nodeType === "project_step" && !!node.processTemplateId,
  });
  const { data: previewChecklist } = useQuery({
    queryKey: ["checklist-preview", node.processChecklistId ?? ""],
    queryFn: () =>
      api.get<{
        id: string;
        name: string;
        description: string | null;
        items: Array<{
          id: string;
          parentId: string | null;
          position: number;
          title: string;
          description: string | null;
          durationHours: number | null;
          assignee: { id: string; name: string | null; email: string } | null;
          outgoingDeps: { dependsOnId: string }[];
        }>;
      }>(`/process-checklists/${node.processChecklistId}`),
    enabled: node.nodeType === "checklist" && !!node.processChecklistId,
  });
  const completedEntry = (instance.completedNodes ?? []).find((c) => c.nodeRef === node.ref);
  const fields = ((formData as any)?.fields ?? []) as FormFieldDef[];
  const filled = isFormNode
    ? formData
      ? isFullyFilled(fields as Array<{ key: string; required?: boolean }>, previewValues)
      : true
    : true;
  const displayStatus = nodeState.status === "completed" && !filled ? "incomplete" : nodeState.status;

  return (
    <section className="border border-border rounded-lg bg-surface overflow-hidden opacity-95">
      <StageHeader
        node={node}
        nodeState={nodeState}
        collapsed={collapsed}
        onToggle={() => setCollapsed((c) => !c)}
        displayStatus={displayStatus}
      />
      {!collapsed && (
        <div className="border-t border-border px-4 py-3 bg-surface-2/20">
          <div className="text-[11px] text-text-muted mb-3 inline-flex items-center gap-1">
            <Lock size={11} /> Read-only — process is {instance.status.toLowerCase()}.
          </div>
          {node.nodeType === "project_step" ? (
            <PreviewProjectStep pt={previewProcessTemplate} />
          ) : node.nodeType === "checklist" ? (
            <PreviewChecklistTree cl={previewChecklist} />
          ) : Object.keys(previewValues).length === 0 ? (
            <p className="text-xs text-text-muted italic">No values recorded for this stage.</p>
          ) : fields.length === 0 ? (
            <pre className="text-xs bg-bg border border-border rounded p-2 whitespace-pre-wrap">
              {JSON.stringify(previewValues, null, 2)}
            </pre>
          ) : (
            <dl className="grid grid-cols-1 md:grid-cols-2 gap-x-6 gap-y-2 text-xs">
              {fields.map((f) => {
                const v = previewValues[f.key];
                return (
                  <div key={f.key}>
                    <dt className="text-[10px] uppercase tracking-wider text-text-muted">
                      {f.label ?? f.key}
                    </dt>
                    <dd className="text-text break-words">{formatValue(v)}</dd>
                  </div>
                );
              })}
            </dl>
          )}
          {completedEntry && (
            <div className="text-[10px] text-text-muted mt-3">
              Completed {new Date(completedEntry.completedAt).toLocaleString()}
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function PrintA4Button({ instanceId }: { instanceId: string }) {
  const params = useParams<{ workspaceSlug: string }>();
  const slug = params?.workspaceSlug;
  if (!slug) return null;
  const href = `/${slug}/processes/instances/${instanceId}/print?autoprint=1`;
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener"
      title="A4 print of the form inputs (no spec / DAG)"
      className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs border border-border rounded text-text-muted hover:text-text"
    >
      <Printer size={12} /> Print A4
    </a>
  );
}

function StatusIcon({ status }: { status: string }) {
  if (status === "completed") return <CheckCircle2 size={16} className="text-success" />;
  if (status === "active" || status === "stale") return <Loader2 size={16} className="text-info" />;
  if (status === "incomplete") return <AlertTriangle size={16} className="text-warning" />;
  if (status === "blocked") return <AlertTriangle size={16} className="text-danger" />;
  if (status === "skipped") return <Lock size={16} className="text-text-muted" />;
  return <Circle size={16} className="text-text-muted" />;
}

function formatValue(v: unknown): string {
  if (v === null || v === undefined || v === "") return "—";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  return JSON.stringify(v);
}

// ─── Project / Checklist preview blocks (instance read-only view) ─────

function PreviewProjectStep({
  pt,
}: {
  pt?: {
    id: string;
    slaHours: number;
    project: { id: string; name: string; slug: string };
    ownerTeam: { id: string; name: string; color: string | null };
    responsibleUser: { id: string; name: string | null; email: string };
  };
}) {
  if (!pt) return <p className="text-xs text-text-muted italic">Project template not loaded yet.</p>;
  return (
    <div className="space-y-2 text-xs">
      <p className="text-text-muted">This stage spawned a project from this template:</p>
      <div className="px-3 py-2 rounded border border-border bg-bg">
        <div className="text-sm font-medium text-text">{pt.project.name}</div>
        <div className="flex flex-wrap items-center gap-3 mt-0.5 text-[11px] text-text-muted">
          <span
            className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px]"
            style={{
              backgroundColor: (pt.ownerTeam.color ?? "#7C6FF7") + "22",
              color: pt.ownerTeam.color ?? "#7C6FF7",
            }}
          >
            owner team: {pt.ownerTeam.name}
          </span>
          <span>responsible: {personName(pt.responsibleUser)}</span>
          <span>SLA {pt.slaHours}h</span>
        </div>
      </div>
    </div>
  );
}

function PreviewChecklistTree({
  cl,
}: {
  cl?: {
    id: string;
    name: string;
    items: Array<{
      id: string;
      parentId: string | null;
      position: number;
      title: string;
      durationHours: number | null;
      assignee: { id: string; name: string | null; email: string } | null;
      outgoingDeps: { dependsOnId: string }[];
    }>;
  };
}) {
  if (!cl) return <p className="text-xs text-text-muted italic">Checklist template not loaded yet.</p>;
  const byParent = new Map<string | null, typeof cl.items>();
  for (const it of cl.items) {
    const k = it.parentId ?? null;
    const arr = byParent.get(k) ?? [];
    arr.push(it);
    byParent.set(k, arr);
  }
  for (const arr of byParent.values()) arr.sort((a, b) => a.position - b.position);
  const titleById = new Map(cl.items.map((i) => [i.id, i.title]));
  const rendered: { it: (typeof cl.items)[number]; depth: number }[] = [];
  const walk = (parent: string | null, depth: number) => {
    for (const k of byParent.get(parent) ?? []) {
      rendered.push({ it: k, depth });
      walk(k.id, depth + 1);
    }
  };
  walk(null, 0);
  return (
    <div className="space-y-2 text-xs">
      <p className="text-text-muted">{cl.items.length} item{cl.items.length === 1 ? "" : "s"} in this checklist:</p>
      <div className="border border-border rounded bg-bg divide-y divide-border">
        {rendered.map(({ it, depth }) => (
          <div
            key={it.id}
            className="flex items-start gap-2 px-3 py-1.5"
            style={{ paddingLeft: 12 + depth * 18 }}
          >
            <div className="flex-1 min-w-0">
              <div className="text-sm text-text">{it.title}</div>
              <div className="flex flex-wrap items-center gap-2 mt-0.5 text-[10px] text-text-muted">
                {it.assignee && (
                  <span>assignee: <strong className="text-text">{personName(it.assignee)}</strong></span>
                )}
                {it.durationHours !== null && <span>duration: {it.durationHours}h</span>}
                {it.outgoingDeps.length > 0 && (
                  <span>after: {it.outgoingDeps.map((d) => titleById.get(d.dependsOnId) ?? "?").join(", ")}</span>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

// ─── Live "spawned" panels for active project_step / checklist stages ─

function SpawnedProjectPanel({
  workspaceId,
  isClosed,
  spawnedProjectId,
  templateProjectName,
  currentUserId,
}: {
  workspaceId: string;
  isClosed: boolean;
  spawnedProjectId: string | null;
  templateProjectName: string | undefined;
  currentUserId: string;
}) {
  const params = useParams<{ workspaceSlug: string }>();
  const slug = params?.workspaceSlug;
  const qc = useQueryClient();
  const rights = useWorkRights(workspaceId);

  const { data: project } = useQuery({
    queryKey: ["spawned-project-detail", spawnedProjectId ?? ""],
    queryFn: () =>
      api.get<{
        id: string;
        name: string;
        slug: string;
        description: string | null;
        status: string;
        processCompletedAt: string | null;
      }>(`/projects/${spawnedProjectId}`),
    enabled: !!spawnedProjectId,
    refetchInterval: 15000,
  });

  const { data: tasks } = useQuery({
    queryKey: ["spawned-project-tasks", spawnedProjectId ?? ""],
    queryFn: () =>
      api.get<Array<{
        id: string;
        title: string;
        status: string;
        priority: string;
        assigneeId: string | null;
        creatorId: string;
        parentTaskId: string | null;
        dueDate: string | null;
      }>>(`/projects/${spawnedProjectId}/tasks`),
    enabled: !!spawnedProjectId,
    refetchInterval: 15000,
  });

  const { toast } = useToast();
  const completeTaskMut = useMutation({
    mutationFn: (taskId: string) =>
      api.patch(`/tasks/${taskId}`, { status: "done" }),
    onError: (err) => toast("error", errorText(err, "The task could not be completed.")),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["spawned-project-tasks", spawnedProjectId ?? ""] });
      void qc.invalidateQueries({ queryKey: ["spawned-project-detail", spawnedProjectId ?? ""] });
    },
  });

  if (isClosed) {
    return (
      <p className="px-4 py-3 text-xs text-text-muted">
        The work of this stage is in a project you cannot open. If you need it, ask an admin of this workspace.
      </p>
    );
  }

  if (!spawnedProjectId) {
    return (
      <div className="px-4 py-3 text-xs text-warning bg-warning/5 border-l-2 border-warning">
        Project not yet spawned for this stage. The engine will create it when this stage activates;
        if you’re seeing this for a stage that has already activated, check the instance log.
      </div>
    );
  }

  const total = tasks?.length ?? 0;
  const TERMINAL = new Set(["done", "completed", "cancelled"]);
  const done = (tasks ?? []).filter((t) => TERMINAL.has((t.status ?? "").toLowerCase())).length;
  const pct = total === 0 ? 0 : Math.round((done / total) * 100);

  return (
    <div className="px-4 py-3 space-y-3">
      <div className="rounded border border-accent/30 bg-accent/5 p-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[10px] uppercase tracking-wider text-accent mb-0.5">
              Your work for this stage
            </div>
            <div className="text-sm font-semibold text-text truncate">
              {project?.name ?? templateProjectName ?? "Spawned project"}
            </div>
            <p className="text-[11px] text-text-muted mt-0.5">
              This stage completes automatically when every task in the project reaches a terminal status.
            </p>
          </div>
          {slug && project && (
            <a
              href={`/${slug}/projects/${project.slug}`}
              target="_blank"
              rel="noopener"
              className="shrink-0 inline-flex items-center gap-1 px-3 py-1.5 text-xs rounded bg-accent text-white hover:bg-accent-hover"
            >
              Open project →
            </a>
          )}
        </div>

        <div className="mt-3">
          <div className="flex items-center justify-between text-[10px] text-text-muted mb-1">
            <span>Tasks progress</span>
            <span className="tabular-nums">{done} / {total} ({pct}%)</span>
          </div>
          <div className="h-1.5 bg-surface-2 rounded overflow-hidden">
            <div
              className="h-full bg-accent transition-all"
              style={{ width: `${pct}%` }}
            />
          </div>
        </div>
      </div>

      {tasks && tasks.length > 0 && (
        <div className="border border-border rounded bg-bg overflow-hidden">
          <div className="px-3 py-2 border-b border-border bg-surface-2/40 text-[10px] uppercase tracking-wider text-text-muted">
            Tasks
          </div>
          <div className="divide-y divide-border">
            {tasks.map((t) => {
              const isDone = TERMINAL.has((t.status ?? "").toLowerCase());
              // The assigned user can complete their own task here. Unassigned
              // tasks are open to anyone working on the stage.
              const canComplete = rights.mayEditTask(t).allowed && !isDone && (t.assigneeId === currentUserId || t.assigneeId === null);
              const completing = completeTaskMut.isPending && completeTaskMut.variables === t.id;
              return (
                <div key={t.id} className="flex items-center gap-2 px-3 py-1.5 text-xs">
                  {isDone ? (
                    <CheckCircle2 size={12} className="text-success shrink-0" />
                  ) : (
                    <Circle size={12} className="text-text-muted shrink-0" />
                  )}
                  <span className={`flex-1 truncate ${isDone ? "line-through text-text-muted" : "text-text"}`}>
                    {t.title}
                  </span>
                  <span className="text-[10px] text-text-muted">{t.status}</span>
                  {canComplete && (
                    <button
                      type="button"
                      onClick={() => completeTaskMut.mutate(t.id)}
                      disabled={completing}
                      className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] rounded bg-success/10 text-success hover:bg-success/20 disabled:opacity-50"
                      title={t.assigneeId === currentUserId ? "Mark as done" : "Pick up and complete"}
                    >
                      {completing ? <Loader2 size={10} className="animate-spin" /> : <CheckCircle2 size={10} />}
                      Complete
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

function SpawnedChecklistPanel({
  runId,
  templateName,
  currentUserId,
}: {
  runId: string | null;
  templateName: string | undefined;
  currentUserId: string;
}) {
  const params = useParams<{ workspaceSlug: string }>();
  const slug = params?.workspaceSlug;
  const qc = useQueryClient();
  const { data: run } = useQuery({
    queryKey: ["spawned-checklist-run", runId ?? ""],
    queryFn: () =>
      api.get<{
        id: string;
        status: string;
        startedAt: string;
        completedAt: string | null;
        template: { id: string; name: string };
        items: Array<{
          id: string;
          itemId: string;
          status: string;
          dueAt: string | null;
          assigneeId: string | null;
          item: { title: string; parentId: string | null };
          assignee: { id: string; name: string | null; email: string } | null;
        }>;
      }>(`/process-checklist-runs/${runId}`),
    enabled: !!runId,
    refetchInterval: 15000,
  });

  const completeItemMut = useMutation({
    mutationFn: (runItemId: string) =>
      api.patch(`/process-checklist-run-items/${runItemId}/status`, { status: "completed" }),
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["spawned-checklist-run", runId ?? ""] });
    },
  });

  if (!runId) {
    return (
      <div className="px-4 py-3 text-xs text-warning bg-warning/5 border-l-2 border-warning">
        Checklist run not yet spawned. The engine will start it when this stage activates.
      </div>
    );
  }

  const total = run?.items.length ?? 0;
  const TERMINAL = new Set(["completed", "skipped"]);
  const done = (run?.items ?? []).filter((i) => TERMINAL.has(i.status)).length;
  const pct = total === 0 ? 0 : Math.round((done / total) * 100);

  return (
    <div className="px-4 py-3 space-y-3">
      <div className="rounded border border-accent/30 bg-accent/5 p-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="text-[10px] uppercase tracking-wider text-accent mb-0.5">
              Your work for this stage
            </div>
            <div className="text-sm font-semibold text-text truncate">
              {run?.template.name ?? templateName ?? "Spawned checklist run"}
            </div>
            <p className="text-[11px] text-text-muted mt-0.5">
              This stage completes automatically when every item is marked completed or skipped.
            </p>
          </div>
          {slug && run && (
            <a
              href={`/${slug}/process-checklist-runs/${run.id}`}
              target="_blank"
              rel="noopener"
              className="shrink-0 inline-flex items-center gap-1 px-3 py-1.5 text-xs rounded bg-accent text-white hover:bg-accent-hover"
            >
              Open checklist →
            </a>
          )}
        </div>

        <div className="mt-3">
          <div className="flex items-center justify-between text-[10px] text-text-muted mb-1">
            <span>Items progress</span>
            <span className="tabular-nums">{done} / {total} ({pct}%)</span>
          </div>
          <div className="h-1.5 bg-surface-2 rounded overflow-hidden">
            <div className="h-full bg-accent transition-all" style={{ width: `${pct}%` }} />
          </div>
        </div>
      </div>

      {run && run.items.length > 0 && (
        <div className="border border-border rounded bg-bg overflow-hidden">
          <div className="px-3 py-2 border-b border-border bg-surface-2/40 text-[10px] uppercase tracking-wider text-text-muted">
            Items
          </div>
          <div className="divide-y divide-border">
            {run.items.map((ri) => {
              const isDone = TERMINAL.has(ri.status);
              const isReady = ri.status === "ready" || ri.status === "in_progress";
              const isMine = ri.assigneeId === currentUserId || ri.assigneeId === null;
              const canComplete = !isDone && isReady && isMine;
              const completing = completeItemMut.isPending && completeItemMut.variables === ri.id;
              return (
                <div key={ri.id} className="flex items-center gap-2 px-3 py-1.5 text-xs">
                  {isDone ? (
                    <CheckCircle2 size={12} className="text-success shrink-0" />
                  ) : (
                    <Circle size={12} className="text-text-muted shrink-0" />
                  )}
                  <span className={`flex-1 truncate ${isDone ? "line-through text-text-muted" : "text-text"}`}>
                    {ri.item.title}
                  </span>
                  {ri.assignee && (
                    <span className="text-[10px] text-text-muted">
                      {personName(ri.assignee)}
                    </span>
                  )}
                  <span className="text-[10px] text-text-muted">{ri.status}</span>
                  {canComplete && (
                    <button
                      type="button"
                      onClick={() => completeItemMut.mutate(ri.id)}
                      disabled={completing}
                      className="inline-flex items-center gap-1 px-2 py-0.5 text-[10px] rounded bg-success/10 text-success hover:bg-success/20 disabled:opacity-50"
                    >
                      {completing ? <Loader2 size={10} className="animate-spin" /> : <CheckCircle2 size={10} />}
                      Complete
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
