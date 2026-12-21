import type { PrismaClient, Prisma } from "@prisma/client";
import type {
  ColumnConfigDTO,
  ViewColumnsDTO,
  BoardDefaultsDTO,
  SaveColumnsInput,
  SaveBoardDefaultsInput,
} from "@axon/shared-types";
import type { ServiceResult } from "../lib/service-result.js";

// ─── Constants ───────────────────────────────────────────────

const BUILTIN_COLUMNS: { key: string; label: string; visible: boolean }[] = [
  { key: "title", label: "Title", visible: true },
  { key: "status", label: "Status", visible: true },
  { key: "priority", label: "Priority", visible: true },
  { key: "assignee", label: "Assignee", visible: true },
  { key: "dueDate", label: "Due Date", visible: true },
  { key: "startDate", label: "Start Date", visible: false },
  { key: "tags", label: "Tags", visible: false },
  { key: "createdAt", label: "Created", visible: false },
  { key: "updatedAt", label: "Updated", visible: false },
  { key: "estimate", label: "Estimate", visible: false },
];

const DEFAULT_BOARD_DEFAULTS: BoardDefaultsDTO = {
  sections: [{ name: "To Do", color: "#888884", order: 0 }],
};

// ─── Helpers ─────────────────────────────────────────────────

function isAdminOrOwner(role: string): boolean {
  return role === "OWNER" || role === "ADMIN";
}

type ColumnOverride = { key: string; visible: boolean; width?: number };

function buildColumns(
  customFields: { id: string; name: string; type: string }[],
  overrides: ColumnOverride[] | null,
): ColumnConfigDTO[] {
  // Start with built-in columns
  const allColumns: ColumnConfigDTO[] = BUILTIN_COLUMNS.map((col) => ({
    key: col.key,
    label: col.label,
    visible: col.visible,
    type: "builtin" as const,
  }));

  // Add custom fields
  for (const cf of customFields) {
    allColumns.push({
      key: `cf_${cf.id}`,
      label: cf.name,
      visible: false,
      type: "custom",
      fieldType: cf.type,
    });
  }

  if (!overrides || overrides.length === 0) {
    return allColumns;
  }

  // Build a lookup from overrides
  const overrideMap = new Map<string, ColumnOverride>();
  for (const o of overrides) {
    overrideMap.set(o.key, o);
  }

  // Apply visibility/width from overrides
  for (const col of allColumns) {
    const override = overrideMap.get(col.key);
    if (override) {
      col.visible = override.visible;
      if (override.width !== undefined) {
        col.width = override.width;
      }
    }
  }

  // Reorder: put overridden columns first in override order, then the rest
  const ordered: ColumnConfigDTO[] = [];
  const remaining = new Map<string, ColumnConfigDTO>();
  for (const col of allColumns) {
    remaining.set(col.key, col);
  }

  for (const o of overrides) {
    const col = remaining.get(o.key);
    if (col) {
      ordered.push(col);
      remaining.delete(o.key);
    }
  }

  // Append any columns not in overrides
  for (const col of remaining.values()) {
    ordered.push(col);
  }

  return ordered;
}

// ─── Service Functions ───────────────────────────────────────

export async function getColumns(
  prisma: PrismaClient,
  viewId: string,
  userId: string,
): Promise<ServiceResult<ViewColumnsDTO>> {
  const view = await prisma.projectView.findUnique({
    where: { id: viewId },
    select: { id: true, projectId: true, config: true },
  });
  if (!view) return { error: "NOT_FOUND", message: "View not found" };

  // Verify user has access to the project's workspace
  const project = await prisma.project.findUnique({
    where: { id: view.projectId },
    select: { id: true, workspaceId: true },
  });
  if (!project) return { error: "NOT_FOUND", message: "View not found" };

  const member = await prisma.workspaceMember.findUnique({
    where: {
      workspaceId_userId: { workspaceId: project.workspaceId, userId },
      isActive: true,
      workspace: { deletedAt: null },
      user: { deletedAt: null },
    },
  });
  if (!member) return { error: "NOT_FOUND", message: "View not found" };

  // Get custom fields for the project
  const customFields = await prisma.customField.findMany({
    where: { projectId: view.projectId },
    select: { id: true, name: true, type: true },
    orderBy: { sortOrder: "asc" },
  });

  // Check for user-specific preference
  const userPref = await prisma.userViewPreference.findUnique({
    where: { userId_viewId: { userId, viewId } },
  });

  let overrides: ColumnOverride[] | null = null;

  if (userPref) {
    overrides = userPref.columns as ColumnOverride[];
  } else {
    // Fall back to view's default config
    const config = view.config as Record<string, unknown> | null;
    if (config && Array.isArray(config.columns)) {
      overrides = config.columns as ColumnOverride[];
    }
  }

  const columns = buildColumns(customFields, overrides);
  return { data: { columns } };
}

