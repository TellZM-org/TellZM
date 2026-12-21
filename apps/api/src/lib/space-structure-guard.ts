import type { FastifyReply, FastifyRequest } from "fastify";
import { spaceWriteRefusal } from "../services/space/space-permissions.service.js";
import { error } from "./response.js";

/**
 * Fields, rules and settings of the table behind a space are changed by the
 * managers of that space only, also when the change comes through the table
 * routes. Runs after `workspaceGuard`: without its result nothing is answered,
 * so a stranger keeps getting the guard's 404.
 */
export async function spaceStructureGuard(request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | undefined> {
  if (request.method === "GET" || !request.guardedWorkspaceId || !request.user) return undefined;
  const { prisma } = request.server;
  const params = request.params as Record<string, string | undefined>;
  const tableId =
    params["tableId"] ??
    (params["fieldId"]
      ? (await prisma.baseField.findUnique({ where: { id: params["fieldId"] }, select: { tableId: true } }))?.tableId
      : params["ruleId"]
        ? (await prisma.baseTableRule.findUnique({ where: { id: params["ruleId"] }, select: { tableId: true } }))?.tableId
        : undefined);
  if (!tableId) return undefined;
  const refusal = await spaceWriteRefusal(prisma, tableId, request.user.id, { kind: "structure" });
  return refusal ? reply.status(403).send(error("FORBIDDEN", refusal)) : undefined;
}
