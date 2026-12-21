/**
 * Helpers for the canonical instance-document renderer (PR-O Phase A).
 *
 * The document renderer reads four payloads from the getInstance DTO:
 *   - completedNodes[]:   chronological log of every (node, submission) pair
 *   - nodeStates[]:       current per-node status, including all revisions
 *   - submissionsById:    full FormSubmission rows (values blob, submitter)
 *   - formsById:          form schemas (field labels, types, configs)
 *
 * `orderedStageEntries` joins those four into a flat, chronologically ordered
 * list of stage entries — one per submission — that the renderer maps over.
 *
 * `findSkippedStages` walks nodeStates for `status === "skipped"` and pulls
 * the matching transitionLog entry to surface the human-readable skip reason.
 *
 * `timeBetween` is a thin date-fns wrapper used by the document header to
 * report the total elapsed time on completed instances.
 */

import { formatDistanceStrict } from "date-fns";

// ─── Types (shape mirrors the getInstance DTO) ──────────────

export type DocFieldDef = {
  key: string;
  type: string;
  label: string;
  labelAr?: string;
  options?: string[];
  optionSourceId?: string;
  tableGroupConfig?: {
    subFields?: DocFieldDef[];
    [k: string]: unknown;
  };
  config?: Record<string, unknown>;
  required?: boolean;
};

export type DocNodeDef = {
  ref: string;
  formId: string;
  label: string;
  labelAr?: string;
  isTerminal?: boolean;
};

export type DocNodeState = {
  ref: string;
  status: string;
  currentRevision: number;
  submissions: Array<{
    submissionId: string;
    revisionNumber: number;
    submitterId: string;
    completedAt: string;
  }>;
};

export type DocCompletedNode = {
  nodeRef: string;
  submissionId: string;
  submitterId: string;
  completedAt: string;
  revisionNumber: number;
};

export type DocTransition = {
  fromRef: string;
  toRef: string;
  kind: string;
  trigger?: string;
  firedAt: string;
  byUserId: string;
  comment?: string;
};

export type DocSubmission = {
  id: string;
  values: Record<string, unknown>;
  status: string;
  createdAt: string;
  submitterId: string;
  submitterName: string;
};

export type DocForm = {
  id: string;
  name: string;
  fields: unknown[];
};

// ─── Stage entry assembly ───────────────────────────────────

export type StageEntry = {
  ref: string;
  stageNumber: number;
  label: string;
  formId: string;
  submissionId: string;
  revisionNumber: number;
  submitterId: string;
  submitterName: string;
  completedAt: string;
  fields: DocFieldDef[];
  values: Record<string, unknown>;
};

/**
 * Walk completedNodes (sorted chronologically), join with submissions and
 * form schemas, return a flat list of stage entries ready to render.
 *
 * When `includeAllRevisions=false` (default) only the highest-revision
 * submission per node is returned. When `true` every revision is included
 * in chronological order — useful for the "show all revisions" toggle.
 */
export function orderedStageEntries(opts: {
  nodes: DocNodeDef[];
  nodeStates: DocNodeState[];
  completedNodes: DocCompletedNode[];
  submissionsById: Record<string, DocSubmission>;
  formsById: Record<string, DocForm>;
  includeAllRevisions: boolean;
}): StageEntry[] {
  const { nodes, nodeStates, completedNodes, submissionsById, formsById, includeAllRevisions } = opts;

  // Stage number = position in the template's nodes[] array (1-based).
  const stageNumberByRef = new Map<string, number>();
  nodes.forEach((n, i) => stageNumberByRef.set(n.ref, i + 1));

  // Sort completedNodes by completedAt ascending so the renderer reads
  // top-to-bottom in the order work actually happened.
  const sorted = [...completedNodes].sort((a, b) => {
    const ta = new Date(a.completedAt).getTime();
    const tb = new Date(b.completedAt).getTime();
    return ta - tb;
  });

  // When not showing all revisions, pick the highest revision per node only.
  // The trigger node uses the literal "trigger" submissionId — its values
  // already render via the master record summary, so skip it here.
  let entries = sorted.filter((c) => c.submissionId && c.submissionId !== "trigger");
  if (!includeAllRevisions) {
    const highestPerNode = new Map<string, DocCompletedNode>();
    for (const c of entries) {
      const cur = highestPerNode.get(c.nodeRef);
      if (!cur || c.revisionNumber > cur.revisionNumber) {
        highestPerNode.set(c.nodeRef, c);
      }
    }
    entries = Array.from(highestPerNode.values()).sort(
      (a, b) => new Date(a.completedAt).getTime() - new Date(b.completedAt).getTime(),
    );
  }

  return entries.map((entry) => {
    const node = nodes.find((n) => n.ref === entry.nodeRef);
    const submission = submissionsById[entry.submissionId];
    const form = node?.formId ? formsById[node.formId] : undefined;
    const fields = (form?.fields as DocFieldDef[] | undefined) ?? [];
    return {
      ref: entry.nodeRef,
      stageNumber: stageNumberByRef.get(entry.nodeRef) ?? 0,
      label: node?.label ?? entry.nodeRef,
      formId: node?.formId ?? "",
      submissionId: entry.submissionId,
      revisionNumber: entry.revisionNumber,
      submitterId: entry.submitterId,
      submitterName: submission?.submitterName ?? "Unknown",
      completedAt: entry.completedAt,
      fields,
      values: submission?.values ?? {},
      // Tolerate stale state — `_nodeStateUnused` keeps lookup explicit:
      _nodeStateUnused: nodeStates.find((s) => s.ref === entry.nodeRef),
    } as StageEntry;
  });
}

// ─── Skipped stages ────────────────────────────────────────

export type SkippedStage = {
  ref: string;
  stageNumber: number;
  label: string;
  skipReason: string;
};

/**
 * Surface every node that ended up in the "skipped" status with a short
 * human-readable reason derived from the matching transitionLog entry.
 *
 * The transition log records `kind: "skip"` rows whose comment field carries
 * the source-node and condition that drove the skip. When that's missing we
 * fall back to a generic message — the doc still renders, just without the
 * causal explanation.
 */
export function findSkippedStages(opts: {
  nodes: DocNodeDef[];
  nodeStates: DocNodeState[];
  transitionLog: DocTransition[];
}): SkippedStage[] {
  const { nodes, nodeStates, transitionLog } = opts;
  const stageNumberByRef = new Map<string, number>();
  nodes.forEach((n, i) => stageNumberByRef.set(n.ref, i + 1));

  return nodeStates
    .filter((s) => s.status === "skipped")
    .map((s) => {
      const node = nodes.find((n) => n.ref === s.ref);
      const skipTransition = transitionLog.find(
        (t) => t.toRef === s.ref && t.kind === "skip",
      );
      const skipReason = skipTransition?.comment
        ? `condition matched on ${skipTransition.fromRef}: ${skipTransition.comment}`
        : skipTransition
        ? `the upstream condition on ${skipTransition.fromRef} routed past it`
        : "an upstream condition routed past it";
      return {
        ref: s.ref,
        stageNumber: stageNumberByRef.get(s.ref) ?? 0,
        label: node?.label ?? s.ref,
        skipReason,
      };
    });
}

// ─── Time helpers ──────────────────────────────────────────

/** Humanize the elapsed time between two ISO timestamps. */
export function timeBetween(startIso: string, endIso: string): string {
  try {
    return formatDistanceStrict(new Date(endIso), new Date(startIso));
  } catch {
    return "";
  }
}
