/**
 * Process Instance Draft Template service (feature 053, US6).
 *
 * Save a populated draft's values as a named, reusable starting point. List
 * templates filtered by `deletedAt = null`. Instantiate creates a fresh draft
 * for the same FormProcessTemplate (refuses if a draft already exists).
 * Soft-delete sets `deletedAt`.
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import type { DraftValues, DraftTemplateSummary } from "@axon/shared-types";
import type { ServiceResult } from "../../lib/service-result.js";

const NAME_MAX = 200;
const DESC_MAX = 1000;

export async function saveAsDraftTemplate(
  prisma: PrismaClient,
  workspaceId: string,
  templateId: string,
  callerUserId: string,
  name: string,
  description?: string,
): Promise<ServiceResult<DraftTemplateSummary>> {
  const trimmedName = (name ?? "").trim().slice(0, NAME_MAX);
  if (!trimmedName) {
    return { error: "BAD_REQUEST", message: "name is required." };
  }
  const trimmedDesc = description ? description.trim().slice(0, DESC_MAX) : null;

  // Source draft must exist for the calling workspace+template — pick the
  // most recently updated one (multi-draft model from feature 054).
  const draft = await prisma.processInstanceDraft.findFirst({
    where: { workspaceId, templateId },
    orderBy: { updatedAt: "desc" },
    select: { values: true },
  });
  if (!draft) {
    return { error: "NOT_FOUND", message: "No draft to save as a template." };
  }

  const created = await prisma.processInstanceDraftTemplate.create({
    data: {
      workspaceId,
      sourceTemplateId: templateId,
      name: trimmedName,
      description: trimmedDesc,
      values: (draft.values ?? {}) as Prisma.InputJsonValue,
      createdById: callerUserId,
    },
    include: { createdBy: { select: { id: true, name: true, email: true } } },
  });

  return {
    data: {
      id: created.id,
      name: created.name,
      description: created.description,
      createdAt: created.createdAt.toISOString(),
      createdBy: { id: created.createdBy.id, name: created.createdBy.name ?? created.createdBy.email },
    },
  };
}

export async function listDraftTemplates(
  prisma: PrismaClient,
  workspaceId: string,
  templateId: string,
): Promise<ServiceResult<DraftTemplateSummary[]>> {
  const rows = await prisma.processInstanceDraftTemplate.findMany({
    where: { workspaceId, sourceTemplateId: templateId, deletedAt: null },
    orderBy: { createdAt: "desc" },
    include: { createdBy: { select: { id: true, name: true, email: true } } },
  });

  return {
    data: rows.map((r) => ({
      id: r.id,
      name: r.name,
      description: r.description,
      createdAt: r.createdAt.toISOString(),
      createdBy: { id: r.createdBy.id, name: r.createdBy.name ?? r.createdBy.email },
    })),
  };
}

export async function instantiateDraftTemplate(
  prisma: PrismaClient,
  workspaceId: string,
  templateId: string,
  draftTemplateId: string,
  callerUserId: string,
): Promise<ServiceResult<{ draftId: string; populatedFieldCount: number }>> {
  // Multi-draft model: always create a new draft from the template. (No
  // existing-draft conflict check — the user can have many drafts.)
  const existing = null as { id: string } | null;
  if (existing) {
    return {
      error: "DRAFT_EXISTS",
      message: "A draft already exists for this template; discard it before instantiating.",
    };
  }

  const dt = await prisma.processInstanceDraftTemplate.findUnique({
    where: { id: draftTemplateId },
    select: { id: true, workspaceId: true, sourceTemplateId: true, values: true, deletedAt: true },
  });
  if (!dt || dt.deletedAt) {
    return { error: "NOT_FOUND", message: "Draft template not found." };
  }
  if (dt.workspaceId !== workspaceId || dt.sourceTemplateId !== templateId) {
    return {
      error: "FORBIDDEN",
      message: "Draft template does not belong to this workspace+template.",
    };
  }

  const values = (dt.values as unknown as DraftValues) ?? {};
  let populatedFieldCount = 0;
  for (const fieldMap of Object.values(values)) {
    populatedFieldCount += Object.keys(fieldMap ?? {}).length;
  }

  const created = await prisma.processInstanceDraft.create({
    data: {
      workspaceId,
      templateId,
      values: values as unknown as Prisma.InputJsonValue,
      fieldUpdatedAt: {} as unknown as Prisma.InputJsonValue,
      createdById: callerUserId,
      lastEditedById: callerUserId,
    },
    select: { id: true },
  });

  return { data: { draftId: created.id, populatedFieldCount } };
}

export async function softDeleteDraftTemplate(
  prisma: PrismaClient,
  workspaceId: string,
  draftTemplateId: string,
): Promise<ServiceResult<{ deleted: true }>> {
  const dt = await prisma.processInstanceDraftTemplate.findUnique({
    where: { id: draftTemplateId },
    select: { id: true, workspaceId: true, deletedAt: true },
  });
  if (!dt || dt.deletedAt) {
    return { error: "NOT_FOUND", message: "Draft template not found or already deleted." };
  }
  if (dt.workspaceId !== workspaceId) {
    return { error: "FORBIDDEN", message: "Draft template not in this workspace." };
  }
  await prisma.processInstanceDraftTemplate.update({
    where: { id: draftTemplateId },
    data: { deletedAt: new Date() },
  });
  return { data: { deleted: true } };
}
