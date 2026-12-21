import * as taskService from "../../task.service.js";
import * as commentService from "../../comment.service.js";
import * as fileUploadService from "../../file-upload.service.js";
import type { ToolDefinition } from "./types.js";
import { stringArg } from "./types.js";
import {
  assertAttachmentInWorkspace,
  assertProjectInWorkspace,
  assertTaskCommentInWorkspace,
  assertTaskInWorkspace,
} from "./tenancy.js";

function summariseTask(t: Record<string, unknown>) {
  const assignee = t["assignee"] as
    | { id: string; name: string | null; email: string }
    | null
    | undefined;
  const tags = (t["tags"] as Array<{ tag?: { id: string; name: string; color?: string | null } }> | undefined) ?? [];
  return {
    id: t["id"],
    title: t["title"],
    status: t["status"],
    priority: t["priority"],
    sectionId: t["sectionId"],
    subSectionId: t["subSectionId"],
    parentTaskId: t["parentTaskId"],
    projectId: t["projectId"],
    teamId: t["teamId"] ?? null,
    assignee: assignee ? { id: assignee.id, name: assignee.name, email: assignee.email } : null,
    dueDate: t["dueDate"] ? new Date(t["dueDate"] as string).toISOString() : null,
    startDate: t["startDate"] ? new Date(t["startDate"] as string).toISOString() : null,
    tags: tags.map((tt) => tt.tag).filter(Boolean),
    createdAt: t["createdAt"] ? new Date(t["createdAt"] as string).toISOString() : null,
    updatedAt: t["updatedAt"] ? new Date(t["updatedAt"] as string).toISOString() : null,
  };
}

