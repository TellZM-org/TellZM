// Feature 074 US2 — Formula CRUD, versioning, publish, and saved run path.

import { Prisma, type PrismaClient } from "@prisma/client";
import type {
  CreateFormulaInput,
  FormulaDataDependency,
  FormulaDTO,
  FormulaSummary,
  FormulaVersionSummary,
  InputVariableDecl,
  PreviewFormulaResult,
  UpdateFormulaInput,
} from "@axon/shared-types";
import { InputVariableDeclSchema, FormulaDataDependencySchema } from "@axon/shared-types";
import { isServiceError, type ServiceResult } from "../../lib/service-result.js";
import type { SocketService } from "../../lib/socket-service.js";
import { generateToken } from "../data-table-api/keygen.js";
import { isWorkspaceMember } from "../process/permissions.js";
import { assertCapability } from "../../edition/entitlements.js";
import {
  decideScopedAccess,
  hasCapability,
} from "../permission-resolver.service.js";
import {
  loadFormulaForRun,
  runPublishedFormula,
} from "./formula-run.service.js";
import {
  deriveDataDependenciesFromTemplate,
  deriveReadsPlatformData,
} from "./formula-template-derive.js";
import { emitFormulaUpdated } from "./socket-emit.js";
import { apiPublicUrl } from "../../lib/public-urls.js";

const RUN_PATH_PREFIX = "/formula-apis";

const CREATED_BY_SELECT = { select: { id: true, name: true } } as const;

type FormulaRow = Prisma.FormulaGetPayload<{
  include: { createdBy: typeof CREATED_BY_SELECT };
}>;

function apiPublicBaseUrl(): string {
  return apiPublicUrl();
}

function endpointUrlFor(status: string, token: string): string | null {
  if (status !== "published") return null;
  return `${apiPublicBaseUrl()}${RUN_PATH_PREFIX}/${token}/run`;
}

function slugifyName(name: string): string {
  const base = name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 100);
  return base.length > 0 ? base : "formula";
}

