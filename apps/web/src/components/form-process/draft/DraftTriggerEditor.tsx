"use client";

/**
 * DraftTriggerEditor — top-level draft surface.
 *
 * Phase 4 (US2): values + dirty-count + presence + typing state come from the
 * useTriggerDraft hook. The component is now mostly a layout shell that
 * delegates field-level state to the hook so socket-driven updates from co-
 * editors land directly in the rendered values.
 */

import { useMemo, useState } from "react";
import type { DraftPayload } from "@axon/shared-types";
import { StageSection } from "./StageSection";
import { ParallelGroup } from "./ParallelGroup";
import { DraftStatusBar } from "./DraftStatusBar";
import { RevisionHistoryPanel } from "./RevisionHistoryPanel";
import { SaveAsDraftTemplateModal } from "./SaveAsDraftTemplateModal";
import { TransferToTemplateModal } from "./TransferToTemplateModal";
import { DraftTemplatePicker } from "./DraftTemplatePicker";
import "./typing-indicator.css";

type StageNode = {
  ref: string;
  label: string;
  labelAr?: string | null;
  formId: string;
  ownerResolver?: { type: string; roleKey?: string } | null;
  joinBehaviour?: "wait_all" | "wait_any";
  isTerminal?: boolean;
};

type Edge = {
  fromRef: string;
  toRef: string;
  kind: "forward" | "skip" | "back";
  trigger: string;
  condition?: { conditions: Array<{ field: string; operator: string; value: unknown }>; logic?: string };
};

type FormDef = {
  id: string;
  name: string;
  fields: Array<Record<string, unknown>>;
  layout: Array<Record<string, unknown>>;
};

type ProcessTemplatePreview = {
  id: string;
  slaHours: number;
  project: { id: string; name: string; slug: string };
  ownerTeam: { id: string; name: string; color: string | null };
  responsibleUser: { id: string; name: string | null; email: string };
};

type ChecklistPreview = {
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
};

type CoEditor = { id: string; name: string | null; lastSeenAt: number };

type Props = {
  workspaceId: string;
  templateId: string;
  templateName: string;
  templateNameAr?: string | null;
  triggerFormRef: string;
  nodes: StageNode[];
  edges: Edge[];
  formsByRef: Map<string, FormDef>;
  processTemplatesByRef?: Map<string, ProcessTemplatePreview>;
  checklistsByRef?: Map<string, ChecklistPreview>;
  initialDraft: DraftPayload | null;
  values: Record<string, Record<string, unknown>>;
  dirtyCount: number;
  coEditors: CoEditor[];
  typingByField: Map<string, { name: string | null }>;
  onFieldChange: (
    stageRef: string,
    fieldKey: string,
    value: unknown,
    pickedExtra?: Record<string, unknown>,
    fields?: Array<{ key: string; type?: string; cascadeRules?: Array<{ parentFieldKey: string; prefillFromExtra?: string }> }>,
  ) => void;
  onFocusField: (stageRef: string | null, fieldKey: string | null) => void;
  onManualSave: () => Promise<void>;
  onSubmit: () => Promise<void>;
  onDiscard?: () => Promise<void>;
  saving: boolean;
  submitting: boolean;
  triggerRefusedFields?: Set<string>;
};

