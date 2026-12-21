/**
 * Process Instance Draft service (feature 053).
 *
 * Workspace-shared draft per template, last-write-wins per field. Co-edit via
 * Socket.io broadcasts. Service-layer functions:
 *   - getDraft                 — pure read (no audit)
 *   - getDraftForAdminView     — admin-override read; writes one DraftAdminAudit row
 *   - patchDraftFields         — upsert + merge fields + emit draft:updated
 *   - discardDraft             — DELETE + emit draft:discarded
 *   - submitDraft              — engine.triggerInstance(... prefills) + delete draft
 */
import type { PrismaClient, Prisma } from "@prisma/client";
import type {
  DraftFieldUpdate,
  DraftFieldUpdatedAt,
  DraftPayload,
  DraftValues,
} from "@axon/shared-types";
import type { DetailedResult, ServiceResult } from "../../lib/service-result.js";
import { refuseIncompleteStart, triggerInstance } from "./engine.service.js";
import { snapshotBeforePatch } from "./draft-revision.service.js";

// Socket-emit indirection: routes pass an emitter so the service doesn't
// import Fastify or Socket.io directly. Defaults to a no-op so unit tests
// don't need a socket layer.
export type DraftSocketEmitter = (
  draftId: string,
  event: "draft:updated" | "draft:submitted" | "draft:discarded" | "draft:revision_restored",
  payload: Record<string, unknown>,
) => void;

const noopEmitter: DraftSocketEmitter = () => {
  /* tests run without a socket layer */
};

// ─── getDraftById ───────────────────────────────────────────────────────────

export async function getDraftById(
  prisma: PrismaClient,
  draftId: string,
): Promise<ServiceResult<DraftPayload | null>> {
  const row = await prisma.processInstanceDraft.findUnique({
    where: { id: draftId },
    include: {
      createdBy: { select: { id: true, name: true, email: true } },
      lastEditedBy: { select: { id: true, name: true, email: true } },
    },
  });
  if (!row) return { data: null };
  return { data: rowToPayload(row) };
}

// ─── createDraft (feature 054) ──────────────────────────────────────────────
//
// Mints a fresh empty draft for (workspaceId, templateId). Multiple drafts per
// (workspace, template) are allowed — each "Trigger instance" click creates a
// new one. The previous draft (if any) keeps its row and remains resumable
// from My Activities.

export async function createDraft(
  prisma: PrismaClient,
  workspaceId: string,
  templateId: string,
  callerUserId: string,
): Promise<ServiceResult<DraftPayload>> {
  // Sanity-check the template exists in this workspace.
  const tpl = await prisma.formProcessTemplate.findUnique({
    where: { id: templateId },
    select: { id: true, workspaceId: true, status: true },
  });
  if (!tpl) return { error: "NOT_FOUND", message: "Template not found." };
  if (tpl.workspaceId !== workspaceId) {
    return { error: "FORBIDDEN", message: "Template does not belong to this workspace." };
  }

  const row = await prisma.processInstanceDraft.create({
    data: {
      workspaceId,
      templateId,
      values: {} as unknown as Prisma.InputJsonValue,
      fieldUpdatedAt: {} as unknown as Prisma.InputJsonValue,
      createdById: callerUserId,
      lastEditedById: callerUserId,
    },
    include: {
      createdBy: { select: { id: true, name: true, email: true } },
      lastEditedBy: { select: { id: true, name: true, email: true } },
    },
  });
  return { data: rowToPayload(row) };
}

function rowToPayload(row: {
  id: string;
  workspaceId: string;
  templateId: string;
  values: unknown;
  fieldUpdatedAt: unknown;
  createdAt: Date;
  updatedAt: Date;
  createdBy: { id: string; name: string | null; email: string };
  lastEditedBy: { id: string; name: string | null; email: string };
}): DraftPayload {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    templateId: row.templateId,
    values: (row.values as unknown as DraftValues) ?? {},
    fieldUpdatedAt: (row.fieldUpdatedAt as unknown as DraftFieldUpdatedAt) ?? {},
    createdAt: row.createdAt.toISOString(),
    createdBy: { id: row.createdBy.id, name: row.createdBy.name ?? row.createdBy.email },
    updatedAt: row.updatedAt.toISOString(),
    lastEditedBy: { id: row.lastEditedBy.id, name: row.lastEditedBy.name ?? row.lastEditedBy.email },
  };
}