function parseDeclaredInputs(raw: unknown): InputVariableDecl[] {
  if (!Array.isArray(raw)) return [];
  const out: InputVariableDecl[] = [];
  for (const item of raw) {
    const parsed = InputVariableDeclSchema.safeParse(item);
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

function parseDataDependencies(raw: unknown): FormulaDataDependency[] | null {
  if (raw == null) return null;
  if (!Array.isArray(raw)) return null;
  const out: FormulaDataDependency[] = [];
  for (const item of raw) {
    const parsed = FormulaDataDependencySchema.safeParse(item);
    if (parsed.success) out.push(parsed.data);
  }
  return out.length > 0 ? out : null;
}

function declaredInputsEqual(a: InputVariableDecl[], b: InputVariableDecl[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function rowToDTO(row: FormulaRow): FormulaDTO {
  const declaredInputs = parseDeclaredInputs(row.declaredInputs);
  const dataDependencies = parseDataDependencies(row.dataDependencies);
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    name: row.name,
    slug: row.slug,
    description: row.description,
    template: row.template,
    endpointUrl: endpointUrlFor(row.status, row.token),
    accessMode: row.accessMode as FormulaDTO["accessMode"],
    status: row.status as FormulaDTO["status"],
    readsPlatformData: row.readsPlatformData,
    declaredInputs,
    dataDependencies,
    currentVersion: row.currentVersion,
    publicAcknowledged: row.publicAcknowledgedAt != null,
    cacheTtlSeconds: row.cacheTtlSeconds,
    cachePurgedAt: row.cachePurgedAt?.toISOString() ?? null,
    requestCount: row.requestCount,
    lastAccessedAt: row.lastAccessedAt?.toISOString() ?? null,
    createdBy: { id: row.createdBy?.id ?? row.createdById, name: row.createdBy?.name ?? "" },
    createdAt: row.createdAt.toISOString(),
  };
}

function rowToSummary(row: FormulaRow): FormulaSummary {
  return {
    id: row.id,
    name: row.name,
    slug: row.slug,
    status: row.status as FormulaSummary["status"],
    accessMode: row.accessMode as FormulaSummary["accessMode"],
    readsPlatformData: row.readsPlatformData,
    currentVersion: row.currentVersion,
    publicAcknowledged: row.publicAcknowledgedAt != null,
    requestCount: row.requestCount,
    lastAccessedAt: row.lastAccessedAt?.toISOString() ?? null,
    createdBy: { id: row.createdBy?.id ?? row.createdById, name: row.createdBy?.name ?? "" },
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function canReadFormula(
  prisma: PrismaClient,
  userId: string,
  row: { workspaceId: string },
): Promise<boolean> {
  const member = await isWorkspaceMember(prisma, row.workspaceId, userId);
  if (!member) return false;
  return hasCapability(prisma, userId, row.workspaceId, "view_formulas");
}

async function canCreateFormula(
  prisma: PrismaClient,
  userId: string,
  workspaceId: string,
): Promise<boolean> {
  const member = await isWorkspaceMember(prisma, workspaceId, userId);
  if (!member) return false;
  return hasCapability(prisma, userId, workspaceId, "create_formulas");
}

export async function canEditFormula(
  prisma: PrismaClient,
  userId: string,
  row: { workspaceId: string; ownerId: string },
): Promise<boolean> {
  const member = await isWorkspaceMember(prisma, row.workspaceId, userId);
  if (!member) return false;
  return (await decideScopedAccess(prisma, userId, row.workspaceId, "edit_formulas", [row.ownerId])) === "allowed";
}

async function canDeleteFormula(
  prisma: PrismaClient,
  userId: string,
  row: { workspaceId: string; ownerId: string },
): Promise<boolean> {
  const member = await isWorkspaceMember(prisma, row.workspaceId, userId);
  if (!member) return false;
  return (await decideScopedAccess(prisma, userId, row.workspaceId, "delete_formulas", [row.ownerId])) === "allowed";
}

async function ensureUniqueSlug(
  prisma: PrismaClient,
  workspaceId: string,
  baseSlug: string,
): Promise<string> {
  let slug = baseSlug;
  let n = 2;
  while (true) {
    const existing = await prisma.formula.findFirst({
      where: { workspaceId, slug, deletedAt: null },
      select: { id: true },
    });
    if (!existing) return slug;
    slug = `${baseSlug}-${n}`;
    n += 1;
  }
}

async function createVersionSnapshot(
  prisma: PrismaClient,
  row: {
    id: string;
    currentVersion: number;
    template: string;
    declaredInputs: unknown;
    readsPlatformData: boolean;
  },
  userId: string,
): Promise<void> {
  await prisma.formulaVersion.create({
    data: {
      formulaId: row.id,
      version: row.currentVersion,
      template: row.template,
      declaredInputs: row.declaredInputs as Prisma.InputJsonValue,
      readsPlatformData: row.readsPlatformData,
      createdById: userId,
    },
  });
}

function notifyFormulaUpdated(
  socketService: SocketService | null | undefined,
  formulaId: string,
  workspaceId: string,
): void {
  emitFormulaUpdated(socketService, { formulaId, workspaceId });
}

export async function createFormula(
  prisma: PrismaClient,
  userId: string,
  workspaceId: string,
  input: CreateFormulaInput,
  socketService?: SocketService | null,
): Promise<ServiceResult<FormulaDTO>> {
  const ws = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { id: true },
  });
  if (!ws) return { error: "NOT_FOUND", message: "Workspace not found" };

  const allowed = await canCreateFormula(prisma, userId, workspaceId);
  if (!allowed) {
    return { error: "FORBIDDEN", message: "You do not have permission to create formulas" };
  }

  const baseSlug = input.slug ?? slugifyName(input.name);
  const slug = await ensureUniqueSlug(prisma, workspaceId, baseSlug);
  const declaredInputs = input.declaredInputs ?? [];
  const dataDependencies = deriveDataDependenciesFromTemplate(input.template);
  const readsPlatformData = dataDependencies.length > 0;

  const row = await prisma.formula.create({
    data: {
      workspaceId,
      name: input.name,
      slug,
      description: input.description ?? null,
      template: input.template,
      declaredInputs: declaredInputs as Prisma.InputJsonValue,
      readsPlatformData,
      dataDependencies:
        dataDependencies.length > 0 ? (dataDependencies as Prisma.InputJsonValue) : undefined,
      currentVersion: 1,
      status: "draft",
      accessMode: "authenticated",
      token: generateToken(),
      ownerId: userId,
      createdById: userId,
      ...(input.cacheTtlSeconds !== undefined ? { cacheTtlSeconds: input.cacheTtlSeconds } : {}),
    },
    include: { createdBy: CREATED_BY_SELECT },
  });

  await createVersionSnapshot(prisma, row, userId);
  notifyFormulaUpdated(socketService, row.id, workspaceId);

  return { data: rowToDTO(row) };
}

export async function getFormula(
  prisma: PrismaClient,
  userId: string,
  id: string,
): Promise<ServiceResult<FormulaDTO>> {
  const row = await prisma.formula.findFirst({
    where: { id, deletedAt: null },
    include: { createdBy: CREATED_BY_SELECT },
  });
  if (!row) return { error: "NOT_FOUND", message: "Formula not found" };

  const allowed = await canReadFormula(prisma, userId, row);
  if (!allowed) return { error: "NOT_FOUND", message: "Formula not found" };

  return { data: rowToDTO(row) };
}

export async function listFormulasForWorkspace(
  prisma: PrismaClient,
  userId: string,
  workspaceId: string,
): Promise<ServiceResult<FormulaSummary[]>> {
  const allowed = await canReadFormula(prisma, userId, { workspaceId });
  if (!allowed) {
    return { error: "FORBIDDEN", message: "You do not have access to formulas in this workspace" };
  }

  const rows = await prisma.formula.findMany({
    where: { workspaceId, deletedAt: null },
    include: { createdBy: CREATED_BY_SELECT },
    orderBy: { updatedAt: "desc" },
  });

  return { data: rows.map(rowToSummary) };
}

export async function updateFormula(
  prisma: PrismaClient,
  userId: string,
  id: string,
  input: UpdateFormulaInput,
  socketService?: SocketService | null,
): Promise<ServiceResult<FormulaDTO>> {
  const row = await prisma.formula.findFirst({
    where: { id, deletedAt: null },
    include: { createdBy: CREATED_BY_SELECT },
  });
  if (!row) return { error: "NOT_FOUND", message: "Formula not found" };

  const allowed = await canEditFormula(prisma, userId, row);
  if (!allowed) {
    const canView = await canReadFormula(prisma, userId, row);
    if (!canView) return { error: "NOT_FOUND", message: "Formula not found" };
    return { error: "FORBIDDEN", message: "You do not have permission to edit this formula" };
  }

  const currentDecls = parseDeclaredInputs(row.declaredInputs);
  const nextTemplate = input.template ?? row.template;
  const nextDecls =
    input.declaredInputs !== undefined ? input.declaredInputs : currentDecls;

  // Spec 078 R25/T165 — publishing through the update path is the same
  // public exposure as publishFormula: gate it when the update moves the
  // status to published. Editing a draft or unpublishing is never gated.
  if (input.status === "published" && row.status !== "published") {
    const capGate = await assertCapability(prisma, { workspaceId: row.workspaceId }, "dataApis", {
      actorUserId: userId,
    });
    if (!capGate.ok) return capGate.error;
  }

  const templateChanged = input.template !== undefined && input.template !== row.template;
  const inputsChanged =
    input.declaredInputs !== undefined &&
    !declaredInputsEqual(input.declaredInputs, currentDecls);
  const needsVersionBump = templateChanged || inputsChanged;

  let nextReadsPlatformData = row.readsPlatformData;
  let nextDataDependencies = parseDataDependencies(row.dataDependencies);
  if (needsVersionBump) {
    const derived = deriveDataDependenciesFromTemplate(nextTemplate);
    nextReadsPlatformData = derived.length > 0;
    nextDataDependencies = derived.length > 0 ? derived : null;
  }

  let nextAccessMode = input.accessMode ?? row.accessMode;
  let clearPublicAck = false;
  if (needsVersionBump && nextReadsPlatformData) {
    nextAccessMode = "authenticated";
    if (row.accessMode === "public" || row.publicAcknowledgedAt != null) {
      clearPublicAck = true;
    }
  }
  if (input.accessMode === "public" && nextReadsPlatformData) {
    return {
      error: "CONFLICT",
      message: "Data-reading formulas cannot be exposed publicly",
    };
  }

  const nextVersion = needsVersionBump ? row.currentVersion + 1 : row.currentVersion;

  const updated = await prisma.formula.update({
    where: { id },
    data: {
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.template !== undefined ? { template: input.template } : {}),
      ...(input.declaredInputs !== undefined
        ? { declaredInputs: input.declaredInputs as Prisma.InputJsonValue }
        : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(input.accessMode !== undefined || needsVersionBump
        ? { accessMode: nextAccessMode }
        : {}),
      ...(clearPublicAck ? { publicAcknowledgedAt: null } : {}),
      ...(input.cacheTtlSeconds !== undefined ? { cacheTtlSeconds: input.cacheTtlSeconds } : {}),
      ...(needsVersionBump
        ? {
            currentVersion: nextVersion,
            readsPlatformData: nextReadsPlatformData,
            dataDependencies:
              nextDataDependencies != null
                ? (nextDataDependencies as Prisma.InputJsonValue)
                : Prisma.DbNull,
          }
        : {}),
    },
    include: { createdBy: CREATED_BY_SELECT },
  });

  if (needsVersionBump) {
    await createVersionSnapshot(
      prisma,
      {
        id: updated.id,
        currentVersion: updated.currentVersion,
        template: updated.template,
        declaredInputs: updated.declaredInputs,
        readsPlatformData: updated.readsPlatformData,
      },
      userId,
    );
  }

  notifyFormulaUpdated(socketService, updated.id, updated.workspaceId);
  return { data: rowToDTO(updated) };
}

export async function deleteFormula(
  prisma: PrismaClient,
  userId: string,
  id: string,
  socketService?: SocketService | null,
): Promise<ServiceResult<{ id: string; deletedAt: string }>> {
  const row = await prisma.formula.findFirst({ where: { id, deletedAt: null } });
  if (!row) return { error: "NOT_FOUND", message: "Formula not found" };

  const allowed = await canDeleteFormula(prisma, userId, row);
  if (!allowed) {
    const canView = await canReadFormula(prisma, userId, row);
    if (!canView) return { error: "NOT_FOUND", message: "Formula not found" };
    return { error: "FORBIDDEN", message: "You do not have permission to delete this formula" };
  }

  const now = new Date();
  await prisma.formula.update({ where: { id }, data: { deletedAt: now } });
  notifyFormulaUpdated(socketService, id, row.workspaceId);
  return { data: { id, deletedAt: now.toISOString() } };
}

export async function publishFormula(
  prisma: PrismaClient,
  userId: string,
  id: string,
  socketService?: SocketService | null,
): Promise<ServiceResult<FormulaDTO>> {
  const row = await prisma.formula.findFirst({
    where: { id, deletedAt: null },
    include: { createdBy: CREATED_BY_SELECT },
  });
  if (!row) return { error: "NOT_FOUND", message: "Formula not found" };

  const allowed = await canEditFormula(prisma, userId, row);
  if (!allowed) {
    const canView = await canReadFormula(prisma, userId, row);
    if (!canView) return { error: "NOT_FOUND", message: "Formula not found" };
    return { error: "FORBIDDEN", message: "You do not have permission to publish this formula" };
  }

  // Spec 078 R25/T165 — publishing exposes the formula API publicly, so it
  // needs the dataApis plan capability (the same gate the run carries).
  const capGate = await assertCapability(prisma, { workspaceId: row.workspaceId }, "dataApis", {
    actorUserId: userId,
  });
  if (!capGate.ok) return capGate.error;

  if (row.status === "archived") {
    return { error: "CONFLICT", message: "Archived formulas cannot be published" };
  }

  const publishData: Prisma.FormulaUpdateInput = { status: "published" };
  if (row.readsPlatformData && row.accessMode === "public") {
    publishData.accessMode = "authenticated";
    publishData.publicAcknowledgedAt = null;
  }

  const updated = await prisma.formula.update({
    where: { id },
    data: publishData,
    include: { createdBy: CREATED_BY_SELECT },
  });

  notifyFormulaUpdated(socketService, updated.id, updated.workspaceId);
  return { data: rowToDTO(updated) };
}

export async function listFormulaVersions(
  prisma: PrismaClient,
  userId: string,
  formulaId: string,
): Promise<ServiceResult<FormulaVersionSummary[]>> {
  const row = await prisma.formula.findFirst({
    where: { id: formulaId, deletedAt: null },
    select: { id: true, workspaceId: true },
  });
  if (!row) return { error: "NOT_FOUND", message: "Formula not found" };

  const allowed = await canReadFormula(prisma, userId, row);
  if (!allowed) return { error: "NOT_FOUND", message: "Formula not found" };

  const versions = await prisma.formulaVersion.findMany({
    where: { formulaId },
    include: { createdBy: CREATED_BY_SELECT },
    orderBy: { version: "desc" },
  });

  return {
    data: versions.map((v) => ({
      id: v.id,
      formulaId: v.formulaId,
      version: v.version,
      readsPlatformData: v.readsPlatformData,
      createdBy: { id: v.createdBy.id, name: v.createdBy.name ?? "" },
      createdAt: v.createdAt.toISOString(),
    })),
  };
}

type RunFormulaOptions = {
  redis?: import("./formula-cache.js").CacheRedis;
  ip?: string | null;
};

/** Run the saved current version as the caller (page embed / manage panel). */
export async function runFormula(
  prisma: PrismaClient,
  callerUserId: string,
  formulaId: string,
  variables: Record<string, unknown>,
  opts?: RunFormulaOptions,
): Promise<ServiceResult<PreviewFormulaResult>> {
  const row = await prisma.formula.findFirst({
    where: { id: formulaId, deletedAt: null },
  });
  if (!row) return { error: "NOT_FOUND", message: "Formula not found" };

  const allowed = await canReadFormula(prisma, callerUserId, row);
  if (!allowed) return { error: "NOT_FOUND", message: "Formula not found" };

  const endpoint = await loadFormulaForRun(prisma, formulaId);
  if (!endpoint) return { error: "NOT_FOUND", message: "Formula not found" };

  const result = await runPublishedFormula(prisma, endpoint, variables, {
    source: "page",
    callerUserId,
    redis: opts?.redis,
    ip: opts?.ip,
    failClosedOnDataAccess: false,
  });

  if (isServiceError(result)) {
    return result;
  }

  const payload = result.data;
  if ("error" in payload) {
    return { data: payload };
  }

  return { data: { output: payload.output } };
}

export async function acknowledgePublicFormula(
  prisma: PrismaClient,
  userId: string,
  id: string,
  socketService?: SocketService | null,
): Promise<ServiceResult<FormulaDTO>> {
  const row = await prisma.formula.findFirst({
    where: { id, deletedAt: null },
    include: { createdBy: CREATED_BY_SELECT },
  });
  if (!row) return { error: "NOT_FOUND", message: "Formula not found" };

  const allowed = await canEditFormula(prisma, userId, row);
  if (!allowed) {
    const canView = await canReadFormula(prisma, userId, row);
    if (!canView) return { error: "NOT_FOUND", message: "Formula not found" };
    return { error: "FORBIDDEN", message: "You do not have permission to acknowledge public exposure" };
  }

  // Spec 078 R25/T165 — acknowledging public exposure makes the formula
  // anonymously callable, so it needs the dataApis plan capability.
  const capGate = await assertCapability(prisma, { workspaceId: row.workspaceId }, "dataApis", {
    actorUserId: userId,
  });
  if (!capGate.ok) return capGate.error;

  if (row.readsPlatformData) {
    return {
      error: "CONFLICT",
      message: "Data-reading formulas cannot be exposed publicly",
    };
  }

  const updated = await prisma.formula.update({
    where: { id },
    data: { publicAcknowledgedAt: new Date(), accessMode: "public" },
    include: { createdBy: CREATED_BY_SELECT },
  });

  notifyFormulaUpdated(socketService, updated.id, updated.workspaceId);
  return { data: rowToDTO(updated) };
}

export async function purgeFormulaCache(
  prisma: PrismaClient,
  userId: string,
  id: string,
  socketService?: SocketService | null,
): Promise<ServiceResult<FormulaDTO>> {
  const row = await prisma.formula.findFirst({
    where: { id, deletedAt: null },
    include: { createdBy: CREATED_BY_SELECT },
  });
  if (!row) return { error: "NOT_FOUND", message: "Formula not found" };

  const allowed = await canEditFormula(prisma, userId, row);
  if (!allowed) {
    const canView = await canReadFormula(prisma, userId, row);
    if (!canView) return { error: "NOT_FOUND", message: "Formula not found" };
    return { error: "FORBIDDEN", message: "You do not have permission to purge this formula cache" };
  }

  const updated = await prisma.formula.update({
    where: { id },
    data: { cachePurgedAt: new Date() },
    include: { createdBy: CREATED_BY_SELECT },
  });

  notifyFormulaUpdated(socketService, updated.id, updated.workspaceId);
  return { data: rowToDTO(updated) };
}

// Re-export derivation helpers for tests.
export { deriveDataDependenciesFromTemplate, deriveReadsPlatformData };
