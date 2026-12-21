/**
 * MCP tools for the Process Management module (feature 031).
 *
 * Read tools (`projects.read` / `tasks.read`):
 *   - list_processes              List process templates in the workspace
 *   - get_process_dashboard       Get cycle time, error rate, queue depth, top failures
 *   - get_task_guidance           Read recipe + quick notes + template links + checklist for a task
 *
 * Write tools (`tasks.write`):
 *   - toggle_checklist_item       Tick / untick a checklist item on behalf of the user
 *   - set_checklist_item_mandatory Toggle the mandatory flag on a checklist item
 *   - create_checklist_item       Add a new checklist item to a task
 *   - delete_checklist_item       Remove a checklist item from a task
 *   - flag_checklist_item         Mark a checklist item as confusing
 *   - update_task_guidance        Replace the recipe / notes / links / decision tree for a task
 *   - log_task_error              Reopen a task and record an error reason
 *
 * Write tools (`projects.write`):
 *   - create_process_template     Mark a project as a Process Template
 *   - update_process_template     Update cadence, owner team, responsible user, SLA, archived state
 *   - clone_process_template      Run a new instance of a Process Template
 *   - delete_process_template     Unmark a project as a Process Template (preserves the project)
 *
 * The MCP request pipeline (`mcp-server.ts`) automatically enforces
 * `requiredScope` before invoking each handler — handlers don't need to call
 * `requireScope` themselves.
 */
import * as templateService from "../../process/template.service.js";
import * as dashboardService from "../../process/dashboard.service.js";
import * as guidanceService from "../../process/guidance.service.js";
import * as errorLogService from "../../process/error-log.service.js";
import * as checklistService from "../../checklist.service.js";
import * as processChecklistService from "../../process-checklist.service.js";
import type { ProcessGuidance } from "@axon/shared-types";
import type { ToolDefinition } from "./types.js";
import { stringArg, boolArg, numberArg } from "./types.js";
import {
  assertChecklistItemInWorkspace,
  assertProcessChecklistRunInWorkspace,
  assertProcessChecklistRunItemInWorkspace,
  assertProcessChecklistTemplateInWorkspace,
  assertProcessInWorkspace,
  assertProjectInWorkspace,
  assertTaskInWorkspace,
} from "./tenancy.js";
import { throwMcpIfPlanError } from "../errors.js";

type ErrorReasonCategory = errorLogService.ErrorReasonCategory;