// ─── listDraftsForWorkspace (resume picker) ────────────────────────────────

export type DraftListItem = {
  id: string;
  workspaceId: string;
  templateId: string;
  templateName: string;
  templateNameAr: string | null;
  templateStatus: "DRAFT" | "PUBLISHED" | "ARCHIVED";
  populatedFieldCount: number;
  createdAt: string;
  createdBy: { id: string; name: string | null };
  updatedAt: string;
  lastEditedBy: { id: string; name: string | null };
};

export async function listDraftsForWorkspace(
  prisma: PrismaClient,
  workspaceId: string,
): Promise<ServiceResult<DraftListItem[]>> {
  const rows = await prisma.processInstanceDraft.findMany({
    where: { workspaceId },
    orderBy: { updatedAt: "desc" },
    include: {
      template: { select: { id: true, name: true, nameAr: true, status: true } },
      createdBy: { select: { id: true, name: true, email: true } },
      lastEditedBy: { select: { id: true, name: true, email: true } },
    },
  });

  return {
    data: rows.map((r) => {
      const values = (r.values as unknown as DraftValues) ?? {};
      let populated = 0;
      for (const fieldMap of Object.values(values)) {
        for (const v of Object.values(fieldMap ?? {})) {
          if (v !== null && v !== undefined && v !== "") populated += 1;
        }
      }
      return {
        id: r.id,
        workspaceId: r.workspaceId,
        templateId: r.templateId,
        templateName: r.template.name,
        templateNameAr: r.template.nameAr ?? null,
        templateStatus: r.template.status as "DRAFT" | "PUBLISHED" | "ARCHIVED",
        populatedFieldCount: populated,
        createdAt: r.createdAt.toISOString(),
        createdBy: { id: r.createdBy.id, name: r.createdBy.name ?? r.createdBy.email },
        updatedAt: r.updatedAt.toISOString(),
        lastEditedBy: { id: r.lastEditedBy.id, name: r.lastEditedBy.name ?? r.lastEditedBy.email },
      };
    }),
  };
}

// ─── patchDraftFields (US1) ─────────────────────────────────────────────────

