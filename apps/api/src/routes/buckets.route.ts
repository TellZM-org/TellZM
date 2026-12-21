import type { FastifyInstance } from "fastify";
import { z } from "zod";
import {
  CreateBucketSchema,
  UpdateBucketSchema,
  AssignBucketSchema,
  RemoveAssignmentSchema,
  CreateBucketRuleSchema,
  UpdateBucketRuleSchema,
  BucketEntityTypeEnum,
} from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { isServiceError } from "../lib/service-result.js";
import * as bucketService from "../services/bucket.service.js";

const ReorderSchema = z.object({
  order: z.array(z.object({
    id: z.string(),
    sortOrder: z.number(),
  })).min(1),
});

export default async function bucketsRoute(fastify: FastifyInstance) {
  // ─── LIST BUCKETS ─────────────────────────────────────────

  fastify.get("/buckets", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const result = await bucketService.listBuckets(fastify.prisma, request.user.id);
    return reply.send(success(result.data));
  });

  // ─── CREATE BUCKET ────────────────────────────────────────

  fastify.post("/buckets", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const data = validate(CreateBucketSchema, request.body);
    const result = await bucketService.createBucket(fastify.prisma, request.user.id, data);
    if (isServiceError(result)) {
      const status = result.error === "CONFLICT" ? 409 : result.error === "LIMIT_REACHED" ? 422 : 400;
      return reply.status(status).send(error(result.error, result.message));
    }
    return reply.status(201).send(success(result.data));
  });

  // ─── UPDATE BUCKET ────────────────────────────────────────

  fastify.patch<{ Params: { bucketId: string } }>(
    "/buckets/:bucketId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(UpdateBucketSchema, request.body);
      const result = await bucketService.updateBucket(fastify.prisma, request.user.id, request.params.bucketId, data);
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : result.error === "CONFLICT" ? 409 : 400;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // ─── DELETE BUCKET ────────────────────────────────────────

  fastify.delete<{ Params: { bucketId: string } }>(
    "/buckets/:bucketId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await bucketService.deleteBucket(fastify.prisma, request.user.id, request.params.bucketId);
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 400;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // ─── REORDER BUCKETS ─────────────────────────────────────

  fastify.put("/buckets/reorder", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const data = validate(ReorderSchema, request.body);
    const result = await bucketService.reorderBuckets(fastify.prisma, request.user.id, data.order);
    if (isServiceError(result)) return reply.status(400).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });

  // ─── ASSIGN ITEMS TO BUCKET ───────────────────────────────

  fastify.post("/buckets/assign", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const data = validate(AssignBucketSchema, request.body);
    const result = await bucketService.assignToBucket(fastify.prisma, request.user.id, data.bucketId, data.items);
    if (isServiceError(result)) {
      const status = result.error === "NOT_FOUND" ? 404 : 400;
      return reply.status(status).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });

  // ─── REMOVE ASSIGNMENTS ───────────────────────────────────

  fastify.delete("/buckets/assign", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const data = validate(RemoveAssignmentSchema, request.body);
    const result = await bucketService.removeAssignment(fastify.prisma, request.user.id, data.items);
    if (isServiceError(result)) return reply.status(400).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });

  // ─── LIST ASSIGNMENTS ─────────────────────────────────────

  fastify.get<{
    Querystring: { entityType?: string; bucketId?: string; workspaceId?: string };
  }>("/buckets/assignments", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const { entityType, bucketId, workspaceId } = request.query;
    const result = await bucketService.listAssignments(fastify.prisma, request.user.id, {
      entityType,
      bucketId,
      workspaceId,
    });
    return reply.send(success(result.data));
  });

  // ─── GET EFFECTIVE BUCKET ─────────────────────────────────

  fastify.get<{ Params: { entityType: string; entityId: string } }>(
    "/buckets/effective/:entityType/:entityId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await bucketService.getEffectiveBucket(
        fastify.prisma,
        request.user.id,
        request.params.entityType,
        request.params.entityId,
      );
      return reply.send(success(result.data));
    },
  );

  // ─── GROUPED VIEW ────────────────────────────────────────

  fastify.get<{
    Querystring: { workspaceId?: string; entityType?: string };
  }>("/buckets/grouped", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const { workspaceId, entityType } = request.query;
    const result = await bucketService.getGroupedView(fastify.prisma, request.user.id, {
      workspaceId,
      entityType,
    });
    return reply.send(success(result.data));
  });

  // ─── MAPPING RULES ──────────────────────────────────────

  fastify.get("/buckets/rules", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const result = await bucketService.listRules(fastify.prisma, request.user.id);
    return reply.send(success(result.data));
  });

  fastify.post("/buckets/rules", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const data = validate(CreateBucketRuleSchema, request.body);
    const result = await bucketService.createRule(fastify.prisma, request.user.id, data);
    if (isServiceError(result)) {
      const status = result.error === "NOT_FOUND" ? 404 : 400;
      return reply.status(status).send(error(result.error, result.message));
    }
    return reply.status(201).send(success(result.data));
  });

  fastify.patch<{ Params: { ruleId: string } }>(
    "/buckets/rules/:ruleId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(UpdateBucketRuleSchema, request.body);
      const result = await bucketService.updateRule(fastify.prisma, request.user.id, request.params.ruleId, data);
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 400;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  fastify.delete<{ Params: { ruleId: string } }>(
    "/buckets/rules/:ruleId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await bucketService.deleteRule(fastify.prisma, request.user.id, request.params.ruleId);
      if (isServiceError(result)) {
        const status = result.error === "NOT_FOUND" ? 404 : 400;
        return reply.status(status).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );
}
