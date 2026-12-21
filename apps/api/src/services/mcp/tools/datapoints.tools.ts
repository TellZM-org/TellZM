import * as routineService from "../../routine.service.js";
import type { ToolDefinition } from "./types.js";
import { stringArg, numberArg } from "./types.js";

function isServiceError<T>(r: { error: string; message: string } | { data: T }): r is {
  error: string;
  message: string;
} {
  return "error" in r;
}

export function getDatapointsTools(): ToolDefinition[] {
  return [
    {
      name: "get_routine_task_values",
      description:
        "Return the history of submitted values for one routine task — e.g. the last N measurements for a data-collection task. Values come from the run-task `completionData` JSON blob and include when and by whom each was submitted.",
      requiredScope: "datapoints.read",
      inputSchema: {
        type: "object",
        properties: {
          routineTaskId: { type: "string", description: "The routine task id" },
          limit: { type: "number", description: "Max data points to return (default 20, max 200)" },
          from: { type: "string", description: "ISO date — only values submitted on or after this date" },
          to: { type: "string", description: "ISO date — only values submitted on or before this date" },
        },
        required: ["routineTaskId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const routineTaskId = stringArg(args, "routineTaskId");
        if (!routineTaskId) throw new Error("routineTaskId is required");
        const limit = Math.min(numberArg(args, "limit") ?? 20, 200);
        const from = stringArg(args, "from");
        const to = stringArg(args, "to");

        // Resolve the routineTask to its routine and verify access through
        // the existing routine service (permission check, participant check).
        // Workspace-scoped: a foreign id must be indistinguishable from a
        // missing one ("Routine task not found"), never an access oracle.
        const routineTask = await ctx.prisma.routineTask.findFirst({
          where: { id: routineTaskId, routine: { workspaceId: ctx.connection.workspaceId, deletedAt: null } },
          select: { id: true, title: true, taskType: true, routineId: true },
        });
        if (!routineTask) {
          throw new Error("Routine task not found");
        }
        const access = await routineService.getRoutine(
          ctx.prisma,
          routineTask.routineId,
          ctx.connection.userId,
        );
        if (isServiceError(access)) {
          throw new Error(access.message);
        }

        const runTasks = await ctx.prisma.routineRunTask.findMany({
          where: {
            routineTaskId,
            isCompleted: true,
            ...(from || to
              ? {
                  completedAt: {
                    ...(from ? { gte: new Date(from) } : {}),
                    ...(to ? { lte: new Date(to) } : {}),
                  },
                }
              : {}),
          },
          include: {
            run: { select: { id: true, scheduledAt: true, status: true } },
            completedBy: { select: { id: true, name: true, email: true } },
          },
          orderBy: { completedAt: "desc" },
          take: limit,
        });

        return {
          routineTask: {
            id: routineTask.id,
            title: routineTask.title,
            type: routineTask.taskType,
          },
          items: runTasks.map((rt) => ({
            runId: rt.runId,
            scheduledAt: rt.run.scheduledAt.toISOString(),
            runStatus: rt.run.status,
            submittedAt: rt.completedAt?.toISOString() ?? null,
            submittedBy: rt.completedBy
              ? {
                  id: rt.completedBy.id,
                  name: rt.completedBy.name,
                  email: rt.completedBy.email,
                }
              : null,
            value: rt.completionData ?? null,
            status: rt.completionStatus,
          })),
          total: runTasks.length,
        };
      },
    },
    {
      name: "submit_routine_task_value",
      description:
        "Submit a value for a routine task's current open run. Pass `routineTaskId` and the `value` (any JSON — number, string, boolean, or object). Automatically targets the most recent pending or open run; pass `runId` explicitly to target a specific past run.",
      requiredScope: "datapoints.write",
      inputSchema: {
        type: "object",
        properties: {
          routineTaskId: { type: "string" },
          value: {
            description: "The value to submit. Any JSON-serialisable type.",
          },
          runId: {
            type: "string",
            description: "Optional specific run id. Defaults to the latest open run.",
          },
          completionStatus: {
            type: "string",
            description: "Optional status label (e.g. 'passed', 'failed', 'approved')",
          },
        },
        required: ["routineTaskId", "value"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const routineTaskId = stringArg(args, "routineTaskId");
        if (!routineTaskId) throw new Error("routineTaskId is required");
        if (args["value"] === undefined) throw new Error("value is required");

        // Workspace-scoped (same not-found as a missing id).
        const routineTask = await ctx.prisma.routineTask.findFirst({
          where: { id: routineTaskId, routine: { workspaceId: ctx.connection.workspaceId, deletedAt: null } },
          select: { id: true, routineId: true },
        });
        if (!routineTask) throw new Error("Routine task not found");

        // Find the target run — explicit runId, or the most recent pending/open run.
        const requestedRunId = stringArg(args, "runId");
        const run = requestedRunId
          ? await ctx.prisma.routineRun.findFirst({
              where: { id: requestedRunId, routineId: routineTask.routineId },
              select: { id: true },
            })
          : await ctx.prisma.routineRun.findFirst({
              where: {
                routineId: routineTask.routineId,
                status: { in: ["PENDING", "IN_PROGRESS"] },
              },
              orderBy: { scheduledAt: "desc" },
              select: { id: true },
            });
        if (!run) throw new Error("No open run found for this routine task");

        const runTask = await ctx.prisma.routineRunTask.findFirst({
          where: { runId: run.id, routineTaskId },
          select: { id: true },
        });
        if (!runTask) throw new Error("Run task not materialised yet — try again after the next run tick");

        const completionStatus = stringArg(args, "completionStatus");
        const result = await routineService.toggleRunTask(
          ctx.prisma,
          routineTask.routineId,
          run.id,
          runTask.id,
          ctx.connection.userId,
          {
            completed: true,
            completionData: args["value"],
            ...(completionStatus ? { completionStatus } : {}),
          } as Parameters<typeof routineService.toggleRunTask>[5],
        );
        if (isServiceError(result)) throw new Error(result.message);
        return {
          ok: true,
          runId: run.id,
          routineTaskId,
          submittedAt: new Date().toISOString(),
        };
      },
    },
  ];
}