export function getTasksTools(): ToolDefinition[] {
  return [
    {
      name: "list_tasks",
      description:
        "List tasks in a project with optional filters (status, priority, assignee, section, search). Use list_projects first to get a projectId.",
      requiredScope: "tasks.read",
      inputSchema: {
        type: "object",
        properties: {
          projectId: { type: "string", description: "The project to list tasks from" },
          status: { type: "string", description: "Filter by status (e.g. todo, in_progress, done)" },
          priority: {
            type: "string",
            enum: ["URGENT", "HIGH", "MEDIUM", "LOW", "NONE"],
            description: "Filter by priority",
          },
          assigneeId: { type: "string", description: "Filter by assignee user id" },
          sectionId: { type: "string", description: "Filter by section id" },
          search: { type: "string", description: "Case-insensitive title substring match" },
          includeSubtasks: {
            type: "boolean",
            description: "Include nested sub-tasks in the response (default true)",
          },
        },
        required: ["projectId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const projectId = stringArg(args, "projectId");
        if (!projectId) throw new Error("projectId is required");
        await assertProjectInWorkspace(ctx, projectId);
        const filters = {
          status: stringArg(args, "status"),
          priority: stringArg(args, "priority"),
          assigneeId: stringArg(args, "assigneeId"),
          sectionId: stringArg(args, "sectionId"),
          search: stringArg(args, "search"),
          includeSubtasks: (args["includeSubtasks"] as boolean | undefined) ?? true,
        };
        const result = await taskService.listTasks(
          ctx.prisma,
          projectId,
          ctx.connection.userId,
          filters,
        );
        if ("error" in result) throw new Error(result.message);
        const tasks = result.data as Array<Record<string, unknown>>;
        return {
          items: tasks.map(summariseTask),
          total: tasks.length,
        };
      },
    },
    {
      name: "get_task",
      description:
        "Get one task's full detail including description (plain text), tags, custom field values, and parent/child relationships.",
      requiredScope: "tasks.read",
      inputSchema: {
        type: "object",
        properties: {
          taskId: { type: "string" },
        },
        required: ["taskId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const taskId = stringArg(args, "taskId");
        if (!taskId) throw new Error("taskId is required");
        await assertTaskInWorkspace(ctx, taskId);
        const task = await taskService.getTask(ctx.prisma, taskId, ctx.connection.userId);
        if (!task) throw new Error("Task not found or you do not have access");
        const t = task as Record<string, unknown>;
        const base = summariseTask(t);
        return {
          ...base,
          description: t["description"] ?? null,
          estimateMinutes: t["estimateMinutes"] ?? null,
          completedAt: t["completedAt"] ? new Date(t["completedAt"] as string).toISOString() : null,
          checklistItems: t["checklistItems"] ?? [],
          subtaskCount: Array.isArray(t["subtasks"]) ? (t["subtasks"] as unknown[]).length : 0,
          activity: Array.isArray(t["activityLog"])
            ? (t["activityLog"] as Array<Record<string, unknown>>).slice(0, 5).map((a) => ({
                type: a["type"],
                createdAt: a["createdAt"]
                  ? new Date(a["createdAt"] as string).toISOString()
                  : null,
              }))
            : [],
        };
      },
    },
    {
      name: "search_tasks",
      description:
        "Search tasks across every project in the connected workspace. Same filters as list_tasks minus projectId.",
      requiredScope: "tasks.read",
      inputSchema: {
        type: "object",
        properties: {
          status: { type: "string" },
          priority: {
            type: "string",
            enum: ["URGENT", "HIGH", "MEDIUM", "LOW", "NONE"],
          },
          assigneeId: { type: "string" },
          projectId: { type: "string" },
          search: { type: "string" },
          limit: { type: "number", description: "Max tasks to return (default 100, hard max 500)" },
        },
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const filters = {
          status: stringArg(args, "status"),
          priority: stringArg(args, "priority"),
          assigneeId: stringArg(args, "assigneeId"),
          projectId: stringArg(args, "projectId"),
          search: stringArg(args, "search"),
          limit: typeof args["limit"] === "number" ? (args["limit"] as number) : undefined,
        };
        const scopedProjectId = filters.projectId;
        if (scopedProjectId) await assertProjectInWorkspace(ctx, scopedProjectId);
        const result = await taskService.listWorkspaceTasks(
          ctx.prisma,
          ctx.connection.workspaceId,
          ctx.connection.userId,
          filters,
        );
        const tasks = (result.data ?? []) as Array<Record<string, unknown>>;
        return {
          items: tasks.map(summariseTask),
          total: tasks.length,
        };
      },
    },
    {
      name: "create_task",
      description:
        "Create a new task in a project. Required: projectId and title. Optional: status, priority, assigneeId, dueDate (ISO), startDate (ISO), sectionId, parentTaskId, estimateMinutes, teamId.",
      requiredScope: "tasks.write",
      inputSchema: {
        type: "object",
        properties: {
          projectId: { type: "string" },
          title: { type: "string" },
          status: { type: "string", description: "e.g. todo, in_progress, done" },
          priority: { type: "string", enum: ["URGENT", "HIGH", "MEDIUM", "LOW", "NONE"] },
          assigneeId: { type: "string" },
          sectionId: { type: "string" },
          parentTaskId: { type: "string" },
          dueDate: { type: "string", description: "ISO 8601 datetime" },
          startDate: { type: "string", description: "ISO 8601 datetime" },
          estimateMinutes: { type: "number" },
          teamId: { type: "string", description: "Assign the task to a team" },
        },
        required: ["projectId", "title"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const projectId = stringArg(args, "projectId");
        const title = stringArg(args, "title");
        if (!projectId || !title) throw new Error("projectId and title are required");
        await assertProjectInWorkspace(ctx, projectId);
        const data: Record<string, unknown> = {
          projectId,
          title,
          status: stringArg(args, "status") ?? "todo",
        };
        const priority = stringArg(args, "priority");
        if (priority) data.priority = priority;
        const assigneeId = stringArg(args, "assigneeId");
        if (assigneeId) data.assigneeId = assigneeId;
        const sectionId = stringArg(args, "sectionId");
        if (sectionId) data.sectionId = sectionId;
        const parentTaskId = stringArg(args, "parentTaskId");
        if (parentTaskId) data.parentTaskId = parentTaskId;
        const dueDate = stringArg(args, "dueDate");
        if (dueDate) data.dueDate = dueDate;
        const startDate = stringArg(args, "startDate");
        if (startDate) data.startDate = startDate;
        if (typeof args["estimateMinutes"] === "number") {
          data.estimateMinutes = args["estimateMinutes"];
        }
        const teamId = stringArg(args, "teamId");
        if (teamId) data.teamId = teamId;
        const result = await taskService.createTask(
          ctx.prisma,
          ctx.connection.userId,
          data as Parameters<typeof taskService.createTask>[2],
        );
        if ("error" in result) throw new Error(result.message);
        return summariseTask(result.data as Record<string, unknown>);
      },
    },
    {
      name: "update_task",
      description:
        "Update fields on an existing task. Pass taskId and any subset of: title, description, status, priority, assigneeId, dueDate, startDate, sectionId, subSectionId, estimateMinutes, teamId. Null clears the field where allowed.",
      requiredScope: "tasks.write",
      inputSchema: {
        type: "object",
        properties: {
          taskId: { type: "string" },
          title: { type: "string" },
          description: {
            description:
              "Task description. Pass a plain string to set it as a single paragraph, or a TipTap-compatible JSON document for rich formatting. Null clears.",
          },
          status: { type: "string" },
          priority: { type: "string", enum: ["URGENT", "HIGH", "MEDIUM", "LOW", "NONE"] },
          assigneeId: { type: ["string", "null"] },
          dueDate: { type: ["string", "null"], description: "ISO 8601 datetime or null" },
          startDate: { type: ["string", "null"], description: "ISO 8601 datetime or null" },
          sectionId: { type: ["string", "null"] },
          subSectionId: { type: ["string", "null"] },
          estimateMinutes: { type: ["number", "null"] },
          teamId: { type: ["string", "null"], description: "Assign to a team, or null to unassign" },
        },
        required: ["taskId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const taskId = stringArg(args, "taskId");
        if (!taskId) throw new Error("taskId is required");
        await assertTaskInWorkspace(ctx, taskId);
        const patch: Record<string, unknown> = {};
        const copyable = [
          "title",
          "description",
          "status",
          "priority",
          "assigneeId",
          "dueDate",
          "startDate",
          "sectionId",
          "subSectionId",
          "estimateMinutes",
          "teamId",
        ];
        // Coerce a plain-string description into TipTap doc JSON so the
        // editor renders something sensible — otherwise the UI shows the
        // raw string as a fallback. Object input is passed through as-is.
        if (typeof args["description"] === "string") {
          args["description"] = {
            type: "doc",
            content: [
              { type: "paragraph", content: [{ type: "text", text: args["description"] }] },
            ],
          };
        }
        for (const key of copyable) {
          if (args[key] !== undefined) patch[key] = args[key];
        }
        const result = await taskService.updateTask(
          ctx.prisma,
          taskId,
          ctx.connection.userId,
          patch as Parameters<typeof taskService.updateTask>[3],
        );
        if ("error" in result) throw new Error(result.message);
        return summariseTask(result.data as Record<string, unknown>);
      },
    },
    {
      name: "move_task",
      description:
        "Move a task to a different section, make it a sub-task of another task, or reorder it. Pass taskId plus any of: sectionId, parentTaskId, projectId, sortOrder.",
      requiredScope: "tasks.write",
      inputSchema: {
        type: "object",
        properties: {
          taskId: { type: "string" },
          sectionId: { type: ["string", "null"] },
          parentTaskId: { type: ["string", "null"] },
          projectId: { type: "string" },
          sortOrder: { type: "number" },
        },
        required: ["taskId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const taskId = stringArg(args, "taskId");
        if (!taskId) throw new Error("taskId is required");
        await assertTaskInWorkspace(ctx, taskId);
        const data: Record<string, unknown> = {
          sortOrder: typeof args["sortOrder"] === "number" ? args["sortOrder"] : 0,
        };
        if (args["sectionId"] !== undefined) data.sectionId = args["sectionId"];
        if (args["parentTaskId"] !== undefined) data.parentTaskId = args["parentTaskId"];
        const projectId = stringArg(args, "projectId");
        if (projectId) data.projectId = projectId;
        const result = await taskService.moveTask(
          ctx.prisma,
          taskId,
          ctx.connection.userId,
          data as Parameters<typeof taskService.moveTask>[3],
        );
        if ("error" in result) throw new Error(result.message);
        return { ok: true };
      },
    },
    {
      name: "delete_task",
      description: "Delete a task by id. This is a hard delete (cascades to sub-tasks).",
      requiredScope: "tasks.write",
      inputSchema: {
        type: "object",
        properties: { taskId: { type: "string" } },
        required: ["taskId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const taskId = stringArg(args, "taskId");
        if (!taskId) throw new Error("taskId is required");
        await assertTaskInWorkspace(ctx, taskId);
        const result = await taskService.deleteTask(
          ctx.prisma,
          taskId,
          ctx.connection.userId,
        );
        if ("error" in result) throw new Error(result.message);
        return { ok: true };
      },
    },

    // ─── COMMENTS ────────────────────────────────────────────────

    {
      name: "list_task_comments",
      description: "List comments on a task in chronological order.",
      requiredScope: "tasks.read",
      inputSchema: {
        type: "object",
        properties: { taskId: { type: "string" } },
        required: ["taskId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const taskId = stringArg(args, "taskId");
        if (!taskId) throw new Error("taskId is required");
        await assertTaskInWorkspace(ctx, taskId);
        const result = await commentService.listComments(ctx.prisma, taskId, ctx.connection.userId);
        if ("error" in result) throw new Error(result.message);
        return { items: result.data, total: result.data.length };
      },
    },

    {
      name: "create_task_comment",
      description:
        "Add a comment to a task. `body` can be a plain string (rendered as a single paragraph) or a TipTap-compatible JSON document for formatted content.",
      requiredScope: "tasks.write",
      inputSchema: {
        type: "object",
        properties: {
          taskId: { type: "string" },
          body: { description: "Plain text or TipTap doc JSON" },
        },
        required: ["taskId", "body"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const taskId = stringArg(args, "taskId");
        if (!taskId) throw new Error("taskId is required");
        let body = args["body"] as unknown;
        if (typeof body === "string") {
          body = {
            type: "doc",
            content: [{ type: "paragraph", content: [{ type: "text", text: body }] }],
          };
        }
        if (!body || typeof body !== "object") throw new Error("body must be a string or doc object");
        await assertTaskInWorkspace(ctx, taskId);
        const result = await commentService.createComment(
          ctx.prisma,
          taskId,
          ctx.connection.userId,
          body as never,
        );
        if ("error" in result) throw new Error(result.message);
        return result.data;
      },
    },

    {
      name: "update_task_comment",
      description: "Edit your own comment. `body` follows the same shape as create_task_comment.",
      requiredScope: "tasks.write",
      inputSchema: {
        type: "object",
        properties: {
          commentId: { type: "string" },
          body: { description: "Plain text or TipTap doc JSON" },
        },
        required: ["commentId", "body"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const commentId = stringArg(args, "commentId");
        if (!commentId) throw new Error("commentId is required");
        let body = args["body"] as unknown;
        if (typeof body === "string") {
          body = {
            type: "doc",
            content: [{ type: "paragraph", content: [{ type: "text", text: body }] }],
          };
        }
        if (!body || typeof body !== "object") throw new Error("body must be a string or doc object");
        await assertTaskCommentInWorkspace(ctx, commentId);
        const result = await commentService.updateComment(
          ctx.prisma,
          commentId,
          ctx.connection.userId,
          body as never,
        );
        if ("error" in result) throw new Error(result.message);
        return result.data;
      },
    },

    {
      name: "delete_task_comment",
      description: "Delete one of your own comments by id.",
      requiredScope: "tasks.write",
      inputSchema: {
        type: "object",
        properties: { commentId: { type: "string" } },
        required: ["commentId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const commentId = stringArg(args, "commentId");
        if (!commentId) throw new Error("commentId is required");
        await assertTaskCommentInWorkspace(ctx, commentId);
        const result = await commentService.deleteComment(ctx.prisma, commentId, ctx.connection.userId);
        if ("error" in result) throw new Error(result.message);
        return { ok: true };
      },
    },

    // ─── ATTACHMENTS ────────────────────────────────────────────

    {
      name: "list_task_attachments",
      description: "List file attachments on a task with public URLs and metadata.",
      requiredScope: "tasks.read",
      inputSchema: {
        type: "object",
        properties: { taskId: { type: "string" } },
        required: ["taskId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const taskId = stringArg(args, "taskId");
        if (!taskId) throw new Error("taskId is required");
        await assertTaskInWorkspace(ctx, taskId);
        const result = await fileUploadService.listAttachmentsForTask(
          ctx.prisma,
          ctx.connection.userId,
          taskId,
        );
        if ("error" in result) throw new Error(result.message);
        return { items: result.data, total: result.data.length };
      },
    },

    {
      name: "create_task_attachment_from_url",
      description:
        "Attach a file to a task by fetching it from a URL. The server downloads the bytes, validates them against the workspace upload policy (extension + size + magic-byte sniff + optional scanner), and stores the result in the workspace's S3 bucket. Allowed types: Word, Excel, PDF, CSV, TXT, and common image formats — full whitelist set per-workspace.",
      requiredScope: "tasks.write",
      inputSchema: {
        type: "object",
        properties: {
          taskId: { type: "string" },
          sourceUrl: { type: "string", description: "http(s) URL to fetch the file from" },
          name: { type: "string", description: "Optional filename override (used for the display label)" },
        },
        required: ["taskId", "sourceUrl"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const taskId = stringArg(args, "taskId");
        const sourceUrl = stringArg(args, "sourceUrl");
        if (!taskId || !sourceUrl) throw new Error("taskId and sourceUrl are required");
        await assertTaskInWorkspace(ctx, taskId);
        const name = stringArg(args, "name");
        const result = await fileUploadService.uploadFromUrl(
          ctx.prisma,
          ctx.connection.userId,
          { kind: "task", taskId },
          { sourceUrl, ...(name ? { name } : {}) },
        );
        if ("error" in result) throw new Error(result.message);
        return result.data;
      },
    },

    {
      name: "create_comment_attachment_from_url",
      description:
        "Attach a file to a task comment by fetching it from a URL. Same validation pipeline as create_task_attachment_from_url.",
      requiredScope: "tasks.write",
      inputSchema: {
        type: "object",
        properties: {
          commentId: { type: "string" },
          sourceUrl: { type: "string" },
          name: { type: "string" },
        },
        required: ["commentId", "sourceUrl"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const commentId = stringArg(args, "commentId");
        const sourceUrl = stringArg(args, "sourceUrl");
        if (!commentId || !sourceUrl) throw new Error("commentId and sourceUrl are required");
        await assertTaskCommentInWorkspace(ctx, commentId);
        const name = stringArg(args, "name");
        const result = await fileUploadService.uploadFromUrl(
          ctx.prisma,
          ctx.connection.userId,
          { kind: "comment", commentId },
          { sourceUrl, ...(name ? { name } : {}) },
        );
        if ("error" in result) throw new Error(result.message);
        return result.data;
      },
    },

    {
      name: "delete_attachment",
      description:
        "Delete an attachment by id. The uploader can always delete their own; workspace admins / owners can delete any. The underlying S3 object is removed best-effort.",
      requiredScope: "tasks.write",
      inputSchema: {
        type: "object",
        properties: { attachmentId: { type: "string" } },
        required: ["attachmentId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const attachmentId = stringArg(args, "attachmentId");
        if (!attachmentId) throw new Error("attachmentId is required");
        await assertAttachmentInWorkspace(ctx, attachmentId);
        const result = await fileUploadService.deleteAttachment(
          ctx.prisma,
          ctx.connection.userId,
          attachmentId,
        );
        if ("error" in result) throw new Error(result.message);
        return { ok: true };
      },
    },
  ];
}