export function DraftTriggerEditor({
  workspaceId,
  templateId,
  templateName,
  templateNameAr,
  triggerFormRef,
  nodes,
  edges,
  formsByRef,
  processTemplatesByRef,
  checklistsByRef,
  initialDraft,
  values,
  dirtyCount,
  coEditors,
  typingByField,
  onFieldChange,
  onFocusField,
  onManualSave,
  onSubmit,
  onDiscard,
  saving,
  submitting,
  triggerRefusedFields,
}: Props) {
  const [historyOpen, setHistoryOpen] = useState(false);
  const [saveAsTemplateOpen, setSaveAsTemplateOpen] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);

  // Visual grouping for the immediate fan-out of the trigger node.
  const parallelGroups = useMemo(() => {
    const fanout = edges.filter((e) => e.fromRef === triggerFormRef && e.kind === "forward").map((e) => e.toRef);
    return fanout.length >= 2 ? new Set(fanout) : new Set<string>();
  }, [edges, triggerFormRef]);

  // Conditional/skip-edge targets render collapsed by default.
  const conditionallyVisible = useMemo(() => {
    const conditional = new Set<string>();
    for (const e of edges) {
      if (e.kind === "skip" || (e.kind === "forward" && e.condition)) {
        conditional.add(e.toRef);
      }
    }
    return conditional;
  }, [edges]);

  const renderedRefs = new Set<string>();
  const sectionsOutput: React.ReactNode[] = [];

  // Trigger first.
  const triggerNode = nodes.find((n) => n.ref === triggerFormRef);
  if (triggerNode) {
    sectionsOutput.push(
      <StageSection
        key={triggerNode.ref}
        node={triggerNode}
        form={formsByRef.get(triggerNode.ref)}
        processTemplate={processTemplatesByRef?.get(triggerNode.ref)}
        checklist={checklistsByRef?.get(triggerNode.ref)}
        edgeLabel="Trigger form"
        isCollapsedByDefault={false}
        values={values[triggerNode.ref] ?? {}}
        typingByField={typingByField}
        onFieldChange={(fk, v, extra) => onFieldChange(triggerNode.ref, fk, v, extra, (formsByRef.get(triggerNode.ref)?.fields ?? []) as unknown as Array<{ key: string; type?: string; cascadeRules?: Array<{ parentFieldKey: string; prefillFromExtra?: string }> }>)}
        onFocusField={(fk) => onFocusField(triggerNode.ref, fk)}
        refusedFields={triggerRefusedFields}
      />,
    );
    renderedRefs.add(triggerNode.ref);
  }

  // Parallel branch.
  if (parallelGroups.size > 0) {
    const parallelNodes = nodes.filter((n) => parallelGroups.has(n.ref));
    sectionsOutput.push(
      <ParallelGroup key="__parallel" label="Parallel branches">
        {parallelNodes.map((n) => {
          renderedRefs.add(n.ref);
          return (
            <StageSection
              key={n.ref}
              node={n}
              form={formsByRef.get(n.ref)}
              processTemplate={processTemplatesByRef?.get(n.ref)}
              checklist={checklistsByRef?.get(n.ref)}
              edgeLabel={`Parallel after ${triggerFormRef}`}
              isCollapsedByDefault={false}
              values={values[n.ref] ?? {}}
              typingByField={typingByField}
              onFieldChange={(fk, v, extra) => onFieldChange(n.ref, fk, v, extra, (formsByRef.get(n.ref)?.fields ?? []) as unknown as Array<{ key: string; type?: string; cascadeRules?: Array<{ parentFieldKey: string; prefillFromExtra?: string }> }>)}
              onFocusField={(fk) => onFocusField(n.ref, fk)}
            />
          );
        })}
      </ParallelGroup>,
    );
  }

  for (const n of nodes) {
    if (renderedRefs.has(n.ref)) continue;
    const isConditional = conditionallyVisible.has(n.ref);
    sectionsOutput.push(
      <StageSection
        key={n.ref}
        node={n}
        form={formsByRef.get(n.ref)}
        processTemplate={processTemplatesByRef?.get(n.ref)}
        checklist={checklistsByRef?.get(n.ref)}
        edgeLabel={isConditional ? "Conditional" : n.isTerminal ? "Terminal" : "Forward"}
        isCollapsedByDefault={isConditional}
        values={values[n.ref] ?? {}}
        typingByField={typingByField}
        onFieldChange={(fk, v, extra) => onFieldChange(n.ref, fk, v, extra, (formsByRef.get(n.ref)?.fields ?? []) as unknown as Array<{ key: string; type?: string; cascadeRules?: Array<{ parentFieldKey: string; prefillFromExtra?: string }> }>)}
        onFocusField={(fk) => onFocusField(n.ref, fk)}
      />,
    );
  }

  return (
    <div className="draft-trigger-editor">
      <DraftStatusBar
        templateName={templateName}
        templateNameAr={templateNameAr}
        draft={initialDraft}
        dirtyCount={dirtyCount}
        coEditors={coEditors}
        saving={saving}
        submitting={submitting}
        onSave={onManualSave}
        onSubmit={onSubmit}
        onDiscard={onDiscard}
        onOpenHistory={initialDraft ? () => setHistoryOpen(true) : undefined}
        onSaveAsTemplate={initialDraft ? () => setSaveAsTemplateOpen(true) : undefined}
        onTransfer={initialDraft ? () => setTransferOpen(true) : undefined}
      />
      <div className="px-6 py-4 max-w-4xl mx-auto space-y-4">
        {!initialDraft && (
          <DraftTemplatePicker workspaceId={workspaceId} templateId={templateId} />
        )}
        {sectionsOutput}
      </div>
      {initialDraft && (
        <>
          <RevisionHistoryPanel
            draftId={initialDraft.id}
            open={historyOpen}
            onClose={() => setHistoryOpen(false)}
          />
          <SaveAsDraftTemplateModal
            workspaceId={workspaceId}
            templateId={templateId}
            open={saveAsTemplateOpen}
            onClose={() => setSaveAsTemplateOpen(false)}
          />
          <TransferToTemplateModal
            workspaceId={workspaceId}
            sourceTemplateId={templateId}
            sourceDraftId={initialDraft.id}
            open={transferOpen}
            onClose={() => setTransferOpen(false)}
          />
        </>
      )}
    </div>
  );
}
