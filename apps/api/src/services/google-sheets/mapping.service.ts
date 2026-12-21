/**
 * CRUD on IntegrationMapping for Google Sheets.
 *
 * Handles: create pull/push, list, get, update, pause, resume, delete, reassign.
 * Registers / removes BullMQ repeatable jobs on every state change.
 */
import type { PrismaClient } from "@prisma/client";
import type {
  GoogleSheetsMapping,
  PullMappingConfig,
  PushMappingConfig,
  GoogleSheetsMappingConfig,
  SyncRunStatus,
} from "@axon/shared-types";
import type { ServiceResult } from "../../lib/service-result.js";
import { isActiveWorkspaceMember } from "../../lib/workspace-guard.js";
import { hasCapability } from "../permission-resolver.service.js";
import {
  addRepeatableSync,
  removeRepeatableSync,
  enqueueImmediateSync,
} from "./queue.js";

type MappingRow = {
  id: string;
  integrationId: string;
  direction: string;
  config: unknown;
  status: string;
  lastSyncAt: Date | null;
  lastSyncStatus: string | null;
  createdAt: Date;
  updatedAt: Date;
};

function toMapping(
  row: MappingRow,
  createdById: string,
  lastSyncRowsIn: number | null = null,
  lastSyncRowsOut: number | null = null,
): GoogleSheetsMapping {
  return {
    id: row.id,
    integrationId: row.integrationId,
    direction: row.direction.toLowerCase() === "inbound" ? "pull" : "push",
    status: row.status as GoogleSheetsMapping["status"],
    config: row.config as GoogleSheetsMappingConfig,
    lastSyncAt: row.lastSyncAt ? row.lastSyncAt.toISOString() : null,
    lastSyncStatus: row.lastSyncStatus as SyncRunStatus | null,
    lastSyncRowsIn,
    lastSyncRowsOut,
    createdById,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

// ─── list / get ─────────────────────────────────────────────

/**
 * `userId` is required from the route that takes the workspaceId off the
 * QUERY (the URL guard cannot see it, spec 078 §2 rule 5): the caller must be
 * an ACTIVE member of the named workspace, then hold the §2a right
 * `manage_integrations`. A stranger gets the same NOT_FOUND as a missing row;
 * a member without the right gets FORBIDDEN. Existing callers that omit
 * `userId` keep today's behaviour (they are already caller-scoped).
 */
export async function listMappings(
  prisma: PrismaClient,
  workspaceId: string,
  userId?: string,
): Promise<ServiceResult<GoogleSheetsMapping[]>> {
  if (userId !== undefined) {
    if (!(await isActiveWorkspaceMember(prisma, workspaceId, userId))) {
      return { error: "NOT_FOUND", message: "Not found" };
    }
    if (!(await hasCapability(prisma, userId, workspaceId, "manage_integrations"))) {
      return { error: "FORBIDDEN", message: "You do not have permission to do this" };
    }
  }
  const integration = await prisma.integration.findFirst({
    where: { workspaceId, provider: "GOOGLE_SHEETS", isActive: true },
  });
  if (!integration) return { data: [] };
  const rows = await prisma.integrationMapping.findMany({
    where: { integrationId: integration.id },
    orderBy: { updatedAt: "desc" },
  });
  return {
    data: rows.map((r) => toMapping(r as unknown as MappingRow, integration.createdById)),
  };
}

export async function getMapping(
  prisma: PrismaClient,
  mappingId: string,
): Promise<ServiceResult<GoogleSheetsMapping>> {
  const row = await prisma.integrationMapping.findUnique({
    where: { id: mappingId },
    include: { integration: true },
  });
  if (!row) return { error: "NOT_FOUND", message: "Mapping not found" };
  return {
    data: toMapping(row as unknown as MappingRow, row.integration.createdById),
  };
}

// ─── create ─────────────────────────────────────────────────

export async function createPullMapping(
  prisma: PrismaClient,
  input: {
    workspaceId: string;
    userId: string;
    config: PullMappingConfig;
  },
): Promise<ServiceResult<GoogleSheetsMapping>> {
  const err = validatePullConfig(input.config);
  if (err) return { error: "VALIDATION", message: err };

  // Body-borne ids — the URL guard cannot see them (spec 078 §2 rule 5):
  // membership of the workspace named in the BODY is the floor, then the §2a
  // right. `userId` is the caller (the route passes request.user.id).
  if (!(await isActiveWorkspaceMember(prisma, input.workspaceId, input.userId))) {
    return { error: "NOT_FOUND", message: "Not found" };
  }
  if (!(await hasCapability(prisma, input.userId, input.workspaceId, "manage_integrations"))) {
    return { error: "FORBIDDEN", message: "You do not have permission to do this" };
  }

  const integration = await prisma.integration.findFirst({
    where: {
      workspaceId: input.workspaceId,
      provider: "GOOGLE_SHEETS",
      isActive: true,
      createdById: input.userId,
    },
  });
  if (!integration) {
    return { error: "NO_INTEGRATION", message: "Connect Google Sheets first" };
  }

  const conflict = await findMappingConflict(prisma, integration.id, input.config);
  if (conflict) {
    return {
      error: "MAPPING_CONFLICT",
      message: "A mapping already exists for this spreadsheet tab and table",
    };
  }

  // The lookup is scoped to the body-named workspace, so a target table from
  // ANOTHER workspace is refused here exactly like a missing one (404, not a
  // 400 that would confirm the id exists somewhere).
  const table = await prisma.baseTable.findFirst({
    where: {
      id: input.config.targetBaseTableId,
      workspaceId: input.workspaceId,
      deletedAt: null,
    },
  });
  if (!table) return { error: "NOT_FOUND", message: "Target BaseTable not found" };

  const row = await prisma.integrationMapping.create({
    data: {
      integrationId: integration.id,
      direction: "INBOUND",
      sourceEntity: `${input.config.spreadsheetId}:${input.config.sheetId}`,
      targetEntity: `base_table:${input.config.targetBaseTableId}`,
      fieldMap: {} as unknown as object,
      config: input.config as unknown as object,
      status: "active",
    },
  });

  await addRepeatableSync(row.id, input.config.intervalMinutes);
  await enqueueImmediateSync(row.id);

  return {
    data: toMapping(row as unknown as MappingRow, integration.createdById),
  };
}

export async function createPushMapping(
  prisma: PrismaClient,
  input: { workspaceId: string; userId: string; config: PushMappingConfig },
): Promise<ServiceResult<GoogleSheetsMapping>> {
  void prisma;
  void input;
  return { error: "NOT_IMPLEMENTED", message: "Push mappings are implemented in US2" };
}

// ─── update / delete / pause / resume ───────────────────────

export async function updateMapping(
  prisma: PrismaClient,
  mappingId: string,
  patch: {
    intervalMinutes?: number;
    onMissing?: "keep" | "soft_delete";
    columnMap?: PullMappingConfig["columnMap"];
    keyColumnIndex?: number;
  },
): Promise<ServiceResult<GoogleSheetsMapping>> {
  const existing = await prisma.integrationMapping.findUnique({
    where: { id: mappingId },
    include: { integration: true },
  });
  if (!existing) return { error: "NOT_FOUND", message: "Mapping not found" };
  const config = existing.config as unknown as GoogleSheetsMappingConfig;
  if (!config || config.kind !== "pull") {
    return { error: "VALIDATION", message: "Only pull mappings can be updated in v1" };
  }

  const newConfig: PullMappingConfig = {
    ...config,
    intervalMinutes: patch.intervalMinutes ?? config.intervalMinutes,
    onMissing: patch.onMissing ?? config.onMissing,
    columnMap: patch.columnMap ?? config.columnMap,
    keyColumnIndex: patch.keyColumnIndex ?? config.keyColumnIndex,
  };

  const validationError = validatePullConfig(newConfig);
  if (validationError) return { error: "VALIDATION", message: validationError };

  const updated = await prisma.integrationMapping.update({
    where: { id: mappingId },
    data: { config: newConfig as unknown as object },
  });

  if (patch.intervalMinutes && patch.intervalMinutes !== config.intervalMinutes) {
    await removeRepeatableSync(mappingId, config.intervalMinutes);
    await addRepeatableSync(mappingId, newConfig.intervalMinutes);
  }

  return {
    data: toMapping(updated as unknown as MappingRow, existing.integration.createdById),
  };
}

export async function pauseMapping(
  prisma: PrismaClient,
  mappingId: string,
): Promise<ServiceResult<GoogleSheetsMapping>> {
  const existing = await prisma.integrationMapping.findUnique({
    where: { id: mappingId },
    include: { integration: true },
  });
  if (!existing) return { error: "NOT_FOUND", message: "Mapping not found" };
  const config = existing.config as unknown as GoogleSheetsMappingConfig;
  await removeRepeatableSync(mappingId, config.intervalMinutes);
  const updated = await prisma.integrationMapping.update({
    where: { id: mappingId },
    data: { status: "paused" },
  });
  return {
    data: toMapping(updated as unknown as MappingRow, existing.integration.createdById),
  };
}

export async function resumeMapping(
  prisma: PrismaClient,
  mappingId: string,
): Promise<ServiceResult<GoogleSheetsMapping>> {
  const existing = await prisma.integrationMapping.findUnique({
    where: { id: mappingId },
    include: { integration: true },
  });
  if (!existing) return { error: "NOT_FOUND", message: "Mapping not found" };
  const config = existing.config as unknown as GoogleSheetsMappingConfig;
  await addRepeatableSync(mappingId, config.intervalMinutes);
  const updated = await prisma.integrationMapping.update({
    where: { id: mappingId },
    data: { status: "active" },
  });
  return {
    data: toMapping(updated as unknown as MappingRow, existing.integration.createdById),
  };
}

export async function deleteMapping(
  prisma: PrismaClient,
  mappingId: string,
): Promise<ServiceResult<{ mappingId: string; integrationId: string }>> {
  const existing = await prisma.integrationMapping.findUnique({
    where: { id: mappingId },
  });
  if (!existing) return { error: "NOT_FOUND", message: "Mapping not found" };
  const config = existing.config as unknown as GoogleSheetsMappingConfig;
  if (config?.intervalMinutes) {
    await removeRepeatableSync(mappingId, config.intervalMinutes);
  }
  await prisma.integrationMapping.delete({ where: { id: mappingId } });
  return { data: { mappingId, integrationId: existing.integrationId } };
}

export async function syncNow(mappingId: string): Promise<ServiceResult<{ enqueuedAt: string }>> {
  await enqueueImmediateSync(mappingId);
  return { data: { enqueuedAt: new Date().toISOString() } };
}

// ─── validation helpers ─────────────────────────────────────

function validatePullConfig(config: PullMappingConfig): string | null {
  if (config.kind !== "pull") return "config.kind must be 'pull'";
  if (!config.spreadsheetId) return "spreadsheetId required";
  if (!config.sheetTitleSnapshot) return "sheetTitleSnapshot required";
  if (!config.targetBaseTableId) return "targetBaseTableId required";
  if (config.intervalMinutes < 5 || config.intervalMinutes > 1440 || config.intervalMinutes % 5 !== 0) {
    return "intervalMinutes must be a multiple of 5 between 5 and 1440";
  }
  if (config.maxRows <= 0 || config.maxRows > 50_000) {
    return "maxRows must be between 1 and 50000";
  }
  if (config.onMissing !== "keep" && config.onMissing !== "soft_delete") {
    return "onMissing must be 'keep' or 'soft_delete'";
  }
  if (!Array.isArray(config.columnMap) || config.columnMap.length === 0) {
    return "columnMap must have at least one entry";
  }
  const keyMapped = config.columnMap.some((c) => c.columnIndex === config.keyColumnIndex);
  if (!keyMapped) return "keyColumnIndex must reference a mapped column";
  return null;
}

async function findMappingConflict(
  prisma: PrismaClient,
  integrationId: string,
  config: PullMappingConfig,
): Promise<boolean> {
  const rows = await prisma.integrationMapping.findMany({
    where: { integrationId },
  });
  return rows.some((r) => {
    const c = r.config as unknown as GoogleSheetsMappingConfig;
    if (!c || c.kind !== "pull") return false;
    return (
      c.spreadsheetId === config.spreadsheetId &&
      c.sheetId === config.sheetId &&
      c.targetBaseTableId === config.targetBaseTableId
    );
  });
}
