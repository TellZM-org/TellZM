import type { FastifyInstance, FastifyReply } from "fastify";
import { CreateSectionSchema, UpdateSectionSchema, ReorderSectionsSchema } from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { isServiceError, type ServiceError } from "../lib/service-result.js";
import * as sectionService from "../services/section.service.js";

function refuse(reply: FastifyReply, refusal: ServiceError): FastifyReply {
  const status = refusal.error === "VALIDATION_ERROR" ? 400 : refusal.error === "FORBIDDEN" ? 403 : 404;
  return reply.status(status).send(error(refusal.error, refusal.message));
}

export default async function sectionsRoute(fastify: FastifyInstance) {
  // GET /projects/:projectId/sections
  fastify.get<{ Params: { projectId: string } }>("/projects/:projectId/sections", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const result = await sectionService.listSections(fastify.prisma, request.params.projectId, request.user.id);
    if (isServiceError(result)) return refuse(reply, result);
    return reply.send(success(result.data));
  });

  // POST /projects/:projectId/sections
  fastify.post<{ Params: { projectId: string } }>("/projects/:projectId/sections", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const data = validate(CreateSectionSchema, request.body);
    const result = await sectionService.createSection(fastify.prisma, request.params.projectId, request.user.id, data);

    if (isServiceError(result)) return refuse(reply, result);
    // Broadcast so other open boards pick the new section up without a manual
    // refresh.
    fastify.socketService?.emitToProject(result.workspaceId, { projectId: request.params.projectId }, "section:created", { projectId: request.params.projectId, sectionId: result.data.id });
    return reply.status(201).send(success(result.data));
  });

  // PATCH /sections/:sectionId
  fastify.patch<{ Params: { sectionId: string } }>("/sections/:sectionId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const data = validate(UpdateSectionSchema, request.body);
    const result = await sectionService.updateSection(fastify.prisma, request.params.sectionId, request.user.id, data);

    if (isServiceError(result)) return refuse(reply, result);
    fastify.socketService?.emitToProject(result.workspaceId, { projectId: result.data.projectId }, "section:updated", { projectId: result.data.projectId, sectionId: request.params.sectionId });
    return reply.send(success(result.data));
  });

  // DELETE /sections/:sectionId
  fastify.delete<{ Params: { sectionId: string } }>("/sections/:sectionId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const result = await sectionService.deleteSection(fastify.prisma, request.params.sectionId, request.user.id);

    if (isServiceError(result)) return refuse(reply, result);
    fastify.socketService?.emitToProject(result.workspaceId, { projectId: result.data.projectId }, "section:deleted", { projectId: result.data.projectId, sectionId: request.params.sectionId });
    return reply.send(success(result.data));
  });

  // POST /projects/:projectId/sections/reorder
  fastify.post<{ Params: { projectId: string } }>("/projects/:projectId/sections/reorder", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const data = validate(ReorderSectionsSchema, request.body);
    const result = await sectionService.reorderSections(fastify.prisma, request.params.projectId, request.user.id, data.sections);

    if (isServiceError(result)) return refuse(reply, result);
    fastify.socketService?.emitToProject(result.workspaceId, { projectId: request.params.projectId }, "section:reordered", { projectId: request.params.projectId, sections: data.sections });
    return reply.send(success(result.data));
  });
}