export async function saveUserColumns(
  prisma: PrismaClient,
  viewId: string,
  userId: string,
  data: SaveColumnsInput,
): Promise<ServiceResult<unknown>> {
  const view = await prisma.projectView.findUnique({
    where: { id: viewId },
    select: { id: true, projectId: true },
  });
  if (!view) return { error: "NOT_FOUND", message: "View not found" };

  const project = await prisma.project.findUnique({
    where: { id: view.projectId },
    select: { workspaceId: true },
  });
  if (!project) return { error: "NOT_FOUND", message: "View not found" };

  const member = await prisma.workspaceMember.findUnique({
    where: {
      workspaceId_userId: { workspaceId: project.workspaceId, userId },
      isActive: true,
      workspace: { deletedAt: null },
      user: { deletedAt: null },
    },
  });
  if (!member) return { error: "NOT_FOUND", message: "View not found" };

  const pref = await prisma.userViewPreference.upsert({
    where: { userId_viewId: { userId, viewId } },
    create: {
      userId,
      viewId,
      columns: data.columns as unknown as Prisma.InputJsonValue,
    },
    update: {
      columns: data.columns as unknown as Prisma.InputJsonValue,
    },
  });

  return { data: pref };
}

export async function saveDefaultColumns(
  prisma: PrismaClient,
  viewId: string,
  userId: string,
  data: SaveColumnsInput,
): Promise<ServiceResult<unknown>> {
  const view = await prisma.projectView.findUnique({
    where: { id: viewId },
    select: { id: true, projectId: true, config: true },
  });
  if (!view) return { error: "NOT_FOUND", message: "View not found" };

  const project = await prisma.project.findUnique({
    where: { id: view.projectId },
    select: { workspaceId: true },
  });
  if (!project) return { error: "NOT_FOUND", message: "View not found" };

  const member = await prisma.workspaceMember.findUnique({
    where: {
      workspaceId_userId: { workspaceId: project.workspaceId, userId },
      isActive: true,
      workspace: { deletedAt: null },
      user: { deletedAt: null },
    },
  });
  if (!member) return { error: "NOT_FOUND", message: "View not found" };

  if (!isAdminOrOwner(member.role)) {
    return { error: "FORBIDDEN", message: "Only admins and owners can set default columns" };
  }

  const existingConfig = (view.config as Record<string, unknown>) ?? {};
  const updatedConfig = { ...existingConfig, columns: data.columns };

  const updated = await prisma.projectView.update({
    where: { id: viewId },
    data: { config: updatedConfig as unknown as Prisma.InputJsonValue },
  });

  return { data: updated };
}

export async function getBoardDefaults(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
): Promise<ServiceResult<BoardDefaultsDTO>> {
  const member = await prisma.workspaceMember.findUnique({
    where: {
      workspaceId_userId: { workspaceId, userId },
      isActive: true,
      workspace: { deletedAt: null },
      user: { deletedAt: null },
    },
  });
  if (!member) return { error: "NOT_FOUND", message: "Workspace not found" };

  const workspace = await prisma.workspace.findUnique({
    where: { id: workspaceId },
    select: { boardDefaults: true },
  });
  if (!workspace) return { error: "NOT_FOUND", message: "Workspace not found" };

  if (!workspace.boardDefaults) {
    return { data: DEFAULT_BOARD_DEFAULTS };
  }

  return { data: workspace.boardDefaults as unknown as BoardDefaultsDTO };
}

export async function saveBoardDefaults(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  data: SaveBoardDefaultsInput,
): Promise<ServiceResult<BoardDefaultsDTO>> {
  const member = await prisma.workspaceMember.findUnique({
    where: {
      workspaceId_userId: { workspaceId, userId },
      isActive: true,
      workspace: { deletedAt: null },
      user: { deletedAt: null },
    },
  });
  if (!member) return { error: "NOT_FOUND", message: "Workspace not found" };

  if (!isAdminOrOwner(member.role)) {
    return { error: "FORBIDDEN", message: "Only admins and owners can set board defaults" };
  }

  const defaults: BoardDefaultsDTO = { sections: data.sections };

  await prisma.workspace.update({
    where: { id: workspaceId },
    data: { boardDefaults: defaults as unknown as Prisma.InputJsonValue },
  });

  return { data: defaults };
}