export async function patchDraftFields(
  prisma: PrismaClient,
  draftId: string,
  callerUserId: string,
  fields: DraftFieldUpdate[],
  emitter: DraftSocketEmitter = noopEmitter,
): Promise<ServiceResult<{ draftId: string; savedAt: string; appliedFields: number; droppedFields: number }>> {
  if (fields.length === 0) {
    return { error: "BAD_REQUEST", message: "At least one field update is required." };
  }

  // Resolve draft → its template.
  const existing = await prisma.processInstanceDraft.findUnique({
    where: { id: draftId },
  });
  if (!existing) return { error: "NOT_FOUND", message: "Draft not found." };

  // Validate stage refs against the template's nodes; drop unknown ones.
  const template = await prisma.formProcessTemplate.findUnique({
    where: { id: existing.templateId },
    select: { nodes: true },
  });
  if (!template) return { error: "NOT_FOUND", message: "Template not found." };
  const validStageRefs = new Set(
    (Array.isArray(template.nodes) ? template.nodes : ([] as Array<{ ref?: string }>))
      .map((n) => (n as { ref?: string })?.ref)
      .filter((r): r is string => typeof r === "string"),
  );
  const accepted = fields.filter((f) => validStageRefs.has(f.stageRef));
  const droppedFields = fields.length - accepted.length;

  if (accepted.length === 0) {
    return {
      error: "VALIDATION",
      message: `All ${fields.length} field updates target stage refs not present in the template.`,
    };
  }

  const baseValues = (existing.values as unknown as DraftValues) ?? {};
  const baseFieldUpdatedAt = (existing.fieldUpdatedAt as unknown as DraftFieldUpdatedAt) ?? {};
  const nowIso = new Date().toISOString();

  // Apply each field update into the merged values + per-field meta.
  const mergedValues: DraftValues = JSON.parse(JSON.stringify(baseValues));
  const mergedFieldUpdatedAt: DraftFieldUpdatedAt = JSON.parse(JSON.stringify(baseFieldUpdatedAt));
  for (const u of accepted) {
    if (!mergedValues[u.stageRef]) mergedValues[u.stageRef] = {};
    if (!mergedFieldUpdatedAt[u.stageRef]) mergedFieldUpdatedAt[u.stageRef] = {};
    mergedValues[u.stageRef]![u.fieldKey] = u.value;
    mergedFieldUpdatedAt[u.stageRef]![u.fieldKey] = { by: callerUserId, at: nowIso };
  }

  const upserted = await prisma.$transaction(async (tx) => {
    // Snapshot the *previous* state before mutating.
    await snapshotBeforePatch(
      tx,
      existing.id,
      callerUserId,
      accepted.map((u) => ({ stageRef: u.stageRef, fieldKey: u.fieldKey })),
    );
    return tx.processInstanceDraft.update({
      where: { id: existing.id },
      data: {
        values: mergedValues as unknown as Prisma.InputJsonValue,
        fieldUpdatedAt: mergedFieldUpdatedAt as unknown as Prisma.InputJsonValue,
        lastEditedById: callerUserId,
      },
      select: { id: true, updatedAt: true },
    });
  });

  // Resolve user name for the emitter payload.
  const editor = await prisma.user.findUnique({
    where: { id: callerUserId },
    select: { id: true, name: true, email: true },
  });

  emitter(upserted.id, "draft:updated", {
    draftId: upserted.id,
    fieldUpdates: accepted.map((u) => ({
      stageRef: u.stageRef,
      fieldKey: u.fieldKey,
      value: u.value,
      by: callerUserId,
      at: nowIso,
    })),
    lastEditedBy: { id: callerUserId, name: editor?.name ?? editor?.email ?? null },
    savedAt: upserted.updatedAt.toISOString(),
  });

  return {
    data: {
      draftId: upserted.id,
      savedAt: upserted.updatedAt.toISOString(),
      appliedFields: accepted.length,
      droppedFields,
    },
  };
}

// ─── discardDraft (US3) ─────────────────────────────────────────────────────

export async function discardDraft(
  prisma: PrismaClient,
  draftId: string,
  callerUserId: string,
  emitter: DraftSocketEmitter = noopEmitter,
): Promise<ServiceResult<{ discarded: true }>> {
  const existing = await prisma.processInstanceDraft.findUnique({
    where: { id: draftId },
    select: { id: true },
  });
  if (!existing) return { error: "NOT_FOUND", message: "No draft to discard." };

  const editor = await prisma.user.findUnique({
    where: { id: callerUserId },
    select: { id: true, name: true, email: true },
  });

  await prisma.processInstanceDraft.delete({
    where: { id: existing.id },
  });

  emitter(existing.id, "draft:discarded", {
    draftId: existing.id,
    by: { id: callerUserId, name: editor?.name ?? editor?.email ?? null },
  });

  return { data: { discarded: true } };
}

// ─── submitDraft (US1) ──────────────────────────────────────────────────────

