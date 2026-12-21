import type { PrismaClient } from "@prisma/client";
import type { BaseField, FieldValue, ProjectedRecord } from "@axon/shared-types";
import { evaluateLeafInMemory } from "../in-memory-filter.js";
import type { SystemTableAdapter, SystemListOpts, SystemGetOpts } from "./types.js";

const RUN_FIELDS: BaseField[] = [
  mk("routineId", "Routine", "text"),
  mk("scheduledAt", "Scheduled for", "datetime", true),
  mk("startedAt", "Started at", "datetime"),
  mk("completedAt", "Completed at", "datetime"),
  mk("status", "Status", "text"),
  mk("progress", "Completed tasks", "number"),
  mk("totalTasks", "Total tasks", "number"),
];

function mk(id: string, name: string, type: BaseField["type"], isPrimary = false): BaseField {
  return {
    id,
    tableId: "system:routine_runs",
    name,
    type,
    config: { type } as BaseField["config"],
    position: 0,
    isPrimary,
    deletedAt: null,
  };
}

type RunRow = {
  id: string;
  routineId: string;
  scheduledAt: Date;
  startedAt: Date | null;
  completedAt: Date | null;
  status: string;
  createdAt: Date;
  runTasks: Array<{ isCompleted: boolean }>;
};

function toProjected(run: RunRow): ProjectedRecord {
  const total = run.runTasks.length;
  const completed = run.runTasks.filter((t) => t.isCompleted).length;
  const values: Record<string, FieldValue> = {
    routineId: run.routineId,
    scheduledAt: run.scheduledAt.toISOString(),
    startedAt: run.startedAt ? run.startedAt.toISOString() : null,
    completedAt: run.completedAt ? run.completedAt.toISOString() : null,
    status: run.status,
    progress: completed,
    totalTasks: total,
  };
  return {
    id: run.id,
    sourceRef: { kind: "system", id: "routine_runs" },
    values,
    isReadOnly: true,
    createdAt: run.createdAt.toISOString(),
    updatedAt: (run.startedAt ?? run.createdAt).toISOString(),
  };
}

export const routineRunsAdapter: SystemTableAdapter = {
  key: "routine_runs",
  getFields: () => RUN_FIELDS,

  async list(prisma: PrismaClient, opts: SystemListOpts) {
    // Permission: restrict to routines whose workspace the user is a member of.
    const membership = await prisma.workspaceMember.findFirst({
      where: { workspaceId: opts.workspaceId, userId: opts.userId, isActive: true, workspace: { deletedAt: null } },
      select: { id: true },
    });
    if (!membership) return { items: [], nextCursor: null };

    const limit = Math.min(opts.limit * 2, 500);
    const runs = await prisma.routineRun.findMany({
      where: {
        routine: { workspaceId: opts.workspaceId },
      },
      include: { runTasks: { select: { isCompleted: true } } },
      orderBy: { scheduledAt: "desc" },
      take: limit,
    });

    let projected = runs.map(toProjected);

    if (opts.filter && opts.filter.children.length > 0) {
      projected = projected.filter((record) =>
        opts.filter!.children.every((leaf) => evaluateLeafInMemory(leaf, record)),
      );
    }

    let start = 0;
    if (opts.cursor) {
      const idx = projected.findIndex((r) => r.id === opts.cursor);
      start = idx >= 0 ? idx + 1 : 0;
    }
    const page = projected.slice(start, start + opts.limit);
    const nextCursor =
      start + opts.limit < projected.length ? page[page.length - 1]!.id : null;
    return { items: page, nextCursor };
  },

  async get(prisma: PrismaClient, opts: SystemGetOpts) {
    const membership = await prisma.workspaceMember.findFirst({
      where: { workspaceId: opts.workspaceId, userId: opts.userId, isActive: true, workspace: { deletedAt: null } },
      select: { id: true },
    });
    if (!membership) return null;
    const run = await prisma.routineRun.findFirst({
      where: {
        id: opts.recordId,
        routine: { workspaceId: opts.workspaceId },
      },
      include: { runTasks: { select: { isCompleted: true } } },
    });
    if (!run) return null;
    return toProjected(run);
  },
};
