/**
 * ReviewDocument — top-level layout. Switches inner content on data.mode.
 *
 * Spec: 052-process-review-page (FR-003, FR-005, FR-009 — no interactive widgets).
 */
"use client";

import type {
  BlueprintPayload,
  CurrentState,
  InstancePayload,
  ReviewDocumentResponse,
  StageCurrentState,
} from "@axon/shared-types";
import { ReviewDocumentHeader } from "./ReviewDocumentHeader";
import { StageFlow } from "./StageFlow";
import { FieldTables } from "./FieldTables";
import { OptionSourceTables } from "./OptionSourceTables";
import { InstanceTransitionLog } from "./InstanceTransitionLog";
import "./print.css";

type Props = { data: ReviewDocumentResponse };

export function ReviewDocument({ data }: Props) {
  const isInstance = data.mode === "instance";
  const snapshot = isInstance ? data.templateSnapshot : null;
  const blueprint: BlueprintPayload | null = isInstance ? null : data;
  const instance: InstancePayload | null = isInstance ? data : null;

  // Common bag — both modes feed the same shared subcomponents.
  const nodes = isInstance ? snapshot!.nodes : blueprint!.nodes;
  const edges = isInstance ? snapshot!.edges : blueprint!.edges;
  const forms = isInstance ? snapshot!.forms : blueprint!.forms;
  const optionSources = isInstance ? snapshot!.optionSources : blueprint!.optionSources;
  const warnings = blueprint?.warnings ?? [];

  // Build per-stage state map (instance only) for StageFlow + FieldTables.
  const stageStates: Map<string, StageCurrentState> = new Map();
  const submittedValuesByStage: Map<string, Record<string, unknown>> = new Map();
  if (instance) {
    for (const s of instance.currentState.stages) {
      stageStates.set(s.ref, s);
      if (s.submittedValues) submittedValuesByStage.set(s.ref, s.submittedValues);
    }
  }

  return (
    <article className="review-document">
      <ReviewDocumentHeader
        mode={data.mode}
        templateName={isInstance ? snapshot!.template.name : blueprint!.template.name}
        templateNameAr={isInstance ? snapshot!.template.nameAr : blueprint!.template.nameAr}
        status={isInstance ? instance!.currentState.instance.status : blueprint!.template.status}
        slaHours={isInstance ? snapshot!.template.slaHours : blueprint!.template.slaHours}
        nameTemplate={isInstance ? snapshot!.template.nameTemplate : blueprint!.template.nameTemplate}
        masterRecordName={instance?.currentState.instance.masterRecordName ?? null}
        triggeredByName={instance?.currentState.instance.triggeredByName ?? null}
        triggeredAt={instance?.currentState.instance.triggeredAt ?? null}
        lastUpdatedAt={isInstance ? instance!.updatedAt : blueprint!.template.lastUpdatedAt}
        documentStatus={instance?.status ?? null}
        frozenAt={instance?.frozenAt ?? null}
      />

      <StageFlow
        nodes={nodes}
        edges={edges}
        stageStates={stageStates}
      />

      <FieldTables
        nodes={nodes}
        forms={forms}
        optionSources={optionSources}
        submittedValuesByStage={submittedValuesByStage}
      />

      <OptionSourceTables optionSources={optionSources} />

      {warnings.length > 0 && (
        <section>
          <h2>Design-time warnings</h2>
          {warnings.map((w, i) => (
            <p className="warning" key={i}>
              {w.message}
            </p>
          ))}
        </section>
      )}

      {instance && <InstanceTransitionLog log={instance.currentState.transitionLog} />}
    </article>
  );
}

// Suppress unused — these are imported to make types travel cleanly:
export type _Unused = CurrentState;