export async function submitDraft(
  prisma: PrismaClient,
  draftId: string,
  callerUserId: string,
  emitter: DraftSocketEmitter = noopEmitter,
): Promise<DetailedResult<{
  instanceId: string;
  masterRecordId: string;
  activeNodes: string[];
  prefilledNodes: string[];
}>> {
  const draft = await prisma.processInstanceDraft.findUnique({
    where: { id: draftId },
  });
  if (!draft) return { error: "NOT_FOUND", message: "Draft not found." };

  const template = await prisma.formProcessTemplate.findUnique({
    where: { id: draft.templateId },
    select: { id: true, status: true, triggerFormRef: true },
  });
  if (!template) return { error: "NOT_FOUND", message: "Template not found." };
  if (template.status !== "PUBLISHED") {
    return {
      error: "TEMPLATE_NOT_PUBLISHED",
      message: `Template status is ${template.status}; only PUBLISHED templates accept submissions.`,
    };
  }

  const values = (draft.values as unknown as DraftValues) ?? {};
  const triggerValues = (values[template.triggerFormRef] as Record<string, unknown> | undefined) ?? {};

  const incomplete = await refuseIncompleteStart(prisma, draft.templateId, triggerValues);
  if (incomplete) return incomplete;

  // Build prefills: any stage other than the trigger that has values.
  const prefills: Record<string, Record<string, unknown>> = {};
  for (const [stageRef, fieldMap] of Object.entries(values)) {
    if (stageRef === template.triggerFormRef) continue;
    if (fieldMap && Object.keys(fieldMap).length > 0) {
      prefills[stageRef] = fieldMap;
    }
  }

  const result = await triggerInstance(
    prisma,
    draft.templateId,
    callerUserId,
    triggerValues,
    Object.keys(prefills).length > 0 ? prefills : undefined,
  );
  if ("error" in result) return result;

  // Engine succeeded — delete the draft and emit submitted event.
  await prisma.processInstanceDraft.delete({ where: { id: draft.id } });

  const editor = await prisma.user.findUnique({
    where: { id: callerUserId },
    select: { id: true, name: true, email: true },
  });
  emitter(draft.id, "draft:submitted", {
    draftId: draft.id,
    instanceId: result.data.instanceId,
    by: { id: callerUserId, name: editor?.name ?? editor?.email ?? null },
  });

  return {
    data: {
      instanceId: result.data.instanceId,
      masterRecordId: result.data.masterRecordId,
      activeNodes: result.data.activeNodes,
      prefilledNodes: Object.keys(prefills),
    },
  };
}

// ─── transferDraftToTemplate (US8) ──────────────────────────────────────────
//
// Copy intersecting (stageRef, fieldKey) values from the source draft into the
// target template's draft. Refuse if the target already has any populated draft.
// Source draft is unchanged.

export async function transferDraftToTemplate(
  prisma: PrismaClient,
  workspaceId: string,
  srcDraftId: string,
  targetTemplateId: string,
  callerUserId: string,
  emitter: DraftSocketEmitter = noopEmitter,
): Promise<ServiceResult<{
  targetDraftId: string;
  copiedFieldCount: number;
  droppedFields: Array<{ stageRef: string; fieldKey: string }>;
}>> {
  const src = await prisma.processInstanceDraft.findUnique({
    where: { id: srcDraftId },
    select: { id: true, workspaceId: true, templateId: true, values: true },
  });
  if (!src) return { error: "NOT_FOUND", message: "Source draft not found." };
  if (src.workspaceId !== workspaceId) {
    return { error: "FORBIDDEN", message: "Source draft not in this workspace." };
  }
  if (src.templateId === targetTemplateId) {
    return { error: "BAD_REQUEST", message: "Source and target templates must differ." };
  }

  const target = await prisma.formProcessTemplate.findUnique({
    where: { id: targetTemplateId },
    select: { id: true, workspaceId: true, status: true, nodes: true },
  });
  if (!target) return { error: "NOT_FOUND", message: "Target template not found." };
  if (target.workspaceId !== workspaceId) {
    return { error: "FORBIDDEN", message: "Target template not in this workspace." };
  }

  // Build allow-list of stage refs from target template's nodes. We can only
  // intersect on stageRef granularity here — field-level intersection happens
  // when the user opens the target draft, since target field schemas may
  // differ. Drop everything that doesn't match a known target stageRef.
  const validStageRefs = new Set(
    (Array.isArray(target.nodes) ? target.nodes : ([] as Array<{ ref?: string }>))
      .map((n) => (n as { ref?: string })?.ref)
      .filter((r): r is string => typeof r === "string"),
  );

  const srcValues = (src.values as unknown as DraftValues) ?? {};
  const copiedValues: DraftValues = {};
  const dropped: Array<{ stageRef: string; fieldKey: string }> = [];
  let copiedFieldCount = 0;
  for (const [stageRef, fieldMap] of Object.entries(srcValues)) {
    if (!validStageRefs.has(stageRef)) {
      for (const fk of Object.keys(fieldMap ?? {})) {
        dropped.push({ stageRef, fieldKey: fk });
      }
      continue;
    }
    copiedValues[stageRef] = { ...fieldMap };
    copiedFieldCount += Object.keys(fieldMap ?? {}).length;
  }

  // Always create a fresh target draft (multi-draft per template now).
  const upserted = await prisma.processInstanceDraft.create({
    data: {
      workspaceId,
      templateId: targetTemplateId,
      values: copiedValues as unknown as Prisma.InputJsonValue,
      fieldUpdatedAt: {} as unknown as Prisma.InputJsonValue,
      createdById: callerUserId,
      lastEditedById: callerUserId,
    },
    select: { id: true, updatedAt: true },
  });

  // Notify the target room so any open editors refresh.
  const editor = await prisma.user.findUnique({
    where: { id: callerUserId },
    select: { id: true, name: true, email: true },
  });
  const flatUpdates: Array<{ stageRef: string; fieldKey: string; value: unknown; by: string; at: string }> = [];
  for (const [stageRef, fieldMap] of Object.entries(copiedValues)) {
    for (const [fieldKey, value] of Object.entries(fieldMap)) {
      flatUpdates.push({
        stageRef,
        fieldKey,
        value,
        by: callerUserId,
        at: upserted.updatedAt.toISOString(),
      });
    }
  }
  if (flatUpdates.length > 0) {
    emitter(upserted.id, "draft:updated", {
      draftId: upserted.id,
      fieldUpdates: flatUpdates,
      lastEditedBy: { id: callerUserId, name: editor?.name ?? editor?.email ?? null },
      savedAt: upserted.updatedAt.toISOString(),
    });
  }

  return {
    data: {
      targetDraftId: upserted.id,
      copiedFieldCount,
      droppedFields: dropped,
    },
  };
}

