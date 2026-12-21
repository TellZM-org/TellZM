import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  CreateTaskSchema, UpdateTaskSchema, MoveTaskSchema, BulkTaskSchema,
  CreateTaskLinkSchema, CreateChecklistItemSchema, UpdateChecklistItemSchema,
  ReorderChecklistSchema,
} from "@axon/shared-types";

const ReorderProjectTasksSchema = z.object({
  items: z.array(
    z.object({
      id: z.string().min(1),
      parentTaskId: z.string().min(1).nullable(),
      sectionId: z.string().min(1).nullable().optional(),
      subSectionId: z.string().min(1).nullable().optional(),
    }),
  ),
});
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { isServiceError } from "../lib/service-result.js";
import { socketIdFrom } from "../lib/socket-id.js";
import * as taskService from "../services/task.service.js";
import * as taskLinkService from "../services/task-link.service.js";
import * as checklistService from "../services/checklist.service.js";
import * as commentService from "../services/comment.service.js";
import * as taskWatcherService from "../services/task-watcher.service.js";
import * as errorLogService from "../services/process/error-log.service.js";

/** Body of POST /tasks/:taskId/watchers. Without a userId, the caller watches the task. */
const WatchTaskBodySchema = z.object({ userId: z.string().min(1).max(64).optional() });

/** The HTTP status of a watcher refusal (contracts/api.md "Task watchers"). */
function watcherStatus(code: string): number {
  if (code === "FORBIDDEN") return 403;
  if (code === "INVALID_WATCHER") return 400;
  return 404;
}

const ReopenTaskBodySchema = z.object({
  reasonCategory: z
    .enum(["MISSING_STEP", "UNCLEAR_GUIDANCE", "WRONG_TEMPLATE", "DEPENDENCY_FAILED", "EXTERNAL_DELAY"])
    .optional(),
  reasonNote: z.string().max(1000).optional(),
});

