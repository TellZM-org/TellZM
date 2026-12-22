import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { isServiceError } from "../lib/service-result.js";
import { workspaceGuard } from "../lib/workspace-guard.js";
import * as crossEntityService from "../services/base/cross-entity.service.js";
import { spaceRecordWriteRefusal } from "../services/space/space-permissions.service.js";

const CreateLinkSchema = z.object({
  recordId: z.string().min(1),
  fieldId: z.string().min(1),
  entityType: z.enum(["project", "task", "section"]),
  entityId: z.string().min(1),
  metadata: z.record(z.string(), z.unknown()).optional(),
});

function statusFor(code: string): number {
  if (code === "NOT_FOUND") return 404;
  if (code === "DUPLICATE") return 409;
  if (code === "FORBIDDEN") return 403;
  return 400;
}

export default async function crossEntityRoute(fastify: FastifyInstance) {
  // ─── Tenancy guard (spec 078, contracts/access-control.md §2/§2a) ──────────
  //
  // DELETE /cross-entity-links/:linkId is the only route with a URL param: the
  // plugin-level workspaceGuard resolves the link's record-side workspace and
  // requires an active membership, then the §2a write right ("member other than
  // guest") as minRole MEMBER. POST/GET carry every id in the body or query,
  // which the guard cannot see — they are in `except` here and their ends are
  // membership-checked by the assert* functions in cross-entity.service.ts,
  // which the handlers call before touching the service. Every refusal before
  // the right check is the same 404 body as a missing id.
  fastify.addHook(
    "preHandler",
    workspaceGuard({
      resolvers: { linkId: crossEntityService.resolveCrossEntityLink },
      rights: { "DELETE /cross-entity-links/:linkId": { minRole: "MEMBER" } },
      except: ["POST /cross-entity-links", "GET /cross-entity-links"],
    }),
  );

  // POST /cross-entity-links
  fastify.post("/cross-entity-links", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const data = validate(CreateLinkSchema, request.body);
    const access = await crossEntityService.assertCreateLinkAccess(fastify.prisma, request.user.id, {
      recordId: data.recordId,
      fieldId: data.fieldId,
      entityType: data.entityType,
      entityId: data.entityId,
    });
    if (access) return reply.status(statusFor(access.error)).send(error(access.error, access.message));
    const refusal = await spaceRecordWriteRefusal(fastify.prisma, data.recordId, request.user.id, "contribute");
    if (refusal) return reply.status(403).send(error("FORBIDDEN", refusal));
    const result = await crossEntityService.createCrossEntityLink(fastify.prisma, {
      recordId: data.recordId,
      fieldId: data.fieldId,
      entityType: data.entityType,
      entityId: data.entityId,
      metadata: data.metadata,
    });
    if (isServiceError(result))
      return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    return reply.status(201).send(success(result.data));
  });

  // GET /cross-entity-links?recordId=...&fieldId=... OR ?entityType=...&entityId=...&workspaceId=...
  fastify.get<{
    Querystring: {
      recordId?: string;
      fieldId?: string;
      entityType?: string;
      entityId?: string;
      workspaceId?: string;
    };
  }>("/cross-entity-links", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const { recordId, fieldId, entityType, entityId, workspaceId } = request.query;

    if (recordId && fieldId) {
      const access = await crossEntityService.assertListLinksByRecordAccess(
        fastify.prisma,
        request.user.id,
        recordId,
        fieldId,
      );
      if (access) return reply.status(statusFor(access.error)).send(error(access.error, access.message));
      const result = await crossEntityService.listLinksByRecord(fastify.prisma, recordId, fieldId);
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    }

    if (entityType && entityId && workspaceId) {
      const access = await crossEntityService.assertListLinksByEntityAccess(
        fastify.prisma,
        request.user.id,
        entityType,
        entityId,
        workspaceId,
      );
      if (access) return reply.status(statusFor(access.error)).send(error(access.error, access.message));
      const result = await crossEntityService.listLinksByEntity(
        fastify.prisma,
        entityType,
        entityId,
        workspaceId,
      );
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    }

    return reply
      .status(400)
      .send(
        error(
          "VALIDATION",
          "Provide either recordId+fieldId or entityType+entityId+workspaceId",
        ),
      );
  });

  // DELETE /cross-entity-links/:linkId — guarded by the plugin-level workspaceGuard.
  fastify.delete<{ Params: { linkId: string } }>(
    "/cross-entity-links/:linkId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const link = await fastify.prisma.crossEntityLink.findUnique({
        where: { id: request.params.linkId },
        select: { recordId: true },
      });
      const refusal = link && (await spaceRecordWriteRefusal(fastify.prisma, link.recordId, request.user.id, "contribute"));
      if (refusal) return reply.status(403).send(error("FORBIDDEN", refusal));
      const result = await crossEntityService.deleteCrossEntityLink(
        fastify.prisma,
        request.params.linkId,
      );
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );
}
