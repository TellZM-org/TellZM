/**
 * Process Review Document — service layer (feature 052).
 *
 * Five exported functions:
 *   - createReviewDocument:        called from engine on triggerInstance (post-commit)
 *   - updateReviewDocument:        called from engine on forward-step / rejectStep (post-commit)
 *   - freezeReviewDocument:        called from engine on terminal / cancelInstance (post-commit)
 *   - getReviewDocumentByInstance: pure read for the instance-mode HTTP route
 *   - renderBlueprintFromTemplate: pure read for the blueprint-mode HTTP route (no storage)
 *
 * The mutating functions never throw into engine code — engine wraps every
 * call in try/catch (FR-016). They return ServiceResult so callers can choose
 * to log or react to failures, but engine integrity is independent of doc
 * integrity.
 */
import type { PrismaClient, Prisma } from "@prisma/client";
import type {
  BlueprintPayload,
  CurrentState,
  ReviewDocumentWarning,
  SnapshotEdge,
  SnapshotForm,
  SnapshotNode,
  SnapshotOptionSource,
  SnapshotTemplate,
  StageCurrentState,
  StageState,
  TemplateSnapshot,
  ReviewTransitionLogEntry,
} from "@axon/shared-types";
import type { ServiceResult } from "../../lib/service-result.js";
import { getProjectAccess } from "../project-access/index.js";
import { hideInResults, RUN_NAME_TEMPLATE, runName } from "./run-projects.js";

// ─── Helpers ────────────────────────────────────────────────────────────────

async function loadTemplateBundle(
  prisma: PrismaClient,
  templateId: string,
): Promise<{
  template: {
    id: string;
    workspaceId: string;
    name: string;
    nameAr: string | null;
    description: string | null;
    descriptionAr: string | null;
    status: string;
    slaHours: number;
    nameTemplate: string | null;
    nodes: Prisma.JsonValue;
    edges: Prisma.JsonValue;
    updatedAt: Date;
  };
  forms: Array<SnapshotForm>;
  optionSources: Array<SnapshotOptionSource>;
} | null> {
  const t = await prisma.formProcessTemplate.findUnique({
    where: { id: templateId },
  });
  if (!t) return null;

  const nodesArr = (Array.isArray(t.nodes) ? (t.nodes as unknown as SnapshotNode[]) : []);
  const formIds = Array.from(
    new Set(nodesArr.map((n) => n.formId).filter((id): id is string => typeof id === "string")),
  );

  const formRows = formIds.length
    ? await prisma.form.findMany({
        where: { id: { in: formIds }, deletedAt: null },
        select: { id: true, name: true, slug: true, fields: true, layout: true },
      })
    : [];

  // Collect option-source IDs referenced by any field across all forms.
  const optionSourceIds = new Set<string>();
  for (const f of formRows) {
    const fields = Array.isArray(f.fields) ? (f.fields as unknown as Array<Record<string, unknown>>) : [];
    for (const field of fields) {
      const osid = field["optionSourceId"];
      if (typeof osid === "string") optionSourceIds.add(osid);
    }
  }
  const optionSourceRows = optionSourceIds.size
    ? await prisma.optionSource.findMany({
        where: { id: { in: Array.from(optionSourceIds) }, deletedAt: null },
        select: {
          id: true,
          name: true,
          nameAr: true,
          type: true,
          options: true,
        },
      })
    : [];

  return {
    template: {
      id: t.id,
      workspaceId: t.workspaceId,
      name: t.name,
      nameAr: t.nameAr,
      description: t.description,
      descriptionAr: t.descriptionAr,
      status: t.status,
      slaHours: t.slaHours,
      nameTemplate: t.nameTemplate,
      nodes: t.nodes,
      edges: t.edges,
      updatedAt: t.updatedAt,
    },
    forms: formRows.map((f) => ({
      id: f.id,
      name: f.name,
      slug: f.slug,
      fields: Array.isArray(f.fields) ? (f.fields as unknown as unknown[]) : [],
      layout: Array.isArray(f.layout) ? (f.layout as unknown as unknown[]) : [],
    })),
    optionSources: optionSourceRows.map((o) => {
      const opts = Array.isArray(o.options) ? (o.options as unknown as unknown[]) : null;
      return {
        id: o.id,
        name: o.name,
        nameAr: o.nameAr,
        type: o.type as "static" | "base_table" | "entity_list",
        options: opts,
        rowCount: opts?.length ?? 0,
      };
    }),
  };
}

