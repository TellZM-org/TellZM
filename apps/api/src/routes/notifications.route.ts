import type { FastifyInstance } from "fastify";
import { ListNotificationsSchema } from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { isServiceError } from "../lib/service-result.js";
import * as notificationService from "../services/notification.service.js";

export default async function notificationsRoute(fastify: FastifyInstance) {
  // GET /notifications
  fastify.get("/notifications", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const query = validate(ListNotificationsSchema, request.query);
    const result = await notificationService.getNotifications(fastify.prisma, request.user.id, query);
    return reply.send(
      success({
        items: result.data,
        nextCursor: result.meta.nextCursor,
        unreadCount: result.meta.unreadCount,
      }),
    );
  });

  // PATCH /notifications/:notificationId/read
  fastify.patch<{ Params: { notificationId: string } }>("/notifications/:notificationId/read", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const result = await notificationService.markRead(fastify.prisma, request.params.notificationId, request.user.id);
    if (isServiceError(result)) {
      return reply.status(404).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });

  // POST /notifications/read-all
  fastify.post("/notifications/read-all", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const result = await notificationService.markAllRead(fastify.prisma, request.user.id);
    return reply.send(success(result.data));
  });
}
