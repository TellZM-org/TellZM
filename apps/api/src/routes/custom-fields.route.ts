import type { FastifyInstance } from "fastify";
import { CreateCustomFieldSchema, UpdateCustomFieldSchema, ReorderCustomFieldsSchema, SetCustomFieldValueSchema, BulkSetCustomFieldValuesSchema } from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { isServiceError } from "../lib/service-result.js";
import * as cfService from "../services/custom-field.service.js";

export default async function customFieldsRoute(fastify: FastifyInstance) {
  fastify.get<{ Params: { projectId: string } }>("/projects/:projectId/custom-fields", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const result = await cfService.getFieldsForProject(fastify.prisma, request.params.projectId, request.user.id);
    if (isServiceError(result)) return reply.status(result.error === "NOT_FOUND" ? 404 : 403).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });

  fastify.post<{ Params: { projectId: string } }>("/projects/:projectId/custom-fields", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const data = validate(CreateCustomFieldSchema, request.body);
    const result = await cfService.createField(fastify.prisma, request.params.projectId, request.user.id, data);
    if (isServiceError(result)) return reply.status(result.error === "NOT_FOUND" ? 404 : 403).send(error(result.error, result.message));
    return reply.status(201).send(success(result.data));
  });

  fastify.patch<{ Params: { fieldId: string } }>("/custom-fields/:fieldId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const data = validate(UpdateCustomFieldSchema, request.body);
    const result = await cfService.updateField(fastify.prisma, request.params.fieldId, request.user.id, data);
    if (isServiceError(result)) {
      const status = result.error === "FORBIDDEN" ? 403 : 404;
      return reply.status(status).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });

  fastify.delete<{ Params: { fieldId: string } }>("/custom-fields/:fieldId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const result = await cfService.deleteField(fastify.prisma, request.params.fieldId, request.user.id);
    if (isServiceError(result)) {
      const status = result.error === "FORBIDDEN" ? 403 : 404;
      return reply.status(status).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });

  fastify.post<{ Params: { projectId: string } }>("/projects/:projectId/custom-fields/reorder", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const data = validate(ReorderCustomFieldsSchema, request.body);
    const result = await cfService.reorderFields(fastify.prisma, request.params.projectId, request.user.id, data.fields);
    if (isServiceError(result)) {
      const status = result.error === "NOT_FOUND" ? 404 : 403;
      return reply.status(status).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });

  fastify.patch<{ Params: { taskId: string; fieldId: string } }>("/tasks/:taskId/custom-fields/:fieldId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const data = validate(SetCustomFieldValueSchema, request.body);
    const result = await cfService.setValue(fastify.prisma, request.params.taskId, request.params.fieldId, request.user.id, data.value);
    if (isServiceError(result)) {
      const status = result.error === "NOT_FOUND" ? 404 : 403;
      return reply.status(status).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });

  // PATCH /custom-fields/:fieldId/values — bulk upsert values
  fastify.patch<{ Params: { fieldId: string } }>("/custom-fields/:fieldId/values", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const data = validate(BulkSetCustomFieldValuesSchema, request.body);
    const result = await cfService.bulkSetValues(fastify.prisma, request.params.fieldId, request.user.id, data.values);
    if (isServiceError(result)) {
      const status = result.error === "NOT_FOUND" ? 404 : 403;
      return reply.status(status).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });
}
