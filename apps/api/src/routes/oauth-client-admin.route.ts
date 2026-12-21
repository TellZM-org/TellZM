import type { FastifyInstance } from "fastify";
import { randomBytes, createHash } from "node:crypto";
import { RegisterOAuthClientSchema, type OAuthClientRegisteredDTO } from "@axon/shared-types";
import { success } from "../lib/response.js";
import { validate } from "../lib/validate.js";

// Admin endpoint used by @axon/register-oauth-client CLI to mint a new
// OAuthClient row. Auth: fastify.requireAdmin — 401 without a session,
// 403 unless the user is a platform (system) admin. Workspace roles carry
// no privilege here: anyone can create a workspace and own it.

function generateClientId(): string {
  return `mcp_${randomBytes(16).toString("hex")}`;
}

function generateClientSecret(): { secret: string; hash: string } {
  const secret = `sk_${randomBytes(32).toString("hex")}`;
  const hash = createHash("sha256").update(secret).digest("hex");
  return { secret, hash };
}

export default async function oauthClientAdminRoute(fastify: FastifyInstance) {
  // All admin routes require system admin
  fastify.addHook("preHandler", fastify.requireAdmin);

  fastify.post("/admin/oauth-clients", async (request, reply) => {
    const data = validate(RegisterOAuthClientSchema, request.body);

    const clientId = generateClientId();
    let clientSecret: string | undefined;
    let clientSecretHash: string | null = null;
    if (data.isPublic === false) {
      const pair = generateClientSecret();
      clientSecret = pair.secret;
      clientSecretHash = pair.hash;
    }

    const created = await fastify.prisma.oAuthClient.create({
      data: {
        name: data.name,
        vendor: "n8n",
        clientId,
        clientSecretHash,
        redirectUris: data.redirectUris,
        isPublic: data.isPublic ?? true,
        isEnabled: true,
      },
      select: {
        clientId: true,
        name: true,
        redirectUris: true,
        isPublic: true,
        createdAt: true,
      },
    });

    const dto: OAuthClientRegisteredDTO = {
      clientId: created.clientId,
      name: created.name,
      redirectUris: created.redirectUris,
      isPublic: created.isPublic,
      createdAt: created.createdAt.toISOString(),
      ...(clientSecret ? { clientSecret } : {}),
    };
    return reply.status(201).send(success(dto));
  });
}