export default async function tasksRoute(fastify: FastifyInstance) {
  // ─── TASK CRUD ──────────────────────────────────────────────

  // GET /workspaces/:workspaceId/tasks — workspace-wide task list (all projects the user can view)
  fastify.get<{ Params: { workspaceId: string }; Querystring: Record<string, string> }>(
    "/workspaces/:workspaceId/tasks",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const q = request.query;
      const filters = {
        status: q["status"],
        assigneeId: q["assigneeId"],
        priority: q["priority"],
        projectId: q["projectId"],
        search: q["search"],
        tagIds: q["tagIds"] ? q["tagIds"].split(",") : undefined,
        limit: q["limit"] ? Number(q["limit"]) : undefined,
      };
      const result = await taskService.listWorkspaceTasks(
        fastify.prisma,
        request.params.workspaceId,
        request.user.id,
        filters,
      );
      if (isServiceError(result)) return reply.status(403).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // GET /projects/:projectId/tasks
  fastify.get<{ Params: { projectId: string }; Querystring: Record<string, string> }>(
    "/projects/:projectId/tasks",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const q = request.query;
      const filters = {
        status: q["status"],
        assigneeId: q["assigneeId"],
        priority: q["priority"],
        sectionId: q["sectionId"],
        search: q["search"],
        tagIds: q["tagIds"] ? q["tagIds"].split(",") : undefined,
        includeSubtasks: q["includeSubtasks"] === "true" || q["includeSubtasks"] === "1",
        includeChecklists: q["includeChecklists"] === "true" || q["includeChecklists"] === "1",
      };
      const result = await taskService.listTasks(fastify.prisma, request.params.projectId, request.user.id, filters);
      if (isServiceError(result)) return reply.status(403).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // POST /tasks
  // The service publishes the change (socket, outbound, workflow events), so the route does not.
  fastify.post("/tasks", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const data = validate(CreateTaskSchema, request.body);
    const result = await taskService.createTask(fastify.prisma, request.user.id, data, {
      senderSocketId: socketIdFrom(request),
    });
    if (isServiceError(result)) return reply.status(403).send(error(result.error, result.message));
    return reply.status(201).send(success(result.data));
  });

  // GET /tasks/:taskId
  fastify.get<{ Params: { taskId: string } }>("/tasks/:taskId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const task = await taskService.getTask(fastify.prisma, request.params.taskId, request.user.id);
    if (!task) return reply.status(404).send(error("NOT_FOUND", "Task not found"));
    return reply.send(success(task));
  });

  // PATCH /tasks/:taskId
  fastify.patch<{ Params: { taskId: string } }>("/tasks/:taskId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const data = validate(UpdateTaskSchema, request.body);
    const result = await taskService.updateTask(fastify.prisma, request.params.taskId, request.user.id, data, {
      senderSocketId: socketIdFrom(request),
    });
    if (isServiceError(result)) {
      // Mandatory-checklist guard (feature 031, FR-003)
      if (result.error === "CHECKLIST_BLOCKED") {
        const details = (result as unknown as { details?: unknown }).details;
        return reply.status(400).send(error(result.error, result.message, details));
      }
      const status = result.error === "FORBIDDEN" ? 403 : 404;
      return reply.status(status).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });

  // DELETE /tasks/:taskId
  fastify.delete<{ Params: { taskId: string } }>("/tasks/:taskId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const result = await taskService.deleteTask(fastify.prisma, request.params.taskId, request.user.id, {
      senderSocketId: socketIdFrom(request),
    });
    if (isServiceError(result)) {
      const status = result.error === "FORBIDDEN" ? 403 : 404;
      return reply.status(status).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });

  // POST /tasks/:taskId/move
  fastify.post<{ Params: { taskId: string } }>("/tasks/:taskId/move", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const data = validate(MoveTaskSchema, request.body);
    const result = await taskService.moveTask(fastify.prisma, request.params.taskId, request.user.id, data, {
      senderSocketId: socketIdFrom(request),
    });
    if (isServiceError(result)) {
      const status = result.error === "FORBIDDEN" ? 403 : 404;
      return reply.status(status).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });

  // POST /tasks/:taskId/duplicate
  fastify.post<{ Params: { taskId: string } }>("/tasks/:taskId/duplicate", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const result = await taskService.duplicateTask(fastify.prisma, request.params.taskId, request.user.id, {
      senderSocketId: socketIdFrom(request),
    });
    if (isServiceError(result)) {
      const status = result.error === "FORBIDDEN" ? 403 : 404;
      return reply.status(status).send(error(result.error, result.message));
    }
    return reply.status(201).send(success(result.data));
  });

  // POST /tasks/:taskId/reopen — reopen a completed task with an error reason
  // (feature 031, FR-019). Reason category is required for tasks belonging to
  // a process template instance and optional otherwise.
  fastify.post<{ Params: { taskId: string } }>("/tasks/:taskId/reopen", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const body = request.body ? validate(ReopenTaskBodySchema, request.body) : { reasonCategory: undefined, reasonNote: undefined };
    const result = await errorLogService.reopenTaskWithReason(
      fastify.prisma,
      request.params.taskId,
      request.user.id,
      body.reasonCategory,
      body.reasonNote,
    );
    if (isServiceError(result)) {
      const status =
        result.error === "FORBIDDEN" ? 403 :
        result.error === "VALIDATION_ERROR" ? 400 :
        404;
      return reply.status(status).send(error(result.error, result.message));
    }
    fastify.socketService?.emitToWorkspace(
      result.data.workspaceId,
      "task:reopened",
      { taskId: request.params.taskId, reopenedAt: result.data.reopenedAt, errorLogId: result.data.errorLogId },
    );
    return reply.send(success(result.data));
  });

  // POST /projects/:projectId/tasks/reorder
  fastify.post<{ Params: { projectId: string } }>(
    "/projects/:projectId/tasks/reorder",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(ReorderProjectTasksSchema, request.body);
      const result = await taskService.reorderProjectTasks(
        fastify.prisma,
        request.params.projectId,
        request.user.id,
        data.items,
        { senderSocketId: socketIdFrom(request) },
      );
      if (isServiceError(result)) {
        const status = result.error === "FORBIDDEN" ? 403 : result.error === "VALIDATION" ? 400 : 404;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // POST /tasks/bulk
  fastify.post("/tasks/bulk", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const data = validate(BulkTaskSchema, request.body);
    const result = await taskService.bulkAction(fastify.prisma, request.user.id, data.action, data.taskIds, data.payload, {
      senderSocketId: socketIdFrom(request),
    });
    if (isServiceError(result)) return reply.status(403).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });

  // GET /tasks/:taskId/activity
  fastify.get<{ Params: { taskId: string } }>("/tasks/:taskId/activity", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const activity = await taskService.getTaskActivity(fastify.prisma, request.params.taskId, request.user.id);
    if (!activity) return reply.status(404).send(error("NOT_FOUND", "Task not found"));
    return reply.send(success(activity));
  });

  // ─── TASK LINKS ─────────────────────────────────────────────

  // POST /tasks/:taskId/links
  fastify.post<{ Params: { taskId: string } }>("/tasks/:taskId/links", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const data = validate(CreateTaskLinkSchema, request.body);
    const result = await taskLinkService.createLink(fastify.prisma, request.user.id, request.params.taskId, data);
    if (isServiceError(result)) {
      const status = result.error === "CONFLICT" ? 409 : result.error === "BAD_REQUEST" ? 400 : 404;
      return reply.status(status).send(error(result.error, result.message));
    }
    return reply.status(201).send(success(result.data));
  });

  // DELETE /tasks/:taskId/links/:linkId
  fastify.delete<{ Params: { taskId: string; linkId: string } }>("/tasks/:taskId/links/:linkId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const result = await taskLinkService.deleteLink(
      fastify.prisma,
      request.user.id,
      request.params.linkId,
      request.params.taskId,
    );
    if (isServiceError(result)) {
      return reply.status(404).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });

  // GET /tasks/:taskId/links
  fastify.get<{ Params: { taskId: string } }>("/tasks/:taskId/links", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const links = await taskLinkService.getLinksForTask(fastify.prisma, request.params.taskId, request.user.id);
    if (!links) return reply.status(404).send(error("NOT_FOUND", "Task not found"));
    return reply.send(success(links));
  });

  // ─── CHECKLIST ITEMS ────────────────────────────────────────

  // POST /tasks/:taskId/checklist
  fastify.post<{ Params: { taskId: string } }>("/tasks/:taskId/checklist", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const data = validate(CreateChecklistItemSchema, request.body);
    const result = await checklistService.createItem(fastify.prisma, request.params.taskId, request.user.id, data);
    if (isServiceError(result)) {
      const status = result.error === "FORBIDDEN" ? 403 : 404;
      return reply.status(status).send(error(result.error, result.message));
    }
    return reply.status(201).send(success(result.data));
  });

  // PATCH /tasks/:taskId/checklist/:itemId
  fastify.patch<{ Params: { taskId: string; itemId: string } }>("/tasks/:taskId/checklist/:itemId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const data = validate(UpdateChecklistItemSchema, request.body);
    const result = await checklistService.updateItem(
      fastify.prisma,
      request.params.itemId,
      request.user.id,
      data,
      request.params.taskId,
    );
    if (isServiceError(result)) {
      const status = result.error === "FORBIDDEN" ? 403 : 404;
      return reply.status(status).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });

  // DELETE /tasks/:taskId/checklist/:itemId
  fastify.delete<{ Params: { taskId: string; itemId: string } }>("/tasks/:taskId/checklist/:itemId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const result = await checklistService.deleteItem(
      fastify.prisma,
      request.params.itemId,
      request.user.id,
      request.params.taskId,
    );
    if (isServiceError(result)) {
      return reply.status(404).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });

  // POST /tasks/:taskId/checklist/:itemId/flag — flag a checklist item as confusing
  fastify.post<{ Params: { taskId: string; itemId: string }; Body?: { reason?: string } }>(
    "/tasks/:taskId/checklist/:itemId/flag",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const reason = (request.body as { reason?: string } | undefined)?.reason;
      const result = await checklistService.flagItem(
        fastify.prisma,
        request.params.itemId,
        request.user.id,
        reason,
        request.params.taskId,
      );
      if (isServiceError(result)) {
        return reply.status(404).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // DELETE /tasks/:taskId/checklist/:itemId/flag — withdraw the user's flag
  fastify.delete<{ Params: { taskId: string; itemId: string } }>(
    "/tasks/:taskId/checklist/:itemId/flag",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await checklistService.unflagItem(
        fastify.prisma,
        request.params.itemId,
        request.user.id,
        request.params.taskId,
      );
      if (isServiceError(result)) {
        return reply.status(404).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // POST /tasks/:taskId/checklist/reorder
  fastify.post<{ Params: { taskId: string } }>("/tasks/:taskId/checklist/reorder", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const data = validate(ReorderChecklistSchema, request.body);
    const result = await checklistService.reorderItems(fastify.prisma, request.params.taskId, request.user.id, data.items);
    if (isServiceError(result)) {
      const status = result.error === "VALIDATION_ERROR" ? 400 : 404;
      return reply.status(status).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });

  // ─── WATCHERS (spec 080, T120, research R17 D1) ─────────────
  // The service checks access and publishes the socket event; the route only maps the answer.

  // GET /tasks/:taskId/watchers
  fastify.get<{ Params: { taskId: string } }>("/tasks/:taskId/watchers", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const result = await taskWatcherService.listWatchers(fastify.prisma, request.params.taskId, request.user.id);
    if (isServiceError(result)) return reply.status(watcherStatus(result.error)).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });

  // POST /tasks/:taskId/watchers — { userId? }; watching twice is not an error
  fastify.post<{ Params: { taskId: string } }>("/tasks/:taskId/watchers", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const body = validate(WatchTaskBodySchema, request.body ?? {});
    const result = await taskWatcherService.watchTask(
      fastify.prisma,
      request.params.taskId,
      request.user.id,
      body.userId ?? request.user.id,
      { senderSocketId: socketIdFrom(request) },
    );
    if (isServiceError(result)) return reply.status(watcherStatus(result.error)).send(error(result.error, result.message));
    return reply.status(201).send(success(result.data));
  });

  // DELETE /tasks/:taskId/watchers/:userId
  fastify.delete<{ Params: { taskId: string; userId: string } }>(
    "/tasks/:taskId/watchers/:userId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await taskWatcherService.unwatchTask(
        fastify.prisma,
        request.params.taskId,
        request.user.id,
        request.params.userId,
        { senderSocketId: socketIdFrom(request) },
      );
      if (isServiceError(result)) return reply.status(watcherStatus(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // ─── COMMENTS ───────────────────────────────────────────────

  // GET /tasks/:taskId/comments
  fastify.get<{ Params: { taskId: string } }>("/tasks/:taskId/comments", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const result = await commentService.listComments(fastify.prisma, request.params.taskId, request.user.id);
    if (isServiceError(result)) return reply.status(403).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });

  // POST /tasks/:taskId/comments
  fastify.post<{ Params: { taskId: string } }>("/tasks/:taskId/comments", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const body = (request.body as { body?: unknown })?.body;
    if (!body) return reply.status(400).send(error("VALIDATION_ERROR", "Comment body is required"));
    const result = await commentService.createComment(
      fastify.prisma,
      request.params.taskId,
      request.user.id,
      body as object,
      { senderSocketId: socketIdFrom(request) },
    );
    if (isServiceError(result)) return reply.status(403).send(error(result.error, result.message));
    return reply.status(201).send(success(result.data));
  });

  // PATCH /tasks/:taskId/comments/:commentId
  fastify.patch<{ Params: { taskId: string; commentId: string } }>("/tasks/:taskId/comments/:commentId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const body = (request.body as { body?: unknown })?.body;
    if (!body) return reply.status(400).send(error("VALIDATION_ERROR", "Comment body is required"));
    const result = await commentService.updateComment(
      fastify.prisma,
      request.params.commentId,
      request.user.id,
      body as object,
      { senderSocketId: socketIdFrom(request) },
    );
    if (isServiceError(result)) {
      const status = result.error === "FORBIDDEN" ? 403 : 404;
      return reply.status(status).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });

  // DELETE /tasks/:taskId/comments/:commentId
  fastify.delete<{ Params: { taskId: string; commentId: string } }>("/tasks/:taskId/comments/:commentId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const result = await commentService.deleteComment(
      fastify.prisma,
      request.params.commentId,
      request.user.id,
      { senderSocketId: socketIdFrom(request) },
    );
    if (isServiceError(result)) {
      const status = result.error === "FORBIDDEN" ? 403 : 404;
      return reply.status(status).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });
}