function buildSnapshotTemplate(t: {
  id: string;
  name: string;
  nameAr: string | null;
  description: string | null;
  status: string;
  slaHours: number;
  nameTemplate: string | null;
}): SnapshotTemplate {
  return {
    id: t.id,
    name: t.name,
    nameAr: t.nameAr,
    description: t.description,
    status: t.status,
    slaHours: t.slaHours,
    nameTemplate: t.nameTemplate,
  };
}

function deriveDesignWarnings(
  nodes: SnapshotNode[],
  optionSources: SnapshotOptionSource[],
): ReviewDocumentWarning[] {
  const warnings: ReviewDocumentWarning[] = [];
  for (const os of optionSources) {
    if (os.rowCount === 0) {
      warnings.push({
        code: "EMPTY_OPTION_SOURCE",
        optionSourceId: os.id,
        name: os.name,
        message: `Option source "${os.name}" has no entries — populate before publishing the template into use.`,
      });
    }
  }
  for (const n of nodes) {
    if (!n.ownerResolver) {
      warnings.push({
        code: "MISSING_OWNER_RESOLVER",
        nodeRef: n.ref,
        message: `Stage "${n.ref}" has no owner resolver configured.`,
      });
    }
  }
  return warnings;
}

// ─── renderBlueprintFromTemplate — pure read, no storage ────────────────────

export async function renderBlueprintFromTemplate(
  prisma: PrismaClient,
  templateId: string,
): Promise<ServiceResult<BlueprintPayload>> {
  const bundle = await loadTemplateBundle(prisma, templateId);
  if (!bundle) {
    return { error: "NOT_FOUND", message: `Template ${templateId} not found.` };
  }
  const { template, forms, optionSources } = bundle;
  const nodes = (Array.isArray(template.nodes) ? template.nodes : []) as unknown as SnapshotNode[];
  const edges = (Array.isArray(template.edges) ? template.edges : []) as unknown as SnapshotEdge[];

  return {
    data: {
      mode: "blueprint",
      template: {
        ...buildSnapshotTemplate(template),
        lastUpdatedAt: template.updatedAt.toISOString(),
      },
      nodes,
      edges,
      forms,
      optionSources,
      warnings: deriveDesignWarnings(nodes, optionSources),
    },
  };
}

// ─── Snapshot + state builders for instance mode (used by create/update) ────

function buildTemplateSnapshot(bundle: NonNullable<Awaited<ReturnType<typeof loadTemplateBundle>>>): TemplateSnapshot {
  const nodes = (Array.isArray(bundle.template.nodes) ? bundle.template.nodes : []) as unknown as SnapshotNode[];
  const edges = (Array.isArray(bundle.template.edges) ? bundle.template.edges : []) as unknown as SnapshotEdge[];
  return {
    template: buildSnapshotTemplate(bundle.template),
    nodes,
    edges,
    forms: bundle.forms,
    optionSources: bundle.optionSources,
  };
}

type EngineNodeState = {
  ref: string;
  status?: string;
  assigneeId?: string | null;
  assigneeName?: string | null;
  submissions?: Array<{ submissionId?: string; submittedAt?: string; submitterName?: string }>;
  skipReason?: string;
};

type EngineTransitionEntry = {
  fromRef?: string;
  toRef?: string;
  kind?: string;
  firedAt?: string;
  byUserId?: string;
  comment?: string;
};

// Map the engine's NodeStatus enum to the doc's StageState. Conservative
// defaults: anything we don't recognize falls through to "pending".
function mapNodeStatusToStageState(status: string | undefined): StageState {
  switch (status) {
    case "active":
    case "in_progress":
      return "active";
    case "completed":
    case "submitted":
      return "submitted";
    case "skipped":
      return "skipped";
    case "rejected":
      return "rejected";
    case "invalidated":
      return "invalidated";
    default:
      return "pending";
  }
}

