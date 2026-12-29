import type { PrismaClient } from "@prisma/client";
import { resolveTokens } from "../../lib/token-resolver.js";
import * as recordService from "../base/base-record.service.js";
import type { FilterTree } from "@axon/shared-types";
import { hasCapability } from "../permission-resolver.service.js";
import { openProject } from "../project-access/index.js";
import { tableOpens } from "../base/table-access.js";
import { PERSON } from "../../lib/person-select.js";

export async function getEmbedData(
  prisma: PrismaClient,
  pageId: string,
  blockId: string,
  viewerId: string,
) {
  const block = await prisma.pageBlock.findUnique({ where: { id: blockId }, include: { page: true } });
  // The caller was authorised for `pageId`, not for whatever page the block lives
  // on. Without this a caller could pair a page they may view with a block from a
  // page they may not. Same message as a missing block: no existence oracle.
  if (!block || block.pageId !== pageId) throw new Error("Block not found");

  const props = block.props as Record<string, unknown>;
  const sourceType = props.sourceType as string;
  const sourceId = props.sourceId as string;
  const rawFilters = props.filters;
  const columnVisibility = (props.columnVisibility ?? {}) as Record<string, boolean>;
  const aggregations = ((props.formatting as Record<string, unknown>)?.aggregations ?? {}) as Record<string, string>;

  const viewer = await prisma.user.findUnique({ where: { id: viewerId }, select: { id: true, email: true, name: true } });
  const page = block.page;
  // Every source below is resolved INSIDE the page's own workspace. The block's
  // `sourceId` is free-form props anyone who can edit the page controls, so
  // looking it up by id alone would let a page read another workspace's data.
  const workspaceId = page.workspaceId;
  const ctx = {
    page: {
      id: page.id,
      title: page.title,
      properties: (page.properties ?? {}) as Record<string, unknown>,
      projectId: page.projectId,
      workspaceId: page.workspaceId,
    },
    viewer: { id: viewer?.id ?? viewerId, email: viewer?.email ?? "", name: viewer?.name ?? null },
    today: new Date().toISOString().slice(0, 10),
    now: new Date().toISOString(),
  };

  const warnings: string[] = [];
  let resolvedFilters: FilterTree | undefined;

  if (rawFilters && typeof rawFilters === "object" && !Array.isArray(rawFilters) && "op" in (rawFilters as Record<string, unknown>)) {
    const result = resolveTokens(rawFilters as FilterTree, ctx);
    resolvedFilters = result.resolved as FilterTree;
    warnings.push(...result.warnings);
  } else if (Array.isArray(rawFilters) && rawFilters.length > 0) {
    const children = (rawFilters as { key: string; value: string }[]).map(f => ({
      fieldId: f.key,
      op: "eq" as const,
      value: f.value as string | number | boolean | null,
    }));
    const tree: FilterTree = { op: "and", children };
    const result = resolveTokens(tree, ctx);
    resolvedFilters = result.resolved as FilterTree;
    warnings.push(...result.warnings);
  }

  // Fetch data based on source type
  switch (sourceType) {
    case "base_table": {
      const table = await prisma.baseTable.findFirst({ where: { id: sourceId, workspaceId, deletedAt: null } });
      // Asked for the reader: anybody can put a table on a page, also a guest on a page of their own.
      if (!table || !(await tableOpens(prisma, viewerId, table.id))) {
        return { fields: [], records: [], aggregations: {}, warnings: [...warnings, "Table not found"] };
      }

      const result = await recordService.listRecords(prisma, { kind: "custom", id: sourceId }, { filter: resolvedFilters, limit: 200 });
      if ("error" in result) return { fields: [], records: [], aggregations: {}, warnings: [...warnings, result.message] };

      // Apply column visibility
      const fields = await prisma.baseField.findMany({ where: { tableId: sourceId, deletedAt: null }, orderBy: { position: "asc" } });
      const visibleFields = fields.filter(f => columnVisibility[f.id] !== false);

      // Compute aggregations
      const aggs: Record<string, number> = {};
      for (const [fieldId, aggType] of Object.entries(aggregations)) {
        const values = result.data.items.map(r => (r.values as Record<string, unknown>)[fieldId]).filter(v => typeof v === "number") as number[];
        if (values.length === 0) continue;
        switch (aggType) {
          case "sum": aggs[fieldId] = values.reduce((a, b) => a + b, 0); break;
          case "avg": aggs[fieldId] = values.reduce((a, b) => a + b, 0) / values.length; break;
          case "count": aggs[fieldId] = values.length; break;
          case "min": aggs[fieldId] = Math.min(...values); break;
          case "max": aggs[fieldId] = Math.max(...values); break;
        }
      }

      return { fields: visibleFields, records: result.data.items, aggregations: aggs, warnings };
    }
    case "project": {
      // Asked for the reader (spec 086 R15); a closed project answers like a missing one.
      const opened = await openProject(prisma, sourceId, viewerId, "read");
      if ("error" in opened || opened.project.workspaceId !== workspaceId) {
        return { fields: [], records: [], aggregations: {}, warnings: [...warnings, "Project not found"] };
      }
      const tasks = await prisma.task.findMany({
        where: { projectId: sourceId, deletedAt: null },
        select: { id: true, title: true, status: true, priority: true, creatorId: true, assigneeId: true, parentTaskId: true, dueDate: true, sectionId: true },
        orderBy: { sortOrder: "asc" },
        take: 200,
      });
      return { fields: [], records: tasks, aggregations: {}, warnings };
    }
    case "report": {
      const report = await prisma.report.findFirst({ where: { id: sourceId, workspaceId, deletedAt: null }, include: { widgets: { where: { deletedAt: null } } } });
      if (!report || !(await hasCapability(prisma, viewerId, workspaceId, "view_reports"))) return { fields: [], records: [], aggregations: {}, warnings: [...warnings, "Report not found"] };
      return { fields: [], records: report.widgets, aggregations: {}, warnings, report: { id: report.id, name: report.name } };
    }
    case "space": {
      const space = await prisma.space.findFirst({ where: { id: sourceId, workspaceId, deletedAt: null }, select: { tableId: true } });
      if (!space) return { fields: [], records: [], aggregations: {}, warnings: [...warnings, "Space not found"] };
      const result = await recordService.listRecords(prisma, { kind: "custom", id: space.tableId }, { filter: resolvedFilters, limit: 200 });
      if ("error" in result) return { fields: [], records: [], aggregations: {}, warnings: [...warnings, result.message] };
      return { fields: [], records: result.data.items, aggregations: {}, warnings };
    }
    case "routine": {
      const routine = await prisma.routine.findFirst({
        where: { id: sourceId, workspaceId, deletedAt: null },
        select: { id: true, name: true, creatorId: true, frequency: true, priority: true, isActive: true, nextRunAt: true, timezone: true },
      });
      if (!routine || !(await hasCapability(prisma, viewerId, workspaceId, "view_routines"))) return { fields: [], records: [], aggregations: {}, warnings: [...warnings, "Routine not found"] };

      const runs = await prisma.routineRun.findMany({
        where: { routineId: sourceId, deletedAt: null },
        orderBy: { scheduledAt: "desc" },
        take: 50,
        include: {
          runTasks: {
            include: { completedBy: { select: { id: true, name: true } } },
          },
        },
      });

      const tasks = await prisma.routineTask.findMany({
        where: { routineId: sourceId },
        orderBy: { sortOrder: "asc" },
        select: { id: true, title: true, description: true, sortOrder: true, assigneeId: true },
      });

      const participants = await prisma.routineParticipant.findMany({
        where: { routineId: sourceId },
        include: { user: { select: PERSON } },
      });

      const totalRuns = runs.length;
      const completedRuns = runs.filter(r => r.status === "COMPLETED").length;
      const completionRate = totalRuns > 0 ? Math.round((completedRuns / totalRuns) * 100) : 0;

      const currentRun = runs.find(r => r.status === "PENDING" || r.status === "IN_PROGRESS") ?? null;

      return {
        fields: [],
        records: runs.map(r => ({
          ...r,
          progress: {
            total: r.runTasks.length,
            completed: r.runTasks.filter(t => t.isCompleted).length,
          },
        })),
        aggregations: { completionRate, totalRuns, completedRuns },
        warnings,
        routine: { ...routine, tasks, participants, currentRun },
      };
    }
    default:
      return { fields: [], records: [], aggregations: {}, warnings: [`Unknown source type: ${sourceType}`] };
  }
}
