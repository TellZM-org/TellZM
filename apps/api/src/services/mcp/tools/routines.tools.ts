import * as routineService from "../../routine.service.js";
import type { ToolDefinition } from "./types.js";
import { stringArg, numberArg } from "./types.js";
import { assertRoutineInWorkspace, assertRoutineTaskInWorkspace } from "./tenancy.js";

function isServiceError<T>(r: { error: string; message: string } | { data: T }): r is {
  error: string;
  message: string;
} {
  return "error" in r;
}

export function getRoutinesTools(): ToolDefinition[] {
  return [
    {
      name: "list_routines",
      description:
        "List every routine in the connected workspace the user can view. Returns id, name, frequency, and participant/task counts.",
      requiredScope: "routines.read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      handler: async (_args, ctx) => {
        const result = await routineService.listRoutines(
          ctx.prisma,
          ctx.connection.workspaceId,
          ctx.connection.userId,
        );
        if (isServiceError(result)) throw new Error(result.message);
        return {
          items: (result.data as Array<Record<string, unknown>>).map((r) => ({
            id: r["id"],
            name: r["name"],
            description: r["description"],
            frequency: r["frequency"],
            workingDays: r["workingDays"],
            startDate: r["startDate"]
              ? new Date(r["startDate"] as string).toISOString()
              : null,
            createdAt: r["createdAt"]
              ? new Date(r["createdAt"] as string).toISOString()
              : null,
          })),
        };
      },
    },
    {
      name: "get_routine",
      description:
        "Get one routine's full detail including its tasks, frequency, working days, and participants.",
      requiredScope: "routines.read",
      inputSchema: {
        type: "object",
        properties: { routineId: { type: "string" } },
        required: ["routineId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const routineId = stringArg(args, "routineId");
        if (!routineId) throw new Error("routineId is required");
        await assertRoutineInWorkspace(ctx, routineId);
        const result = await routineService.getRoutine(
          ctx.prisma,
          routineId,
          ctx.connection.userId,
        );
        if (isServiceError(result)) throw new Error(result.message);
        return result.data;
      },
    },
    {
      name: "update_routine",
      description:
        "Update fields on a routine. Pass `routineId` plus any subset of: name, description, frequency (MINUTELY/HOURLY/DAILY/WEEKLY/MONTHLY), interval, daysOfWeek (array 0..6), dayOfMonth, isActive, startDate, endDate, color.",
      requiredScope: "routines.write",
      inputSchema: {
        type: "object",
        properties: {
          routineId: { type: "string" },
          name: { type: "string" },
          description: { type: ["string", "null"] },
          frequency: {
            type: "string",
            enum: ["MINUTELY", "HOURLY", "DAILY", "WEEKLY", "MONTHLY"],
          },
          interval: { type: "number" },
          daysOfWeek: { type: "array", items: { type: "number" } },
          dayOfMonth: { type: "number" },
          isActive: { type: "boolean" },
          startDate: { type: "string", description: "ISO date" },
          endDate: { type: ["string", "null"], description: "ISO date or null" },
          color: { type: ["string", "null"] },
        },
        required: ["routineId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const routineId = stringArg(args, "routineId");
        if (!routineId) throw new Error("routineId is required");
        const patch: Record<string, unknown> = {};
        for (const key of [
          "name",
          "description",
          "frequency",
          "interval",
          "daysOfWeek",
          "dayOfMonth",
          "isActive",
          "startDate",
          "endDate",
          "color",
        ]) {
          if (args[key] !== undefined) patch[key] = args[key];
        }
        await assertRoutineInWorkspace(ctx, routineId);
        const result = await routineService.updateRoutine(
          ctx.prisma,
          routineId,
          ctx.connection.userId,
          patch as Parameters<typeof routineService.updateRoutine>[3],
        );
        if (isServiceError(result)) throw new Error(result.message);
        return result.data;
      },
    },
    {
      name: "update_routine_task",
      description:
        "Update a task inside a routine. Pass `routineTaskId` plus any subset of: title, description, taskType (DATA_COLLECTION / CALCULATION / CONFIRMATION / VALIDATION / REVIEW / APPROVAL), assigneeId, config.",
      requiredScope: "routines.write",
      inputSchema: {
        type: "object",
        properties: {
          routineTaskId: { type: "string" },
          title: { type: "string" },
          description: { type: ["string", "null"] },
          taskType: {
            type: "string",
            enum: [
              "DATA_COLLECTION",
              "CALCULATION",
              "CONFIRMATION",
              "VALIDATION",
              "REVIEW",
              "APPROVAL",
            ],
          },
          assigneeId: { type: ["string", "null"] },
          config: { type: "object" },
        },
        required: ["routineTaskId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const routineTaskId = stringArg(args, "routineTaskId");
        if (!routineTaskId) throw new Error("routineTaskId is required");

        // Service wants (routineId, taskId) — resolve the routine through a
        // connection-bound lookup so a foreign id answers like a missing one.
        const { routineId } = await assertRoutineTaskInWorkspace(ctx, routineTaskId);

        const patch: Record<string, unknown> = {};
        for (const key of ["title", "description", "taskType", "assigneeId", "config"]) {
          if (args[key] !== undefined) patch[key] = args[key];
        }
        const result = await routineService.updateTask(
          ctx.prisma,
          routineId,
          routineTaskId,
          ctx.connection.userId,
          patch as Parameters<typeof routineService.updateTask>[4],
        );
        if (isServiceError(result)) throw new Error(result.message);
        return result.data;
      },
    },
    {
      name: "list_routine_runs",
      description:
        "List recent runs of a routine with their status (pending / submitted / missed) and progress.",
      requiredScope: "routines.read",
      inputSchema: {
        type: "object",
        properties: {
          routineId: { type: "string" },
          limit: { type: "number", description: "Max runs to return (default 20)" },
        },
        required: ["routineId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const routineId = stringArg(args, "routineId");
        if (!routineId) throw new Error("routineId is required");
        const limit = numberArg(args, "limit") ?? 20;
        await assertRoutineInWorkspace(ctx, routineId);
        const result = await routineService.listRuns(
          ctx.prisma,
          routineId,
          ctx.connection.userId,
          limit,
        );
        if (isServiceError(result)) throw new Error(result.message);
        return { items: result.data };
      },
    },

    // ─── Step management ─────────────────────────────────

    {
      name: "add_routine_step",
      description:
        "Add a new step to a routine. Set taskType to DATA_COLLECTION and provide config.fields to define what data to collect. Field types: text, number, date, datetime, select. For select type include options array. For CALCULATION type provide config.formula.",
      requiredScope: "routines.write",
      inputSchema: {
        type: "object",
        properties: {
          routineId: { type: "string" },
          title: { type: "string", description: "Step name — also becomes the field name for DATA_COLLECTION steps" },
          taskType: {
            type: "string",
            enum: ["CONFIRMATION", "DATA_COLLECTION", "APPROVAL", "VALIDATION", "REVIEW", "CALCULATION"],
          },
          fieldType: {
            type: "string",
            enum: ["text", "number", "date", "datetime", "select"],
            description: "For DATA_COLLECTION: the data type this step collects",
          },
          fieldOptions: {
            type: "array",
            items: { type: "string" },
            description: "For select fields: the dropdown options",
          },
          formula: {
            type: "string",
            description: "For CALCULATION: formula like SUM({Revenue}) or {Revenue} / {NPS Score}",
          },
          assigneeId: { type: "string", description: "Optional: assign to a specific user" },
        },
        required: ["routineId", "title"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const routineId = stringArg(args, "routineId");
        const title = stringArg(args, "title");
        const taskType = stringArg(args, "taskType") ?? "CONFIRMATION";
        const fieldType = stringArg(args, "fieldType") ?? "number";
        const fieldOptions = args["fieldOptions"] as string[] | undefined;
        const formula = stringArg(args, "formula");
        if (!routineId || !title) throw new Error("routineId and title are required");

        let config: Record<string, unknown> | undefined;
        if (taskType === "DATA_COLLECTION") {
          config = {
            fields: [{
              name: title,
              type: fieldType,
              ...(fieldType === "select" && fieldOptions ? { options: fieldOptions } : {}),
            }],
          };
        } else if (taskType === "CALCULATION" && formula) {
          config = { formula };
        }

        await assertRoutineInWorkspace(ctx, routineId);
        const result = await routineService.addTask(
          ctx.prisma,
          routineId,
          ctx.connection.userId,
          { title, taskType: taskType as "CONFIRMATION", config, assigneeId: stringArg(args, "assigneeId") ?? undefined },
        );
        if (isServiceError(result)) throw new Error(result.message);
        const d = result.data as Record<string, unknown>; return { stepId: d.id, title: d.title, taskType: d.taskType };
      },
    },

    {
      name: "update_step_field_type",
      description:
        "Change the data type of a DATA_COLLECTION step. Types: text, number, date, datetime, select. For select include fieldOptions. The field name stays synced with the step title.",
      requiredScope: "routines.write",
      inputSchema: {
        type: "object",
        properties: {
          routineId: { type: "string" },
          taskId: { type: "string", description: "The step ID to update" },
          fieldType: {
            type: "string",
            enum: ["text", "number", "date", "datetime", "select"],
          },
          fieldOptions: {
            type: "array",
            items: { type: "string" },
            description: "For select fields: the dropdown options",
          },
        },
        required: ["routineId", "taskId", "fieldType"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const routineId = stringArg(args, "routineId");
        const taskId = stringArg(args, "taskId");
        const fieldType = stringArg(args, "fieldType");
        const fieldOptions = args["fieldOptions"] as string[] | undefined;
        if (!routineId || !taskId || !fieldType) throw new Error("routineId, taskId, and fieldType are required");

        await assertRoutineInWorkspace(ctx, routineId);
        // Get the current step to preserve the title as field name
        const routine = await ctx.prisma.routine.findUnique({
          where: { id: routineId },
          include: { tasks: { where: { id: taskId } } },
        });
        const task = routine?.tasks[0];
        if (!task) throw new Error("Step not found");

        const config = {
          fields: [{
            name: task.title,
            type: fieldType,
            ...(fieldType === "select" && fieldOptions ? { options: fieldOptions } : {}),
          }],
        };

        const result = await routineService.updateTask(
          ctx.prisma,
          routineId,
          taskId,
          ctx.connection.userId,
          { config },
        );
        if (isServiceError(result)) throw new Error(result.message);
        return { stepId: taskId, fieldType, updated: true };
      },
    },

    {
      name: "set_step_formula",
      description:
        "Set or update the formula for a CALCULATION step. Use {StepName} to reference data from DATA_COLLECTION steps. Functions: SUM, AVG, MIN, MAX, COUNT.",
      requiredScope: "routines.write",
      inputSchema: {
        type: "object",
        properties: {
          routineId: { type: "string" },
          taskId: { type: "string" },
          formula: { type: "string", description: "Formula like SUM({Revenue}) or {Revenue} / {NPS Score}" },
        },
        required: ["routineId", "taskId", "formula"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const routineId = stringArg(args, "routineId");
        const taskId = stringArg(args, "taskId");
        const formula = stringArg(args, "formula");
        if (!routineId || !taskId || !formula) throw new Error("routineId, taskId, and formula are required");

        await assertRoutineInWorkspace(ctx, routineId);
        const result = await routineService.updateTask(
          ctx.prisma,
          routineId,
          taskId,
          ctx.connection.userId,
          { config: { formula } },
        );
        if (isServiceError(result)) throw new Error(result.message);
        return { stepId: taskId, formula, updated: true };
      },
    },
  ];
}