async function buildCurrentState(
  prisma: PrismaClient,
  instanceId: string,
): Promise<CurrentState | null> {
  const instance = await prisma.formProcessInstance.findUnique({
    where: { id: instanceId },
    include: {
      triggeredBy: { select: { id: true, name: true, email: true } },
      masterRecord: { select: { id: true } },
    },
  });
  if (!instance) return null;

  // nodeStates is the engine's source of truth for per-node state.
  const nodeStatesRaw = (Array.isArray(instance.nodeStates) ? instance.nodeStates : []) as unknown as EngineNodeState[];
  const nodeStateByRef = new Map<string, EngineNodeState>();
  for (const ns of nodeStatesRaw) {
    if (ns?.ref) nodeStateByRef.set(ns.ref, ns);
  }

  // Translate transition log from engine shape to display shape.
  const transitionLogRaw = (Array.isArray(instance.transitionLog) ? instance.transitionLog : []) as unknown as EngineTransitionEntry[];
  const transitionLog: ReviewTransitionLogEntry[] = transitionLogRaw.map((e) => ({
    at: e.firedAt ?? new Date(0).toISOString(),
    fromRef: e.fromRef ?? null,
    toRef: e.toRef ?? "",
    kind: (e.kind === "skip" || e.kind === "back" ? e.kind : "forward") as ReviewTransitionLogEntry["kind"],
    actorName: e.byUserId ?? null,
    note: e.comment ?? null,
  }));

  // Project nodeStates → stages array. Order follows the template's nodes order.
  const tplResult = await prisma.formProcessTemplate.findUnique({
    where: { id: instance.templateId },
    select: { nodes: true },
  });
  const tNodes = (tplResult && Array.isArray(tplResult.nodes) ? tplResult.nodes : []) as unknown as SnapshotNode[];

  // Collect submissionIds from each node's last submission so we can batch-load
  // their values via a single Prisma query (avoids N+1).
  const submissionIds: string[] = [];
  for (const ns of nodeStatesRaw) {
    const last = ns.submissions?.[ns.submissions.length - 1];
    if (last?.submissionId) submissionIds.push(last.submissionId);
  }
  const submissionsById = new Map<string, { values: Prisma.JsonValue; submitterName: string | null; createdAt: Date }>();
  if (submissionIds.length > 0) {
    const subs = await prisma.formSubmission.findMany({
      where: { id: { in: submissionIds } },
      select: {
        id: true,
        values: true,
        createdAt: true,
        submitter: { select: { name: true, email: true } },
      },
    });
    for (const s of subs) {
      submissionsById.set(s.id, {
        values: s.values,
        submitterName: s.submitter?.name ?? s.submitter?.email ?? null,
        createdAt: s.createdAt,
      });
    }
  }

  const stages: StageCurrentState[] = tNodes.map((n) => {
    const ns = nodeStateByRef.get(n.ref);
    const lastSub = ns?.submissions?.[ns.submissions.length - 1];
    const subDetails = lastSub?.submissionId ? submissionsById.get(lastSub.submissionId) : null;
    return {
      ref: n.ref,
      state: mapNodeStatusToStageState(ns?.status),
      ownerUserId: ns?.assigneeId ?? null,
      ownerName: ns?.assigneeName ?? null,
      submittedAt: subDetails?.createdAt.toISOString() ?? lastSub?.submittedAt ?? null,
      submittedByName: subDetails?.submitterName ?? lastSub?.submitterName ?? null,
      submittedValues: (subDetails?.values && typeof subDetails.values === "object" && !Array.isArray(subDetails.values))
        ? (subDetails.values as Record<string, unknown>)
        : null,
      skipReason: ns?.skipReason ?? null,
    };
  });

  // Resolve the master-record's display name. Best-effort: read the BaseRecord's
  // values, find the primary field's name, look up that key. If anything fails
  // we fall back to sourceEntityName, then to null.
  let masterRecordName: string | null = null;
  try {
    const mr = await prisma.baseRecord.findUnique({
      where: { id: instance.masterRecordId },
      select: {
        values: true,
        sourceEntityName: true,
        table: {
          select: {
            primaryFieldId: true,
            fields: { where: { deletedAt: null }, select: { id: true, name: true } },
          },
        },
      },
    });
    if (mr) {
      const primary = mr.table?.fields.find((f) => f.id === mr.table?.primaryFieldId);
      if (primary && mr.values && typeof mr.values === "object" && !Array.isArray(mr.values)) {
        const v = (mr.values as Record<string, unknown>)[primary.name];
        if (typeof v === "string" && v.trim()) masterRecordName = v;
      }
      masterRecordName = masterRecordName ?? mr.sourceEntityName ?? null;
    }
  } catch {
    // ignore — leave null
  }

  return {
    instance: {
      id: instance.id,
      masterRecordId: instance.masterRecordId,
      masterRecordName,
      status: instance.status,
      triggeredById: instance.triggeredById,
      triggeredByName: instance.triggeredBy?.name ?? instance.triggeredBy?.email ?? null,
      triggeredAt: instance.triggeredAt.toISOString(),
      completedAt: instance.completedAt ? instance.completedAt.toISOString() : null,
    },
    stages,
    transitionLog,
  };
}

// ─── createReviewDocument ───────────────────────────────────────────────────

