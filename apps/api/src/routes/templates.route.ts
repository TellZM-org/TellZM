import type { FastifyInstance } from "fastify";
import {
  CreateComponentSchema,
  UpdateComponentSchema,
  ReorderComponentsSchema,
  InstantiateTemplateSchema,
} from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { isServiceError, isPlanError, sendPlanError } from "../lib/service-result.js";
import { workspaceGuard, resolveTemplate } from "../lib/workspace-guard.js";
import * as templateService from "../services/template.service.js";
import { hasCapability } from "../services/permission-resolver.service.js";
import * as instantiationService from "../services/template-instantiation.service.js";

export default async function templatesRoute(fastify: FastifyInstance) {
  // GET /templates/gallery — public (authenticated) list of global templates
  fastify.get("/templates/gallery", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const result = await templateService.listGalleryTemplates(fastify.prisma);
    return reply.send(success(result.data));
  });

  // GET /templates/gallery/:templateId — full detail for a global template (no workspace membership required)
  fastify.get<{ Params: { templateId: string } }>(
    "/templates/gallery/:templateId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const t = await fastify.prisma.template.findFirst({
        // Published only — the same rule as the gallery list and the import.
        where: { id: request.params.templateId, isGlobal: true, isPublished: true },
        include: { templateTasks: true },
      });
      if (!t) return reply.status(404).send(error("NOT_FOUND", "Template not found in gallery"));
      return reply.send(success(t));
    },
  );

  // POST /templates/gallery/:templateId/import — instantiate a global template directly as a project
  fastify.post<{
    Params: { templateId: string };
    Body: {
      workspaceId: string;
      name?: string;
      startDate?: string;
      assignRandomly?: boolean;
      variables?: Record<string, unknown>;
    };
  }>(
    "/templates/gallery/:templateId/import",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = request.body ?? ({} as { workspaceId: string });
      if (typeof body.workspaceId !== "string" || body.workspaceId === "") {
        return reply.status(400).send(error("VALIDATION", "workspaceId required"));
      }

      // Verify user is a member of the target workspace
      const member = await fastify.prisma.workspaceMember.findFirst({
        where: { workspaceId: body.workspaceId, userId: request.user.id, isActive: true, workspace: { deletedAt: null } },
      });
      // A caller who is not an active member of the target workspace gets the
      // same answer as for a workspace that does not exist; a guest of it may
      // not create a project.
      if (!member) {
        return reply.status(404).send(error("NOT_FOUND", "Workspace not found"));
      }
      if (member.role === "GUEST") {
        return reply.status(403).send(error("FORBIDDEN", "Guests cannot create projects"));
      }
      // Importing creates a project, so it needs what creating a project
      // needs: a workspace owner or admin, or the create_projects capability.
      if (
        member.role !== "OWNER" &&
        member.role !== "ADMIN" &&
        !(await hasCapability(fastify.prisma, request.user.id, body.workspaceId, "create_projects"))
      ) {
        return reply.status(403).send(error("FORBIDDEN", "Missing capability: create_projects"));
      }

      // Verify the template is a published global one
      const tpl = await fastify.prisma.template.findFirst({
        where: { id: request.params.templateId, isGlobal: true, isPublished: true },
      });
      if (!tpl) {
        return reply.status(404).send(error("NOT_FOUND", "Template not found in gallery"));
      }

      const result = await instantiationService.instantiateTemplate(
        fastify.prisma,
        request.params.templateId,
        request.user.id,
        {
          workspaceId: body.workspaceId,
          name: body.name,
          variables: body.variables ?? {},
          componentChoices: {},
          startDate: body.startDate,
          assignRandomly: body.assignRandomly ?? false,
        },
      );

      if (isPlanError(result)) {
        return sendPlanError(reply, result);
      }
      if (isServiceError(result)) {
        return reply.status(400).send(error(result.error, result.message));
      }
      return reply.status(201).send(success(result.data));
    },
  );

  // GET /workspaces/:workspaceId/templates
  fastify.get<{ Params: { workspaceId: string } }>("/workspaces/:workspaceId/templates", { preHandler: fastify.requirePermission("TEMPLATE", "VIEW") }, async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const result = await templateService.listTemplates(fastify.prisma, request.params.workspaceId, request.user.id);
    if (isServiceError(result)) {
      return reply.status(403).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });

  // GET /templates/:templateId
  fastify.get<{ Params: { templateId: string } }>("/templates/:templateId", { preHandler: fastify.requirePermission("TEMPLATE", "VIEW", (req) => (req.params as Record<string, string>)["templateId"]) }, async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const template = await templateService.getTemplate(fastify.prisma, request.params.templateId, request.user.id);
    if (!template) return reply.status(404).send(error("NOT_FOUND", "Template not found"));
    return reply.send(success(template));
  });

  // GET /templates/:templateId/components
  fastify.get<{ Params: { templateId: string } }>("/templates/:templateId/components", { preHandler: fastify.requirePermission("TEMPLATE", "VIEW", (req) => (req.params as Record<string, string>)["templateId"]) }, async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const components = await templateService.getComponents(fastify.prisma, request.params.templateId);
    return reply.send(success(components));
  });

  // POST /templates/:templateId/components
  fastify.post<{ Params: { templateId: string } }>("/templates/:templateId/components", { preHandler: fastify.requirePermission("TEMPLATE", "EDIT", (req) => (req.params as Record<string, string>)["templateId"]) }, async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const data = validate(CreateComponentSchema, request.body);
    const result = await templateService.addComponent(fastify.prisma, request.params.templateId, request.user.id, data);

    if (isPlanError(result)) return sendPlanError(reply, result);
    if (isServiceError(result)) {
      const statusMap: Record<string, number> = {
        CYCLE_DETECTED: 400,
        DUPLICATE_KEY: 400,
        NOT_FOUND: 404,
      };
      const status = statusMap[result.error] ?? 403;
      return reply.status(status).send(error(result.error, result.message));
    }
    return reply.status(201).send(success(result.data));
  });

  // PATCH /templates/:templateId/components/:componentId
  fastify.patch<{ Params: { templateId: string; componentId: string } }>("/templates/:templateId/components/:componentId", { preHandler: fastify.requirePermission("TEMPLATE", "EDIT", (req) => (req.params as Record<string, string>)["templateId"]) }, async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const data = validate(UpdateComponentSchema, request.body);
    const result = await templateService.updateComponent(
      fastify.prisma,
      request.params.componentId,
      request.user.id,
      data,
      request.params.templateId,
    );

    if (isServiceError(result)) {
      const status = result.error === "NOT_FOUND" ? 404 : 403;
      return reply.status(status).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });

  // DELETE /templates/:templateId/components/:componentId
  fastify.delete<{ Params: { templateId: string; componentId: string } }>("/templates/:templateId/components/:componentId", { preHandler: fastify.requirePermission("TEMPLATE", "DELETE", (req) => (req.params as Record<string, string>)["templateId"]) }, async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const result = await templateService.deleteComponent(
      fastify.prisma,
      request.params.componentId,
      request.user.id,
      request.params.templateId,
    );

    if (isServiceError(result)) {
      const status = result.error === "NOT_FOUND" ? 404 : 403;
      return reply.status(status).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });

  // POST /templates/:templateId/components/reorder
  fastify.post<{ Params: { templateId: string } }>("/templates/:templateId/components/reorder", { preHandler: fastify.requirePermission("TEMPLATE", "EDIT", (req) => (req.params as Record<string, string>)["templateId"]) }, async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const data = validate(ReorderComponentsSchema, request.body);
    const result = await templateService.reorderComponents(fastify.prisma, request.params.templateId, request.user.id, data);

    if (isServiceError(result)) {
      const status = result.error === "NOT_FOUND" ? 404 : 403;
      return reply.status(status).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });

  // POST /templates/:templateId/instantiate
  // Tenancy guard (spec 078 T058): the template in the URL decides the
  // owning workspace (membership floor, no capability right — contract §2a
  // has no row for project templates). The body's TARGET workspaceId is
  // membership-checked in instantiationService.instantiateTemplate, which
  // the URL guard cannot see.
  fastify.post<{ Params: { templateId: string } }>("/templates/:templateId/instantiate", {
    preHandler: [
      workspaceGuard({ resolvers: { templateId: resolveTemplate } }),
      fastify.requirePermission("TEMPLATE", "CREATE", (req) => (req.params as Record<string, string>)["templateId"]),
    ],
  }, async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const data = validate(InstantiateTemplateSchema, request.body);
    const result = await instantiationService.instantiateTemplate(fastify.prisma, request.params.templateId, request.user.id, data);

    if (isPlanError(result)) {
      return sendPlanError(reply, result);
    }
    if (isServiceError(result)) {
      const status = result.error === "NOT_FOUND" ? 404 : 400;
      return reply.status(status).send(error(result.error, result.message));
    }
    return reply.status(201).send(success(result.data));
  });

  // POST /templates/:templateId/instantiate/preview
  // Same tenancy guard; the body's target workspaceId is checked inside
  // instantiationService.previewInstantiation.
  fastify.post<{ Params: { templateId: string } }>("/templates/:templateId/instantiate/preview", {
    preHandler: [
      workspaceGuard({ resolvers: { templateId: resolveTemplate } }),
      fastify.requirePermission("TEMPLATE", "VIEW", (req) => (req.params as Record<string, string>)["templateId"]),
    ],
  }, async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const data = validate(InstantiateTemplateSchema, request.body);
    const result = await instantiationService.previewInstantiation(fastify.prisma, request.params.templateId, data.variables, data.componentChoices, data.workspaceId, request.user.id);

    if (isServiceError(result)) {
      const status = result.error === "NOT_FOUND" ? 404 : 400;
      return reply.status(status).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });
}
