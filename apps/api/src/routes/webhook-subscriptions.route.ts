import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { SubscribeWebhookSchema } from "@axon/shared-types";
import { resolveConnectionByAccessToken, type ResolvedConnection } from "../services/oauth.service.js";
import {
  assertMcpAccess,
  WorkspaceMcpDisabledError,
  RoleMcpDisabledError,
  ToolRevokedError,
} from "../services/mcp/scope-guard.js";
import { createWebhookSubscription, deleteWebhookSubscription } from "../services/webhook-subscription.service.js";
import { isServiceError, isPlanError, sendPlanError } from "../lib/service-result.js";
import { validate } from "../lib/validate.js";

// Endpoints called by the n8n AxonTrigger node on workflow activate /
// deactivate. Auth: same Bearer MCP-access-token shape used by /mcp/*
// routes — we resolve the AssistantConnection and create/delete a
// WebhookEndpoint row scoped to that connection's workspace. All Prisma
// access and the plan capability gate live in
// services/webhook-subscription.service.ts (spec 078 T165).
//
// Spec 078 T224 — the routes apply the assistant server's access gate
// (assertMcpAccess: workspace MCP master switch + per-role use_mcp_tools +
// per-connection revoked tools) and need a WRITE-access connection: a
// connection holding read scopes only is refused until it reconnects. Scope
// names come from services/mcp/scope-guard.ts — no new scope is invented;
// "write access" means the connection holds at least one `.write` scope, the
// same naming every tool scope uses.

/** The connection identity these routes gate under (revokedTools key). */
const SUBSCRIPTION_TOOL_NAME = "webhook_subscriptions";

async function getConnectionOr401(
  request: FastifyRequest,
  reply: FastifyReply,
  fastify: FastifyInstance,
): Promise<ResolvedConnection | null> {
  const authHeader = request.headers["authorization"];
  if (!authHeader || typeof authHeader !== "string" || !authHeader.startsWith("Bearer ")) {
    reply.status(401).send({ success: false, error: { code: "UNAUTHORIZED", message: "Missing Bearer token" } });
    return null;
  }
  const token = authHeader.slice(7);
  const conn = await resolveConnectionByAccessToken(fastify.prisma, token);
  if (!conn) {
    reply.status(401).send({ success: false, error: { code: "UNAUTHORIZED", message: "Invalid or expired access token" } });
    return null;
  }
  return conn;
}

/**
 * The T224 gate, applied before both routes' bodies: the assistant server's
 * access gate first (same order as the assistant server's own checkAccess),
 * then the write-scope requirement.
 */
async function authorizeSubscription(
  request: FastifyRequest,
  reply: FastifyReply,
  fastify: FastifyInstance,
): Promise<ResolvedConnection | null> {
  const conn = await getConnectionOr401(request, reply, fastify);
  if (!conn) return null;

  try {
    await assertMcpAccess(fastify.prisma, {
      userId: conn.userId,
      workspaceId: conn.workspaceId,
      toolName: SUBSCRIPTION_TOOL_NAME,
      revokedTools: conn.revokedTools,
    });
  } catch (err) {
    if (err instanceof WorkspaceMcpDisabledError) {
      reply.status(403).send({ success: false, error: { code: "MCP_DISABLED_WORKSPACE", message: err.message } });
      return null;
    }
    if (err instanceof RoleMcpDisabledError) {
      reply.status(403).send({ success: false, error: { code: "MCP_DISABLED_ROLE", message: err.message } });
      return null;
    }
    if (err instanceof ToolRevokedError) {
      reply.status(403).send({ success: false, error: { code: "FORBIDDEN", message: err.message } });
      return null;
    }
    throw err;
  }

  const hasWriteScope = conn.scopes.some((s) => typeof s === "string" && s.endsWith(".write"));
  if (!hasWriteScope) {
    reply.status(403).send({
      success: false,
      error: {
        code: "INSUFFICIENT_SCOPE",
        message:
          "Creating or removing a webhook subscription needs a connection with write access. This connection holds read scopes only — reconnect (re-run the OAuth consent in n8n) and grant a write scope. Existing n8n connections hold read scopes only and are refused until they reconnect.",
      },
    });
    return null;
  }
  return conn;
}

export default async function webhookSubscriptionsRoute(fastify: FastifyInstance) {
  // POST /webhook-subscriptions — create
  fastify.post("/webhook-subscriptions", async (request, reply) => {
    const conn = await authorizeSubscription(request, reply, fastify);
    if (!conn) return reply;

    const data = validate(SubscribeWebhookSchema, request.body);

    const result = await createWebhookSubscription(fastify.prisma, conn.workspaceId, conn.userId, data);
    if (isServiceError(result)) {
      if (isPlanError(result)) return sendPlanError(reply, result);
      const status = result.error === "VALIDATION_ERROR" ? 400 : 500;
      return reply.status(status).send({
        success: false,
        error: { code: result.error, message: result.message },
      });
    }
    return reply.status(201).send({ success: true, data: result.data });
  });

  // DELETE /webhook-subscriptions/:endpointId — unsubscribe
  fastify.delete<{ Params: { endpointId: string } }>(
    "/webhook-subscriptions/:endpointId",
    async (request, reply) => {
      const conn = await authorizeSubscription(request, reply, fastify);
      if (!conn) return reply;

      const result = await deleteWebhookSubscription(
        fastify.prisma,
        conn.workspaceId,
        conn.userId,
        request.params.endpointId,
      );
      if (isServiceError(result)) {
        return reply.status(result.error === "FORBIDDEN" ? 403 : 404).send({
          success: false,
          error: { code: result.error, message: result.message },
        });
      }
      return reply.status(204).send();
    },
  );
}