export function getProcessTools(): ToolDefinition[] {
  return [
    {
      name: "list_processes",
      description:
        "List every Process Template in the connected workspace. A Process Template is an existing project that has been promoted to a reusable, measured process. Returns id, project name, owner team, cadence, SLA hours, health %, error rate, active instances, and overdue counts. Use this when the user asks about 'processes', 'workflows', or 'standardized work'.",
      requiredScope: "projects.read",
      inputSchema: {
        type: "object",
        properties: {
          archived: { type: "boolean", description: "Show archived processes instead of active ones" },
        },
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const result = await templateService.listTemplates(
          ctx.prisma,
          ctx.connection.workspaceId,
          ctx.connection.userId,
          { archived: boolArg(args, "archived") ?? false },
        );
        if ("error" in result) throw new Error(result.message);
        return {
          items: result.data.map((t) => ({
            id: t.id,
            projectId: t.projectId,
            name: t.project.name,
            ownerTeam: t.ownerTeam.name,
            responsibleUser: t.responsibleUser.name ?? t.responsibleUser.email,
            cadence: t.cadence,
            slaHours: t.slaHours,
            healthPct: t.healthPct,
            errorRate30d: t.errorRate30d,
            activeInstances: t.activeInstanceCount,
            overdueInstances: t.overdueInstanceCount,
            totalTasks: t.totalTasks,
          })),
        };
      },
    },

    {
      name: "get_process_dashboard",
      description:
        "Get the Improvement Dashboard for a single Process Template. Returns current queue depth, overdue count, SLA compliance %, average cycle time, error rate, rework rate, top failure categories, and flagged checklist items. Use this when the user asks about a process's health, performance, or what's failing.",
      requiredScope: "projects.read",
      inputSchema: {
        type: "object",
        properties: {
          processTemplateId: { type: "string", description: "The process template id from list_processes" },
          days: { type: "number", description: "Window in days (default 30, max 365)" },
        },
        required: ["processTemplateId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "processTemplateId");
        if (!id) throw new Error("processTemplateId is required");
        const days = typeof args["days"] === "number" ? Math.max(1, Math.min(365, args["days"] as number)) : 30;
        await assertProcessInWorkspace(ctx, id);
        const result = await dashboardService.getDashboard(ctx.prisma, id, ctx.connection.userId, days);
        if ("error" in result) throw new Error(result.message);
        return result.data;
      },
    },

    {
      name: "get_task_guidance",
      description:
        "Read the embedded process guidance for a task — recipe (step-by-step instructions), quick notes (tips and common mistakes), template links (related documents), and the full interactive checklist with mandatory flags and current checked state. Use this when walking a user through how to do a task.",
      requiredScope: "tasks.read",
      inputSchema: {
        type: "object",
        properties: {
          taskId: { type: "string", description: "The task id" },
        },
        required: ["taskId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const taskId = stringArg(args, "taskId");
        if (!taskId) throw new Error("taskId is required");
        // Tenancy: the service's access check answers a foreign id differently
        // from a missing one ("Not authorized" vs "Task not found") — scope the
        // lookup first so both answer the same "Task not found".
        await assertTaskInWorkspace(ctx, taskId);

        const guidanceResult = await guidanceService.getTaskGuidance(
          ctx.prisma,
          taskId,
          ctx.connection.userId,
        );
        if ("error" in guidanceResult) throw new Error(guidanceResult.message);

        // Pull the checklist items separately so the LLM has stable IDs to toggle
        const checklist = await ctx.prisma.checklistItem.findMany({
          where: { taskId },
          orderBy: { sortOrder: "asc" },
          select: {
            id: true,
            title: true,
            isCompleted: true,
            mandatory: true,
            flagCount: true,
            sortOrder: true,
          },
        });

        return {
          taskId,
          guidance: guidanceResult.data.guidance,
          checklist,
        };
      },
    },

    {
      name: "toggle_checklist_item",
      description:
        "Tick or untick a single checklist item on a task on behalf of the user. Useful when walking the user through a process — you confirm a step is done, then check it off so the team's tracking stays in sync. Pass `checked: true` to mark complete, `false` to uncheck.",
      requiredScope: "tasks.write",
      inputSchema: {
        type: "object",
        properties: {
          taskId: { type: "string" },
          itemId: { type: "string", description: "Checklist item id from get_task_guidance" },
          checked: { type: "boolean" },
        },
        required: ["taskId", "itemId", "checked"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const taskId = stringArg(args, "taskId");
        const itemId = stringArg(args, "itemId");
        const checked = boolArg(args, "checked");
        if (!taskId || !itemId || checked === undefined) {
          throw new Error("taskId, itemId, and checked are required");
        }
        // Verify the item belongs to the task to prevent cross-task tampering
        // Connection boundary first (M2): a foreign item answers exactly
        // like a missing one — no pre-authorisation lookup runs before this.
        await assertChecklistItemInWorkspace(ctx, itemId);
        const existing = await ctx.prisma.checklistItem.findUnique({
          where: { id: itemId },
          select: { taskId: true },
        });
        if (!existing || existing.taskId !== taskId) {
          throw new Error("Checklist item does not belong to this task");
        }
        // Through the service, so the activity row and the checklist event are written (T033, T035).
        const result = await checklistService.updateItem(
          ctx.prisma,
          itemId,
          ctx.connection.userId,
          { isCompleted: checked },
          taskId,
        );
        if ("error" in result) throw new Error(result.message);
        const updated = result.data;
        // Recompute completion %
        const items = await ctx.prisma.checklistItem.findMany({
          where: { taskId },
          select: { isCompleted: true },
        });
        const total = items.length;
        const done = items.filter((i) => i.isCompleted).length;
        return {
          itemId: updated.id,
          checked: updated.isCompleted,
          checkedAt: updated.completedAt?.toISOString() ?? null,
          mandatory: updated.mandatory,
          completionPct: total > 0 ? Math.round((done / total) * 100) : 0,
        };
      },
    },

    {
      name: "flag_checklist_item",
      description:
        "Flag a checklist item as 'confusing' so the process owner knows the guidance needs improvement. Each user can flag a given item only once. Use this when the user expresses confusion about a step — it feeds back into the Improvement Dashboard.",
      requiredScope: "tasks.write",
      inputSchema: {
        type: "object",
        properties: {
          itemId: { type: "string", description: "Checklist item id" },
          reason: { type: "string", description: "Optional short note explaining what's unclear" },
        },
        required: ["itemId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const itemId = stringArg(args, "itemId");
        const reason = stringArg(args, "reason");
        if (!itemId) throw new Error("itemId is required");

        await assertChecklistItemInWorkspace(ctx, itemId);

        const item = await ctx.prisma.checklistItem.findUnique({
          where: { id: itemId },
          select: { id: true, taskId: true },
        });
        if (!item) throw new Error("Checklist item not found");

        // The service writes the flag and refreshes the denormalised flagCount (T033).
        const result = await checklistService.flagItem(ctx.prisma, itemId, ctx.connection.userId, reason);
        if ("error" in result) throw new Error(result.message);
        return { flagId: result.data.flagId, totalFlagCount: result.data.totalFlagCount };
      },
    },

    {
      name: "log_task_error",
      description:
        "Reopen a previously-completed task and log the reason it had to be redone. Categories: MISSING_STEP, UNCLEAR_GUIDANCE, WRONG_TEMPLATE, DEPENDENCY_FAILED, EXTERNAL_DELAY. The error is fed into the parent process's Improvement Dashboard so trends become visible. Use this when the user says 'we have to redo this task' or 'this came back'.",
      requiredScope: "tasks.write",
      inputSchema: {
        type: "object",
        properties: {
          taskId: { type: "string" },
          reasonCategory: {
            type: "string",
            enum: ["MISSING_STEP", "UNCLEAR_GUIDANCE", "WRONG_TEMPLATE", "DEPENDENCY_FAILED", "EXTERNAL_DELAY"],
          },
          reasonNote: { type: "string", description: "Optional free-text explanation" },
        },
        required: ["taskId", "reasonCategory"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const taskId = stringArg(args, "taskId");
        const reasonCategory = stringArg(args, "reasonCategory") as ErrorReasonCategory | undefined;
        const reasonNote = stringArg(args, "reasonNote");
        if (!taskId || !reasonCategory) {
          throw new Error("taskId and reasonCategory are required");
        }
        await assertTaskInWorkspace(ctx, taskId);
        const result = await errorLogService.reopenTaskWithReason(
          ctx.prisma,
          taskId,
          ctx.connection.userId,
          reasonCategory,
          reasonNote,
        );
        if ("error" in result) throw new Error(result.message);
        return {
          taskId: result.data.taskId,
          reopenedAt: result.data.reopenedAt,
          errorLogId: result.data.errorLogId,
          processTemplateId: result.data.processTemplateId,
        };
      },
    },

    // ─── WRITE TOOLS — task guidance & checklist (tasks.write) ──

    {
      name: "update_task_guidance",
      description:
        "Replace the embedded process guidance for a task: recipe (Tiptap doc), quick notes (Tiptap doc), template links, and decision tree. Pass `null` for any field to clear it; omit a field to leave it unchanged. Editing guidance on a task that belongs to a process template's *own project* (not a clone) automatically writes a changelog entry and notifies all assigned users. Use this when you've worked through a process with a user and they want to bake an improvement back into the template.",
      requiredScope: "tasks.write",
      inputSchema: {
        type: "object",
        properties: {
          taskId: { type: "string" },
          recipe: {
            description: "Tiptap doc JSON for the recipe field, or null to clear",
          },
          quickNotes: {
            description: "Tiptap doc JSON for the quick notes field, or null to clear",
          },
          templateLinks: {
            type: "array",
            description: "Array of {label, url} template link references",
            items: {
              type: "object",
              properties: { label: { type: "string" }, url: { type: "string" } },
              required: ["label", "url"],
              additionalProperties: false,
            },
          },
          decisionTree: {
            description:
              "Decision tree object with branches[]; each branch has {id, label, itemIds[]}. Pass null to clear.",
          },
        },
        required: ["taskId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const taskId = stringArg(args, "taskId");
        if (!taskId) throw new Error("taskId is required");

        await assertTaskInWorkspace(ctx, taskId);
        // Read the existing guidance so we can merge — `update_task_guidance`
        // is a partial-update tool from the LLM's perspective even though the
        // PUT endpoint replaces the whole blob.
        const existing = await guidanceService.getTaskGuidance(
          ctx.prisma,
          taskId,
          ctx.connection.userId,
        );
        if ("error" in existing) throw new Error(existing.message);
        const current: ProcessGuidance = existing.data.guidance ?? {};

        const next: ProcessGuidance = { ...current };
        if ("recipe" in args) next.recipe = args["recipe"] as ProcessGuidance["recipe"];
        if ("quickNotes" in args) next.quickNotes = args["quickNotes"] as ProcessGuidance["quickNotes"];
        if ("templateLinks" in args) next.templateLinks = args["templateLinks"] as ProcessGuidance["templateLinks"];
        if ("decisionTree" in args) next.decisionTree = args["decisionTree"] as ProcessGuidance["decisionTree"];

        const result = await guidanceService.updateTaskGuidance(
          ctx.prisma,
          taskId,
          ctx.connection.userId,
          next,
        );
        if ("error" in result) throw new Error(result.message);
        return {
          taskId: result.data.taskId,
          guidance: result.data.guidance,
          processTemplateId: result.data.processTemplateId,
          changelogId: result.data.changelogId,
        };
      },
    },

    {
      name: "create_checklist_item",
      description:
        "Add a new checklist item to a task. Optionally mark it as `mandatory` so the task cannot be marked complete until the item is checked. Use this when defining or improving a process — for ad-hoc tasks too.",
      requiredScope: "tasks.write",
      inputSchema: {
        type: "object",
        properties: {
          taskId: { type: "string" },
          title: { type: "string", description: "The item text (max 500 chars)" },
          mandatory: {
            type: "boolean",
            description: "If true, the parent task cannot be completed until this item is checked",
          },
          sortOrder: {
            type: "number",
            description: "Optional explicit sort order; omit to append to the end",
          },
        },
        required: ["taskId", "title"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const taskId = stringArg(args, "taskId");
        const title = stringArg(args, "title");
        const mandatory = boolArg(args, "mandatory");
        const sortOrder = numberArg(args, "sortOrder");
        if (!taskId || !title) throw new Error("taskId and title are required");

        await assertTaskInWorkspace(ctx, taskId);
        const result = await checklistService.createItem(
          ctx.prisma,
          taskId,
          ctx.connection.userId,
          {
            title,
            isRecurring: false,
            ...(mandatory !== undefined ? { mandatory } : {}),
            ...(sortOrder !== undefined ? { sortOrder } : {}),
          },
        );
        if ("error" in result) throw new Error(result.message);
        return {
          itemId: result.data.id,
          taskId,
          title: result.data.title,
          mandatory: result.data.mandatory,
        };
      },
    },

    {
      name: "set_checklist_item_mandatory",
      description:
        "Toggle the `mandatory` flag on an existing checklist item. Mandatory items block task completion until checked. Use this when promoting a checklist item from optional to required after observing recurring errors.",
      requiredScope: "tasks.write",
      inputSchema: {
        type: "object",
        properties: {
          taskId: { type: "string" },
          itemId: { type: "string" },
          mandatory: { type: "boolean" },
        },
        required: ["taskId", "itemId", "mandatory"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const taskId = stringArg(args, "taskId");
        const itemId = stringArg(args, "itemId");
        const mandatory = boolArg(args, "mandatory");
        if (!taskId || !itemId || mandatory === undefined) {
          throw new Error("taskId, itemId, and mandatory are required");
        }
        // Verify the item belongs to the task
        // Connection boundary first (M2): a foreign item answers exactly
        // like a missing one — no pre-authorisation lookup runs before this.
        await assertChecklistItemInWorkspace(ctx, itemId);
        const existing = await ctx.prisma.checklistItem.findUnique({
          where: { id: itemId },
          select: { taskId: true },
        });
        if (!existing || existing.taskId !== taskId) {
          throw new Error("Checklist item does not belong to this task");
        }
        const result = await checklistService.updateItem(
          ctx.prisma,
          itemId,
          ctx.connection.userId,
          { mandatory },
        );
        if ("error" in result) throw new Error(result.message);
        return { itemId, mandatory: result.data.mandatory };
      },
    },

    {
      name: "delete_checklist_item",
      description:
        "Delete a checklist item from a task. Use this when refining a process — e.g. removing a step that's no longer needed.",
      requiredScope: "tasks.write",
      inputSchema: {
        type: "object",
        properties: {
          taskId: { type: "string" },
          itemId: { type: "string" },
        },
        required: ["taskId", "itemId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const taskId = stringArg(args, "taskId");
        const itemId = stringArg(args, "itemId");
        if (!taskId || !itemId) throw new Error("taskId and itemId are required");
        // Connection boundary first (M2): a foreign item answers exactly
        // like a missing one — no pre-authorisation lookup runs before this.
        await assertChecklistItemInWorkspace(ctx, itemId);
        const existing = await ctx.prisma.checklistItem.findUnique({
          where: { id: itemId },
          select: { taskId: true },
        });
        if (!existing || existing.taskId !== taskId) {
          throw new Error("Checklist item does not belong to this task");
        }
        const result = await checklistService.deleteItem(
          ctx.prisma,
          itemId,
          ctx.connection.userId,
        );
        if ("error" in result) throw new Error(result.message);
        return { itemId, deleted: true };
      },
    },

    // ─── WRITE TOOLS — process template management (projects.write) ──

    {
      name: "create_process_template",
      description:
        "Mark an existing project as a Process Template — promoting it to a reusable, measured process. Required: projectId, ownerTeamId (a Team the responsible user belongs to), responsibleUserId, slaHours (expected end-to-end turnaround for one instance, in hours). Optional: cadence (default AD_HOC), cadenceFreeText. Use this when the user says 'this should become a process' or 'standardize this'.",
      requiredScope: "projects.write",
      inputSchema: {
        type: "object",
        properties: {
          projectId: { type: "string" },
          ownerTeamId: { type: "string" },
          responsibleUserId: { type: "string" },
          slaHours: { type: "number" },
          cadence: {
            type: "string",
            enum: ["AD_HOC", "DAILY", "WEEKLY", "MONTHLY", "EVENT_TRIGGERED", "FIXED_TURNAROUND"],
          },
          cadenceFreeText: { type: "string" },
        },
        required: ["projectId", "ownerTeamId", "responsibleUserId", "slaHours"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const projectId = stringArg(args, "projectId");
        const ownerTeamId = stringArg(args, "ownerTeamId");
        const responsibleUserId = stringArg(args, "responsibleUserId");
        const slaHours = numberArg(args, "slaHours");
        const cadenceArg = stringArg(args, "cadence") as
          | "AD_HOC"
          | "DAILY"
          | "WEEKLY"
          | "MONTHLY"
          | "EVENT_TRIGGERED"
          | "FIXED_TURNAROUND"
          | undefined;
        const cadenceFreeText = stringArg(args, "cadenceFreeText");
        if (!projectId || !ownerTeamId || !responsibleUserId || slaHours === undefined) {
          throw new Error("projectId, ownerTeamId, responsibleUserId, and slaHours are required");
        }
        await assertProjectInWorkspace(ctx, projectId);
        const result = await templateService.createTemplate(
          ctx.prisma,
          ctx.connection.workspaceId,
          ctx.connection.userId,
          {
            projectId,
            ownerTeamId,
            responsibleUserId,
            slaHours,
            cadence: cadenceArg ?? "AD_HOC",
            ...(cadenceFreeText ? { cadenceFreeText } : {}),
          },
        );
        if ("error" in result) throw new Error(result.message);
        return {
          processTemplateId: result.data.id,
          projectId: result.data.projectId,
          name: result.data.project.name,
          ownerTeam: result.data.ownerTeam.name,
          cadence: result.data.cadence,
          slaHours: result.data.slaHours,
        };
      },
    },

    {
      name: "update_process_template",
      description:
        "Update a Process Template's metadata: cadence, cadenceFreeText, owner team, responsible user, SLA hours, archived state. Owner team and responsible user changes are versioned automatically into the ownership history. Pass `archive: true` to archive (sets archivedAt to now) or `archive: false` to unarchive.",
      requiredScope: "projects.write",
      inputSchema: {
        type: "object",
        properties: {
          processTemplateId: { type: "string" },
          cadence: {
            type: "string",
            enum: ["AD_HOC", "DAILY", "WEEKLY", "MONTHLY", "EVENT_TRIGGERED", "FIXED_TURNAROUND"],
          },
          cadenceFreeText: { type: "string" },
          ownerTeamId: { type: "string" },
          responsibleUserId: { type: "string" },
          slaHours: { type: "number" },
          archive: {
            type: "boolean",
            description: "true to archive, false to unarchive",
          },
        },
        required: ["processTemplateId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "processTemplateId");
        if (!id) throw new Error("processTemplateId is required");
        const archive = boolArg(args, "archive");
        await assertProcessInWorkspace(ctx, id);
        const result = await templateService.updateTemplate(
          ctx.prisma,
          id,
          ctx.connection.userId,
          {
            ...(stringArg(args, "cadence") && {
              cadence: stringArg(args, "cadence") as
                | "AD_HOC"
                | "DAILY"
                | "WEEKLY"
                | "MONTHLY"
                | "EVENT_TRIGGERED"
                | "FIXED_TURNAROUND",
            }),
            ...("cadenceFreeText" in args && {
              cadenceFreeText: stringArg(args, "cadenceFreeText") ?? undefined,
            }),
            ...(stringArg(args, "ownerTeamId") && { ownerTeamId: stringArg(args, "ownerTeamId")! }),
            ...(stringArg(args, "responsibleUserId") && {
              responsibleUserId: stringArg(args, "responsibleUserId")!,
            }),
            ...(numberArg(args, "slaHours") !== undefined && {
              slaHours: numberArg(args, "slaHours")!,
            }),
            ...(archive === true && { archivedAt: new Date().toISOString() }),
            ...(archive === false && { archivedAt: null }),
          },
        );
        if ("error" in result) throw new Error(result.message);
        return {
          processTemplateId: result.data.id,
          name: result.data.project.name,
          ownerTeam: result.data.ownerTeam.name,
          responsibleUser: result.data.responsibleUser.name ?? result.data.responsibleUser.email,
          cadence: result.data.cadence,
          slaHours: result.data.slaHours,
          archivedAt: result.data.archivedAt?.toISOString() ?? null,
        };
      },
    },

    {
      name: "clone_process_template",
      description:
        "Run a new instance of a Process Template — clones the template's project (sections, tasks, all checklist items including mandatory flags, and per-task processGuidance) into a brand-new running project. Returns the new projectId so you can start working in it. Use this when the user says 'start a new instance of X' or 'run this process again'.",
      requiredScope: "projects.write",
      inputSchema: {
        type: "object",
        properties: {
          processTemplateId: { type: "string" },
          name: {
            type: "string",
            description:
              "Optional name for the new instance project. Defaults to '<template name> — <today>'",
          },
        },
        required: ["processTemplateId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "processTemplateId");
        const name = stringArg(args, "name");
        if (!id) throw new Error("processTemplateId is required");
        await assertProcessInWorkspace(ctx, id);
        const result = await templateService.cloneTemplate(
          ctx.prisma,
          id,
          ctx.connection.userId,
          name,
        );
        throwMcpIfPlanError(result);
        if ("error" in result) throw new Error(result.message);
        return {
          projectId: result.data.projectId,
          name: result.data.name,
          slug: result.data.slug,
        };
      },
    },

    {
      name: "delete_process_template",
      description:
        "Unmark a Process Template — removes the template wrapper but preserves the underlying project, all its sections, tasks, and per-task guidance. Cloned instances also stay intact (they just lose the link back to the deleted template). Use this when the user wants to retire a process entirely; prefer `update_process_template` with `archive: true` if they just want to hide it from the active library.",
      requiredScope: "projects.write",
      inputSchema: {
        type: "object",
        properties: {
          processTemplateId: { type: "string" },
        },
        required: ["processTemplateId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "processTemplateId");
        if (!id) throw new Error("processTemplateId is required");
        await assertProcessInWorkspace(ctx, id);
        const result = await templateService.deleteTemplate(
          ctx.prisma,
          id,
          ctx.connection.userId,
        );
        if ("error" in result) throw new Error(result.message);
        return { processTemplateId: id, deleted: true };
      },
    },

    // ─── Process Checklists (tree-of-tasks) ────────────────────────────

    {
      name: "list_process_checklists",
      description:
        "List process-checklist templates in the workspace — these are tree-of-tasks " +
        "processes (each item has assignee, optional duration, and explicit dependencies). " +
        "Returns id, name, description, item count, run count.",
      requiredScope: "projects.read",
      inputSchema: {
        type: "object",
        properties: {
          includeArchived: { type: "boolean", description: "Include archived templates (default false)" },
        },
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const includeArchived = boolArg(args, "includeArchived") ?? false;
        const result = await processChecklistService.listTemplates(
          ctx.prisma,
          ctx.connection.workspaceId,
          ctx.connection.userId,
          { includeArchived },
        );
        if ("error" in result) throw new Error(result.message);
        return {
          items: result.data.map((t) => ({
            id: t.id,
            name: t.name,
            description: t.description,
            isActive: t.isActive,
            archivedAt: t.archivedAt?.toISOString() ?? null,
            itemCount: t._count.items,
            runCount: t._count.runs,
            createdBy: t.createdBy,
            createdAt: t.createdAt.toISOString(),
          })),
        };
      },
    },

    {
      name: "get_process_checklist",
      description:
        "Get one checklist template — returns the full ordered item tree with each item's " +
        "title, description, assignee, durationHours, parentId, position, and the list of dependsOn item ids.",
      requiredScope: "projects.read",
      inputSchema: {
        type: "object",
        properties: {
          templateId: { type: "string" },
        },
        required: ["templateId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "templateId");
        if (!id) throw new Error("templateId is required");
        await assertProcessChecklistTemplateInWorkspace(ctx, id);
        const result = await processChecklistService.getTemplate(ctx.prisma, id, ctx.connection.userId);
        if ("error" in result) throw new Error(result.message);
        const t = result.data;
        return {
          id: t.id,
          name: t.name,
          description: t.description,
          isActive: t.isActive,
          archivedAt: t.archivedAt?.toISOString() ?? null,
          items: t.items.map((it) => ({
            id: it.id,
            parentId: it.parentId,
            position: it.position,
            title: it.title,
            description: it.description,
            assignee: it.assignee,
            durationHours: it.durationHours,
            dependsOn: it.outgoingDeps.map((d) => d.dependsOnId),
          })),
        };
      },
    },

    {
      name: "start_process_checklist_run",
      description:
        "Start a new run of a process-checklist template. Snapshots all items into runtime " +
        "state, marks dependency-free items as ready, and notifies their assignees. Returns the runId.",
      requiredScope: "projects.write",
      inputSchema: {
        type: "object",
        properties: {
          templateId: { type: "string" },
        },
        required: ["templateId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "templateId");
        if (!id) throw new Error("templateId is required");
        await assertProcessChecklistTemplateInWorkspace(ctx, id);
        const result = await processChecklistService.startRun(ctx.prisma, {
          templateId: id,
          startedById: ctx.connection.userId,
        });
        if ("error" in result) throw new Error(result.message);
        return result.data;
      },
    },

    {
      name: "get_process_checklist_run",
      description:
        "Get the runtime state of a checklist run — every run-item with status (blocked/ready/" +
        "in_progress/completed/skipped), assignee, dueAt, the originating item, and its dependsOn list. " +
        "Use this to see what's blocking what.",
      requiredScope: "projects.read",
      inputSchema: {
        type: "object",
        properties: {
          runId: { type: "string" },
        },
        required: ["runId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "runId");
        if (!id) throw new Error("runId is required");
        await assertProcessChecklistRunInWorkspace(ctx, id);
        const result = await processChecklistService.getRun(ctx.prisma, id, ctx.connection.userId);
        if ("error" in result) throw new Error(result.message);
        const r = result.data;
        return {
          id: r.id,
          template: r.template,
          status: r.status,
          startedAt: r.startedAt.toISOString(),
          completedAt: r.completedAt?.toISOString() ?? null,
          sourceFormProcessInstanceId: r.sourceFormProcessInstanceId,
          sourceNodeRef: r.sourceNodeRef,
          items: (r.items as Array<Record<string, unknown>>).map((ri) => {
            const item = ri["item"] as Record<string, unknown>;
            const deps = (item["outgoingDeps"] as Array<{ dependsOnId: string }> | undefined) ?? [];
            return {
              id: ri["id"],
              itemId: ri["itemId"],
              title: item["title"],
              description: item["description"],
              parentId: item["parentId"],
              durationHours: item["durationHours"],
              dependsOn: deps.map((d) => d.dependsOnId),
              status: ri["status"],
              assignee: ri["assignee"],
              dueAt: (ri["dueAt"] as Date | null)?.toISOString() ?? null,
              startedAt: (ri["startedAt"] as Date | null)?.toISOString() ?? null,
              completedAt: (ri["completedAt"] as Date | null)?.toISOString() ?? null,
              completedById: ri["completedById"],
            };
          }),
        };
      },
    },

    {
      name: "complete_checklist_item",
      description:
        "Mark a checklist run-item as in_progress, completed, or skipped. On completion, the engine " +
        "re-evaluates blocked items and notifies any newly-eligible assignees. If this is the last item, " +
        "the run is marked COMPLETED and any FormProcess instance that spawned it advances automatically. " +
        "`runItemId` comes from get_process_checklist_run.",
      requiredScope: "projects.write",
      inputSchema: {
        type: "object",
        properties: {
          runItemId: { type: "string" },
          status: { type: "string", enum: ["in_progress", "completed", "skipped"] },
        },
        required: ["runItemId", "status"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const runItemId = stringArg(args, "runItemId");
        const status = stringArg(args, "status") as "in_progress" | "completed" | "skipped" | undefined;
        if (!runItemId || !status) throw new Error("runItemId and status are required");
        await assertProcessChecklistRunItemInWorkspace(ctx, runItemId);
        const result = await processChecklistService.setRunItemStatus(ctx.prisma, {
          runItemId,
          actorUserId: ctx.connection.userId,
          nextStatus: status,
        });
        if ("error" in result) throw new Error(result.message);
        return result.data;
      },
    },
  ];
}
