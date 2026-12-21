/** First setup of a self-hosted installation (spec 081, contracts/local-auth-api.md). */
import type { FastifyInstance } from "fastify";
import { AuthSetupBodySchema, SETUP_CODE_INVALID } from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { clientAddress } from "../lib/client-address.js";
import { refuse } from "../lib/auth-refusal-reply.js";
import { refuseOtherOrigin, setSessionCookie } from "../lib/auth-cookie.js";
import { PasswordVerifyBusyError } from "../services/auth/errors.js";
import { BUSY, type AuthRefusal } from "../services/auth/refusals.js";
import { completeSetup, type SetupServiceError } from "../services/setup.service.js";
import { isSetupRequired } from "../services/setup-code.service.js";

function isAuthRefusal(result: SetupServiceError): result is AuthRefusal {
  return result.error.startsWith("AUTH_");
}

export default async function setupRoute(fastify: FastifyInstance) {
  const { prisma, redis } = fastify;

  fastify.get("/setup/status", async (_request, reply) => {
    void reply.header("Cache-Control", "no-store");
    const required = await isSetupRequired(prisma);
    return reply.send(success({ required }));
  });

  fastify.post<{ Body: unknown }>("/setup", async (request, reply) => {
    void reply.header("Cache-Control", "no-store");
    const originRefusal = refuseOtherOrigin(request);
    if (originRefusal) {
      return reply.status(originRefusal.status).send(error(originRefusal.code, originRefusal.message));
    }
    const body = validate(AuthSetupBodySchema, request.body);
    try {
      const result = await completeSetup(prisma, redis, body, {
        ipAddress: clientAddress(request),
        userAgent: request.headers["user-agent"] ?? null,
      });
      if (!("ok" in result)) {
        if (isAuthRefusal(result)) return refuse(reply, result);
        if (result.error === SETUP_CODE_INVALID) {
          return reply.status(401).send(error(result.error, result.message));
        }
        return reply.status(404).send(error(result.error, result.message));
      }
      setSessionCookie(reply, result.sessionToken);
      return reply.send(success({ signedIn: true, slug: result.slug }));
    } catch (err) {
      if (err instanceof PasswordVerifyBusyError) return refuse(reply, BUSY);
      throw err;
    }
  });
}
