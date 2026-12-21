import type { FastifyInstance } from "fastify";
import { CreateSectionSchema, UpdateSectionSchema, ReorderSectionsSchema } from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { isServiceError } from "../lib/service-result.js";
import * as sectionService from "../services/section.service.js";

export default async function sectionsRoute(fastify: FastifyInstance) {
  // GET /projects/:projectId/sections
  fastify.get<{ Params: { projectId: string } }>("/projects/:projectId/sections", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const result = await sectionService.listSections(fastify.prisma, request.params.projectId, request.user.id);
    if (isServiceError(result)) {
      return reply.status(403).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });

  // POST /projects/:projectId/sections
  fastify.post<{ Params: { projectId: string } }>("/projects/:projectId/sections", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const data = validate(CreateSectionSchema, request.body);
    const result = await sectionService.createSection(fastify.prisma, request.params.projectId, request.user.id, data);

    if (isServiceError(result)) {
      return reply.status(403).send(error(result.error, result.message));
    }
    // Broadcast so other open boards pick the new section up without a manual
    // refresh (mirrors the reorder emit below).
    const createdProject = await fastify.prisma.project.findUnique({ where: { id: request.params.projectId }, select: { workspaceId: true } });
    if (createdProject) {
      fastify.socketService?.emitToWorkspace(createdProject.workspaceId, "section:created", { projectId: request.params.projectId, sectionId: result.data.id });
    }
    return reply.status(201).send(success(result.data));
  });

  // PATCH /sections/:sectionId
  fastify.patch<{ Params: { sectionId: string } }>("/sections/:sectionId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const data = validate(UpdateSectionSchema, request.body);
    const result = await sectionService.updateSection(fastify.prisma, request.params.sectionId, request.user.id, data);

    if (isServiceError(result)) {
      const status = result.error === "FORBIDDEN" ? 403 : 404;
      return reply.status(status).send(error(result.error, result.message));
    }
    const updatedProjectId = result.data.projectId;
    const updatedProject = await fastify.prisma.project.findUnique({ where: { id: updatedProjectId }, select: { workspaceId: true } });
    if (updatedProject) {
      fastify.socketService?.emitToWorkspace(updatedProject.workspaceId, "section:updated", { projectId: updatedProjectId, sectionId: request.params.sectionId });
    }
    return reply.send(success(result.data));
  });

  // DELETE /sections/:sectionId
  fastify.delete<{ Params: { sectionId: string } }>("/sections/:sectionId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const result = await sectionService.deleteSection(fastify.prisma, request.params.sectionId, request.user.id);

    if (isServiceError(result)) {
      const status = result.error === "FORBIDDEN" ? 403 : 404;
      return reply.status(status).send(error(result.error, result.message));
    }
    const deletedProjectId = result.data.projectId;
    const deletedProject = await fastify.prisma.project.findUnique({ where: { id: deletedProjectId }, select: { workspaceId: true } });
    if (deletedProject) {
      fastify.socketService?.emitToWorkspace(deletedProject.workspaceId, "section:deleted", { projectId: deletedProjectId, sectionId: request.params.sectionId });
    }
    return reply.send(success(result.data));
  });

  // POST /projects/:projectId/sections/reorder
  fastify.post<{ Params: { projectId: string } }>("/projects/:projectId/sections/reorder", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const data = validate(ReorderSectionsSchema, request.body);
    const result = await sectionService.reorderSections(fastify.prisma, request.params.projectId, request.user.id, data.sections);

    if (isServiceError(result)) {
      const status = result.error === "VALIDATION_ERROR" ? 400 : 403;
      return reply.status(status).send(error(result.error, result.message));
    }
    // Get workspace ID for socket emission
    const project = await fastify.prisma.project.findUnique({ where: { id: request.params.projectId }, select: { workspaceId: true } });
    if (project) {
      fastify.socketService?.emitToWorkspace(project.workspaceId, "section:reordered", { projectId: request.params.projectId, sections: data.sections });
    }
    return reply.send(success(result.data));
  });
}