// ─── getDraftForAdminView (FR-017a, admin-view route in a later phase) ──────
// Skeleton — full implementation lands when admin-view route is wired.

export async function getDraftForAdminView(
  prisma: PrismaClient,
  draftId: string,
  actorUserId: string,
): Promise<ServiceResult<DraftPayload>> {
  const row = await prisma.processInstanceDraft.findUnique({
    where: { id: draftId },
    include: {
      createdBy: { select: { id: true, name: true, email: true } },
      lastEditedBy: { select: { id: true, name: true, email: true } },
    },
  });
  if (!row) return { error: "NOT_FOUND", message: "Draft not found." };

  // Verify caller is ADMIN/OWNER in the draft's workspace via WorkspaceMember.
  const member = await prisma.workspaceMember.findFirst({
    where: { workspaceId: row.workspaceId, userId: actorUserId, isActive: true, workspace: { deletedAt: null } },
    select: { role: true },
  });
  if (!member || (member.role !== "ADMIN" && member.role !== "OWNER")) {
    return { error: "FORBIDDEN", message: "Admin/Owner role required for this read." };
  }

  // Append a deduplication-friendly hash of the values blob.
  const stateHash = JSON.stringify(row.values).length.toString(16); // cheap proxy; replace with actual hash if dedup is meaningful
  await prisma.draftAdminAudit.create({
    data: {
      draftId: row.id,
      templateId: row.templateId,
      workspaceId: row.workspaceId,
      actorUserId,
      draftStateHash: stateHash,
    },
  });

  return {
    data: {
      id: row.id,
      workspaceId: row.workspaceId,
      templateId: row.templateId,
      values: (row.values as unknown as DraftValues) ?? {},
      fieldUpdatedAt: (row.fieldUpdatedAt as unknown as DraftFieldUpdatedAt) ?? {},
      createdAt: row.createdAt.toISOString(),
      createdBy: { id: row.createdBy.id, name: row.createdBy.name ?? row.createdBy.email },
      updatedAt: row.updatedAt.toISOString(),
      lastEditedBy: { id: row.lastEditedBy.id, name: row.lastEditedBy.name ?? row.lastEditedBy.email },
    },
  };
}