export async function createReviewDocument(
  prisma: PrismaClient,
  instanceId: string,
): Promise<ServiceResult<{ id: string; status: string }>> {
  // Idempotent: return existing if already present.
  const existing = await prisma.processReviewDocument.findUnique({
    where: { instanceId },
    select: { id: true, status: true },
  });
  if (existing) return { data: existing };

  const instance = await prisma.formProcessInstance.findUnique({
    where: { id: instanceId },
    select: { id: true, workspaceId: true, templateId: true },
  });
  if (!instance) return { error: "NOT_FOUND", message: `Instance ${instanceId} not found.` };

  const bundle = await loadTemplateBundle(prisma, instance.templateId);
  if (!bundle) return { error: "NOT_FOUND", message: `Template ${instance.templateId} not found.` };

  const templateSnapshot = buildTemplateSnapshot(bundle);
  const currentState = await buildCurrentState(prisma, instanceId);
  if (!currentState) return { error: "NOT_FOUND", message: `Failed to build state for ${instanceId}.` };

  const created = await prisma.processReviewDocument.create({
    data: {
      workspaceId: instance.workspaceId,
      instanceId: instance.id,
      templateId: instance.templateId,
      templateSnapshot: templateSnapshot as unknown as Prisma.InputJsonValue,
      currentState: currentState as unknown as Prisma.InputJsonValue,
      status: "active",
    },
    select: { id: true, status: true },
  });
  return { data: created };
}

// ─── updateReviewDocument ───────────────────────────────────────────────────

export async function updateReviewDocument(
  prisma: PrismaClient,
  instanceId: string,
): Promise<ServiceResult<{ id: string; status: string }>> {
  const existing = await prisma.processReviewDocument.findUnique({
    where: { instanceId },
    select: { id: true, status: true },
  });
  if (!existing) return { error: "NOT_FOUND", message: `No review document for instance ${instanceId}.` };
  if (existing.status === "frozen") {
    return { error: "FROZEN", message: `Document ${existing.id} is frozen — refusing update.` };
  }

  const currentState = await buildCurrentState(prisma, instanceId);
  if (!currentState) return { error: "NOT_FOUND", message: `Failed to rebuild state for ${instanceId}.` };

  const updated = await prisma.processReviewDocument.update({
    where: { instanceId },
    data: { currentState: currentState as unknown as Prisma.InputJsonValue },
    select: { id: true, status: true },
  });
  return { data: updated };
}

// ─── freezeReviewDocument ───────────────────────────────────────────────────

export async function freezeReviewDocument(
  prisma: PrismaClient,
  instanceId: string,
): Promise<ServiceResult<{ id: string; status: string; frozenAt: Date | null }>> {
  const existing = await prisma.processReviewDocument.findUnique({
    where: { instanceId },
    select: { id: true, status: true, frozenAt: true },
  });
  if (!existing) return { error: "NOT_FOUND", message: `No review document for instance ${instanceId}.` };
  if (existing.status === "frozen") return { data: existing }; // idempotent

  // Re-render current state one last time before freezing so the frozen snapshot reflects terminal state.
  const finalState = await buildCurrentState(prisma, instanceId);

  const updated = await prisma.processReviewDocument.update({
    where: { instanceId },
    data: {
      status: "frozen",
      frozenAt: new Date(),
      ...(finalState ? { currentState: finalState as unknown as Prisma.InputJsonValue } : {}),
    },
    select: { id: true, status: true, frozenAt: true },
  });
  return { data: updated };
}

// ─── getReviewDocumentByInstance — pure read ────────────────────────────────

export async function getReviewDocumentByInstance(
  prisma: PrismaClient,
  instanceId: string,
  viewerId: string,
): Promise<ServiceResult<{
  id: string;
  status: string;
  createdAt: Date;
  updatedAt: Date;
  frozenAt: Date | null;
  templateSnapshot: Prisma.JsonValue;
  currentState: Prisma.JsonValue;
} | null>> {
  const row = await prisma.processReviewDocument.findUnique({
    where: { instanceId },
    select: {
      id: true,
      status: true,
      createdAt: true,
      updatedAt: true,
      frozenAt: true,
      templateSnapshot: true,
      currentState: true,
      instance: { select: { workspaceId: true, nodeStates: true, template: { select: RUN_NAME_TEMPLATE } } },
    },
  });
  if (!row?.instance) return { data: null };
  const { instance, ...document } = row;
  const access = await getProjectAccess(prisma, viewerId, instance.workspaceId);
  const state = document.currentState as CurrentState | null;
  if (access.all || !state?.instance) return { data: document };
  // The document is stored for everybody. A closed project in it stays unnamed (spec 086).
  const shown: CurrentState = {
    ...state,
    instance: { ...state.instance, masterRecordName: runName(access, instance, state.instance.masterRecordName) },
    transitionLog: (state.transitionLog ?? []).map((entry) => (entry.note ? { ...entry, note: hideInResults(access, entry.note) } : entry)),
  };
  return { data: { ...document, currentState: shown as Prisma.JsonValue } };
}
