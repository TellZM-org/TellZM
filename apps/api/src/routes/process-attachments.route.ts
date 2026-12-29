import type { FastifyInstance } from "fastify";
import * as service from "../services/process-attachment.service.js";
import { requireInstanceReader, requireStageActor } from "../services/form-process/engine.service.js";
import { success, error } from "../lib/response.js";
import { isServiceError } from "../lib/service-result.js";
import { workspaceGuard, resolveFormProcessInstance } from "../lib/workspace-guard.js";

const MAX_INLINE_BYTES = 1024 * 1024 * 2; // 2 MB cap on the encoded blob

function statusFor(code: string): number {
  switch (code) {
    case "NOT_FOUND": return 404;
    case "UNAUTHORIZED": return 401;
    case "FORBIDDEN": return 403;
    case "VALIDATION": case "BAD_REQUEST": return 400;
    // Spec 078 T166: plan-gated refusals answer 403 with the reason and the
    // upgrade link in `details` (the T165 convention).
    case "PLAN_LIMIT_EXCEEDED": case "PLAN_CAPABILITY_REQUIRED": return 403;
    default: return 500;
  }
}

export default async function processAttachmentsRoutes(fastify: FastifyInstance) {
  // ─── Tenancy guard — instance → workspace (spec 078, access-control.md §2) ─
  //
  // Attachment events belong to a form-process instance; without this guard a
  // signed-in stranger could read another workspace's attachment audit log and
  // append events to it. Both rights are asked in the handler: read =
  // view_processes or a step held in the instance (T251); write = whoever may
  // fill in the step the file belongs to (spec 088).
  fastify.addHook("preHandler", workspaceGuard({
    resolvers: { instanceId: resolveFormProcessInstance },
  }));

  // List the full audit log for an instance — added/removed/replaced events
  // for every attachment field across every stage. The Status view's history
  // section consumes this.
  fastify.get<{ Params: { instanceId: string } }>(
    "/form-process-instances/:instanceId/attachments",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const refusal = await requireInstanceReader(fastify.prisma, request.params.instanceId, request.user.id);
      if (refusal) return reply.status(statusFor(refusal.error)).send(error(refusal.error, refusal.message));
      const result = await service.listAttachmentEvents(fastify.prisma, request.params.instanceId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // Append a new event. Body shape:
  //   { stageRef, fieldKey, action, file: { fileId, fileName, mimeType, size, dataUrl?, storageUrl? } }
  fastify.post<{
    Params: { instanceId: string };
    Body: {
      stageRef: string;
      fieldKey: string;
      action: string;
      file: {
        fileId: string;
        fileName: string;
        mimeType: string;
        size: number;
        dataUrl?: string;
        storageUrl?: string;
      };
    };
  }>(
    "/form-process-instances/:instanceId/attachments",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = request.body;
      if (!body || !body.file) {
        return reply.status(400).send(error("VALIDATION", "Body must include `file`"));
      }
      // Cap the inline payload — base64 expands ~33%, plus the data: prefix.
      if (body.file.dataUrl && body.file.dataUrl.length > MAX_INLINE_BYTES) {
        return reply.status(400).send(error("VALIDATION", `Inline file too large (max ${MAX_INLINE_BYTES} bytes; switch to storageUrl for larger files)`));
      }
      const refusal = await requireStageActor(fastify.prisma, request.params.instanceId, [body.stageRef], request.user.id);
      if (refusal) return reply.status(statusFor(refusal.error)).send(error(refusal.error, refusal.message));
      const result = await service.recordAttachmentEvent(fastify.prisma, {
        instanceId: request.params.instanceId,
        stageRef: body.stageRef,
        fieldKey: body.fieldKey,
        action: body.action as service.AttachmentAction,
        file: {
          fileId: body.file.fileId,
          fileName: body.file.fileName,
          mimeType: body.file.mimeType,
          size: body.file.size,
          dataUrl: body.file.dataUrl,
          storageUrl: body.file.storageUrl,
        },
        byUserId: request.user.id,
      });
      if (isServiceError(result)) {
        const details = (result as { details?: unknown }).details;
        return reply.status(statusFor(result.error)).send(error(result.error, result.message, details));
      }
      return reply.status(201).send(success(result.data));
    },
  );
}
