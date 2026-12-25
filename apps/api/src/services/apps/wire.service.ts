// AppWire CRUD service with cycle detection (feature 056-app-builder).
//
// createWire / updateWire / deleteWire — straightforward CRUD with validation.
// validateWireGraph — pure-JS topological-sort cycle detection over wires for
// one app, called inside every mutation to enforce FR-006.
// previewDispatch — given a hypothetical trigger, returns the wires that would
// fire (used by the WireEditor UI's "this wire fires when X happens" hint).

import { Prisma, type MemberRole, type PrismaClient } from "@prisma/client";
import type {
  AppWire,
  CreateWireInput,
  TriggerType,
  ActionType,
  UpdateWireInput,
} from "@axon/shared-types";
import { canEditApp, canViewApp } from "./permissions.js";
import { emitAppEvent } from "./socket-emit.js";
import type { SocketService } from "../../lib/socket-service.js";
import { checkWireCondition } from "../../lib/workflow/wire-condition.js";
import { wireCapabilityRefusal } from "../workflow/authority.service.js";
import { appReader, CLOSED_REFUSED, openParts, partsOfWire, seenWire, type AppReader, type SeenWire } from "./parts.js";

export type CallerCtx = { userId: string; role: MemberRole };

export type WireError =
  | { code: "NOT_FOUND"; message: string }
  | { code: "FORBIDDEN"; message: string }
  | { code: "VALIDATION_ERROR"; message: string }
  | { code: "WIRE_CYCLE_DETECTED"; message: string; cycle: string[] }
  | { code: "PRIMARY_ACTION_CONFLICT"; message: string };

export type WireResult<T> = { ok: true; data: T } | { ok: false; error: WireError };

const VALID_TRIGGER_TYPES = new Set<string>([
  "task.created",
  "task.status_changed",
  "task.assigned",
  "task.due_date_approaching",
  "task.overdue",
  "task.completed",
  "task.priority_changed",
  "section.task_entered",
  "checklist.all_completed",
  "schedule.cron",
  "integration.event_received",
  "webhook.received",
  "form.submitted",
  "form_process.instance_completed",
  "form_process.node_entered",
  "form_process.node_completed",
  "calendar.event_created",
  "page.published",
] satisfies TriggerType[] as never);

const VALID_ACTION_TYPES = new Set<string>([
  "task.set_status",
  "task.set_assignee",
  "task.set_priority",
  "task.set_due_date",
  "task.move_section",
  "task.move_project",
  "task.create",
  "task.create_subtask",
  "notification.send",
  "email.send",
  "webhook.deliver",
  "integration.push",
  "workflow.run",
  "conditional_branch",
  "project.create_from_template",
  "form_process.start",
  "calendar.create_event",
  "page.create",
] satisfies ActionType[] as never);

const VALID_POINTER_FIELDS = new Set<string>([
  "formSubmissionId",
  "projectId",
  "processInstanceId",
  "calendarEventIds",
  "pageId",
]);

// ---------------------------------------------------------------------------
// Wire conversion
// ---------------------------------------------------------------------------

type WireRow = {
  id: string;
  appId: string;
  sourceComponentId: string | null;
  sourceEvent: string;
  condition: unknown;
  targetComponentId: string | null;
  targetAction: string;
  actionConfig: unknown;
  populatesInstancePointer: boolean;
  instancePointerField: string | null;
  isPrimaryActionWire: boolean;
  sortOrder: number;
  enabled: boolean;
  createdAt: Date;
  updatedAt: Date;
};

function rowToWire(row: WireRow): AppWire {
  return {
    id: row.id,
    appId: row.appId,
    sourceComponentId: row.sourceComponentId,
    sourceEvent: row.sourceEvent,
    condition: (row.condition ?? null) as Record<string, unknown> | null,
    targetComponentId: row.targetComponentId,
    targetAction: row.targetAction,
    actionConfig: (row.actionConfig ?? {}) as Record<string, unknown>,
    populatesInstancePointer: row.populatesInstancePointer,
    instancePointerField: row.instancePointerField,
    isPrimaryActionWire: row.isPrimaryActionWire,
    sortOrder: row.sortOrder,
    enabled: row.enabled,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

// ---------------------------------------------------------------------------
// Cycle detection — topological sort over the wire graph
// ---------------------------------------------------------------------------

/**
 * Build a directed graph: for each wire with both source and target component
 * ids, edge from source -> target. Run iterative DFS with a recursion stack
 * to detect cycles. Returns the cycle path if found.
 *
 * NOTE (T077): v1 only detects within-app cycles. Cross-app cycles (App A's
 * wire fires App B's wire which fires App A's wire) are caught at run time by
 * the recursion guard in `workflow-rule.worker.ts` (MAX_DISPATCH_DEPTH=5).
 * Static cross-app analysis is a v2 task.
 */
export function detectCycles(
  wires: Array<{ sourceComponentId: string | null; targetComponentId: string | null }>,
): { hasCycle: boolean; cycle?: string[] } {
  const adj = new Map<string, Set<string>>();
  for (const w of wires) {
    if (!w.sourceComponentId || !w.targetComponentId) continue;
    if (!adj.has(w.sourceComponentId)) adj.set(w.sourceComponentId, new Set());
    adj.get(w.sourceComponentId)!.add(w.targetComponentId);
  }

  const WHITE = 0, GRAY = 1, BLACK = 2;
  const color = new Map<string, number>();
  for (const node of adj.keys()) color.set(node, WHITE);

  function dfs(node: string, path: string[]): string[] | null {
    color.set(node, GRAY);
    path.push(node);
    const neighbors = adj.get(node);
    if (neighbors) {
      for (const next of neighbors) {
        const c = color.get(next) ?? WHITE;
        if (c === GRAY) {
          // cycle found — return the path from the cycle start
          const idx = path.indexOf(next);
          return [...path.slice(idx), next];
        }
        if (c === WHITE) {
          const result = dfs(next, path);
          if (result) return result;
        }
      }
    }
    color.set(node, BLACK);
    path.pop();
    return null;
  }

  for (const start of adj.keys()) {
    if ((color.get(start) ?? WHITE) === WHITE) {
      const cycle = dfs(start, []);
      if (cycle) return { hasCycle: true, cycle };
    }
  }
  return { hasCycle: false };
}

// ---------------------------------------------------------------------------
// App lookup + permission gate (used by every mutation)
// ---------------------------------------------------------------------------

async function loadAppForEdit(
  prisma: PrismaClient,
  appId: string,
  caller: CallerCtx,
): Promise<WireResult<{ workspaceId: string }>> {
  const app = await prisma.app.findUnique({
    where: { id: appId },
    include: {
      permissions: { where: { userId: caller.userId }, select: { userId: true, level: true } },
    },
  });
  if (!app || app.deletedAt) return { ok: false, error: { code: "NOT_FOUND", message: "App not found" } };
  const ctx = { createdById: app.createdById, editScope: app.editScope, useScope: app.useScope };
  if (!canViewApp({ userId: caller.userId, role: caller.role }, ctx, app.permissions)) {
    return { ok: false, error: { code: "NOT_FOUND", message: "App not found" } };
  }
  if (!canEditApp({ userId: caller.userId, role: caller.role }, ctx, app.permissions)) {
    return { ok: false, error: { code: "FORBIDDEN", message: "You don't have permission to edit this app" } };
  }
  return { ok: true, data: { workspaceId: app.workspaceId } };
}

// ---------------------------------------------------------------------------
// Validation helpers
// ---------------------------------------------------------------------------

/**
 * The components a wire cannot start from. The publisher matches an event to a source component by
 * the primitive the event names, and no event names a WORKFLOW or a PAGE: such a wire would never run.
 */
const NO_EVENT_SOURCE_KINDS: ReadonlySet<string> = new Set(["WORKFLOW", "PAGE"]);

/** Why a source component cannot be used, or null when it can (it belongs to the app and has an event). */
async function sourceProblem(prisma: PrismaClient, appId: string, sourceComponentId: string): Promise<WireError | null> {
  const component = await prisma.appComponent.findFirst({
    where: { id: sourceComponentId, appId },
    select: { kind: true },
  });
  if (!component) return { code: "VALIDATION_ERROR", message: "sourceComponentId does not belong to this app" };
  if (NO_EVENT_SOURCE_KINDS.has(component.kind)) {
    return {
      code: "VALIDATION_ERROR",
      message: `a wire cannot start from a ${component.kind} component: no event names that kind of component, so the wire would never run`,
    };
  }
  return null;
}

function validateWireShape(input: Partial<CreateWireInput>): WireError | null {
  if (input.sourceEvent !== undefined && !VALID_TRIGGER_TYPES.has(input.sourceEvent)) {
    return { code: "VALIDATION_ERROR", message: `sourceEvent '${input.sourceEvent}' is not a valid TriggerType` };
  }
  if (input.targetAction !== undefined && !VALID_ACTION_TYPES.has(input.targetAction)) {
    return { code: "VALIDATION_ERROR", message: `targetAction '${input.targetAction}' is not a valid ActionType` };
  }
  if (input.populatesInstancePointer && (!input.instancePointerField || !VALID_POINTER_FIELDS.has(input.instancePointerField))) {
    return {
      code: "VALIDATION_ERROR",
      message: "instancePointerField required when populatesInstancePointer=true; must be one of formSubmissionId/projectId/processInstanceId/calendarEventIds/pageId",
    };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Create wire
// ---------------------------------------------------------------------------

export async function createWire(
  prisma: PrismaClient,
  socketService: SocketService | null,
  appId: string,
  input: CreateWireInput,
  caller: CallerCtx,
): Promise<WireResult<AppWire>> {
  const guard = await loadAppForEdit(prisma, appId, caller);
  if (!guard.ok) return guard;
  const { workspaceId } = guard.data;

  // Required fields
  if (!input.sourceEvent) return { ok: false, error: { code: "VALIDATION_ERROR", message: "sourceEvent required" } };
  if (!input.targetAction) return { ok: false, error: { code: "VALIDATION_ERROR", message: "targetAction required" } };

  const shape = validateWireShape(input);
  if (shape) return { ok: false, error: shape };

  // I4: the person saving must hold the capability the action needs. The wire then runs as the app's creator.
  const lacks = await wireCapabilityRefusal(
    { prisma, ownerId: caller.userId, workspaceId },
    input.targetAction,
    input.actionConfig,
  );
  if (lacks !== null) return { ok: false, error: { code: "VALIDATION_ERROR", message: lacks } };

  // Verify source/target components belong to this app (if set)
  if (input.sourceComponentId) {
    const problem = await sourceProblem(prisma, appId, input.sourceComponentId);
    if (problem) return { ok: false, error: problem };
  }
  const condition = checkWireCondition(input.condition);
  if (!condition.ok) return { ok: false, error: { code: "VALIDATION_ERROR", message: condition.message } };
  if (input.targetComponentId) {
    const tc = await prisma.appComponent.findFirst({ where: { id: input.targetComponentId, appId }, select: { id: true } });
    if (!tc) return { ok: false, error: { code: "VALIDATION_ERROR", message: "targetComponentId does not belong to this app" } };
  }

  // Only one wire per app can be the primary-action wire
  if (input.isPrimaryActionWire) {
    const existingPrimary = await prisma.appWire.findFirst({ where: { appId, isPrimaryActionWire: true }, select: { id: true } });
    if (existingPrimary) {
      return { ok: false, error: { code: "PRIMARY_ACTION_CONFLICT", message: "another wire is already marked as the primary action wire" } };
    }
  }

  // Cycle detection — check the proposed graph (current wires + new one)
  const currentWires = await prisma.appWire.findMany({
    where: { appId },
    select: { sourceComponentId: true, targetComponentId: true },
  });
  const proposed = [
    ...currentWires,
    { sourceComponentId: input.sourceComponentId ?? null, targetComponentId: input.targetComponentId ?? null },
  ];
  const cycleCheck = detectCycles(proposed);
  if (cycleCheck.hasCycle) {
    return {
      ok: false,
      error: {
        code: "WIRE_CYCLE_DETECTED",
        message: "saving this wire would introduce a cycle in the app's wire graph",
        cycle: cycleCheck.cycle ?? [],
      },
    };
  }

  // Find next sort order
  const max = await prisma.appWire.findFirst({
    where: { appId },
    orderBy: { sortOrder: "desc" },
    select: { sortOrder: true },
  });
  const sortOrder = (max?.sortOrder ?? 0) + 1;

  const row = await prisma.appWire.create({
    data: {
      appId,
      sourceComponentId: input.sourceComponentId ?? null,
      sourceEvent: input.sourceEvent,
      condition: condition.group === null ? Prisma.DbNull : (condition.group as never),
      targetComponentId: input.targetComponentId ?? null,
      targetAction: input.targetAction,
      actionConfig: (input.actionConfig ?? {}) as never,
      populatesInstancePointer: input.populatesInstancePointer ?? false,
      instancePointerField: input.instancePointerField ?? null,
      isPrimaryActionWire: input.isPrimaryActionWire ?? false,
      sortOrder,
    },
  });

  await prisma.app.update({
    where: { id: appId },
    data: { designVersion: { increment: 1 } },
  });

  const wire = rowToWire(row);
  emitAppEvent(socketService, "app_wire:created", { workspaceId, appId, wire: { id: wire.id } });
  return { ok: true, data: wire };
}

// ---------------------------------------------------------------------------
// Update wire
// ---------------------------------------------------------------------------

export async function updateWire(
  prisma: PrismaClient,
  socketService: SocketService | null,
  appId: string,
  wireId: string,
  input: UpdateWireInput,
  caller: CallerCtx,
): Promise<WireResult<AppWire>> {
  const guard = await loadAppForEdit(prisma, appId, caller);
  if (!guard.ok) return guard;
  const { workspaceId } = guard.data;

  const existing = await prisma.appWire.findFirst({ where: { id: wireId, appId } });
  if (!existing) return { ok: false, error: { code: "NOT_FOUND", message: "Wire not found" } };
  const parts = partsOfWire(rowToWire(existing));
  // Its settings are hidden then, so new ones would replace something the person cannot see.
  if (!parts.every(await openParts(prisma, await appReader(prisma, caller.userId, workspaceId), parts))) {
    return { ok: false, error: CLOSED_REFUSED };
  }

  const shape = validateWireShape(input);
  if (shape) return { ok: false, error: shape };

  // I4: the person saving must hold the capability the wire's action (after this edit) needs.
  const lacks = await wireCapabilityRefusal(
    { prisma, ownerId: caller.userId, workspaceId },
    input.targetAction ?? existing.targetAction,
    input.actionConfig ?? existing.actionConfig,
  );
  if (lacks !== null) return { ok: false, error: { code: "VALIDATION_ERROR", message: lacks } };

  const condition = input.condition === undefined ? undefined : checkWireCondition(input.condition);
  if (condition !== undefined && !condition.ok) {
    return { ok: false, error: { code: "VALIDATION_ERROR", message: condition.message } };
  }

  // Component-belong checks
  if (input.sourceComponentId !== undefined && input.sourceComponentId !== null) {
    const problem = await sourceProblem(prisma, appId, input.sourceComponentId);
    if (problem) return { ok: false, error: problem };
  }
  if (input.targetComponentId !== undefined && input.targetComponentId !== null) {
    const tc = await prisma.appComponent.findFirst({ where: { id: input.targetComponentId, appId }, select: { id: true } });
    if (!tc) return { ok: false, error: { code: "VALIDATION_ERROR", message: "targetComponentId does not belong to this app" } };
  }

  // Primary-action conflict
  if (input.isPrimaryActionWire === true && !existing.isPrimaryActionWire) {
    const existingPrimary = await prisma.appWire.findFirst({
      where: { appId, isPrimaryActionWire: true, id: { not: wireId } },
      select: { id: true },
    });
    if (existingPrimary) {
      return { ok: false, error: { code: "PRIMARY_ACTION_CONFLICT", message: "another wire is already marked as the primary action wire" } };
    }
  }

  // Build the proposed graph for cycle detection
  const otherWires = await prisma.appWire.findMany({
    where: { appId, id: { not: wireId } },
    select: { sourceComponentId: true, targetComponentId: true },
  });
  const newSource = input.sourceComponentId !== undefined ? input.sourceComponentId : existing.sourceComponentId;
  const newTarget = input.targetComponentId !== undefined ? input.targetComponentId : existing.targetComponentId;
  const proposed = [...otherWires, { sourceComponentId: newSource, targetComponentId: newTarget }];
  const cycleCheck = detectCycles(proposed);
  if (cycleCheck.hasCycle) {
    return {
      ok: false,
      error: {
        code: "WIRE_CYCLE_DETECTED",
        message: "this update would introduce a cycle in the app's wire graph",
        cycle: cycleCheck.cycle ?? [],
      },
    };
  }

  const data: Record<string, unknown> = {};
  const changedFields: string[] = [];
  for (const key of [
    "sourceComponentId",
    "sourceEvent",
    "targetComponentId",
    "targetAction",
    "actionConfig",
    "populatesInstancePointer",
    "instancePointerField",
    "isPrimaryActionWire",
    "enabled",
    "sortOrder",
  ] as const) {
    const v = (input as Record<string, unknown>)[key];
    if (v !== undefined) {
      data[key] = v;
      changedFields.push(key);
    }
  }
  // The condition is stored checked: no condition is a real null, not an empty object.
  if (condition !== undefined && condition.ok) {
    data["condition"] = condition.group === null ? Prisma.DbNull : condition.group;
    changedFields.push("condition");
  }

  const row = await prisma.appWire.update({ where: { id: wireId }, data });

  // Bump designVersion on structural changes (not on enable toggle alone)
  const structural = ["sourceComponentId", "sourceEvent", "targetComponentId", "targetAction", "isPrimaryActionWire"];
  if (changedFields.some((f) => structural.includes(f))) {
    await prisma.app.update({ where: { id: appId }, data: { designVersion: { increment: 1 } } });
  }

  const wire = rowToWire(row);
  emitAppEvent(socketService, "app_wire:updated", { workspaceId, appId, wire: { id: wire.id }, changedFields });
  return { ok: true, data: wire };
}

// ---------------------------------------------------------------------------
// Delete wire
// ---------------------------------------------------------------------------

export async function deleteWire(
  prisma: PrismaClient,
  socketService: SocketService | null,
  appId: string,
  wireId: string,
  caller: CallerCtx,
): Promise<WireResult<{ id: string }>> {
  const guard = await loadAppForEdit(prisma, appId, caller);
  if (!guard.ok) return guard;
  const { workspaceId } = guard.data;

  const existing = await prisma.appWire.findFirst({ where: { id: wireId, appId } });
  if (!existing) return { ok: false, error: { code: "NOT_FOUND", message: "Wire not found" } };

  await prisma.$transaction(async (tx) => {
    await tx.appWire.delete({ where: { id: wireId } });
    await tx.app.update({
      where: { id: appId },
      data: { designVersion: { increment: 1 } },
    });
  });

  emitAppEvent(socketService, "app_wire:deleted", { workspaceId, appId, wireId });
  return { ok: true, data: { id: wireId } };
}

// ---------------------------------------------------------------------------
// List
// ---------------------------------------------------------------------------

export async function listWires(prisma: PrismaClient, appId: string, reader: AppReader): Promise<SeenWire[]> {
  const rows = await prisma.appWire.findMany({
    where: { appId },
    orderBy: { sortOrder: "asc" },
  });
  const wires = rows.map(rowToWire);
  const isOpen = await openParts(prisma, reader, wires.flatMap(partsOfWire));
  return wires.map((wire) => seenWire(wire, isOpen));
}

// ---------------------------------------------------------------------------
// Preview dispatch (for the WireEditor UI hint)
// ---------------------------------------------------------------------------

export async function previewDispatch(
  prisma: PrismaClient,
  appId: string,
  sourceEvent: string,
  sourceComponentId?: string,
): Promise<{ matchingWires: Array<{ id: string; summary: string }>; wouldCreateInstance: boolean }> {
  const wires = await prisma.appWire.findMany({
    where: {
      appId,
      enabled: true,
      sourceEvent,
      ...(sourceComponentId ? { sourceComponentId } : {}),
    },
    orderBy: { sortOrder: "asc" },
  });

  return {
    matchingWires: wires.map((w) => ({
      id: w.id,
      summary: `${w.sourceEvent} → ${w.targetAction}`,
    })),
    wouldCreateInstance: wires.some((w) => w.isPrimaryActionWire),
  };
}
