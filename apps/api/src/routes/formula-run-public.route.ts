// Feature 074 US3 — token-addressed formula run API (cached, rate-limited).
//
// Anonymous-capable for pure, acknowledged public formulas. Authenticated
// formulas (including data-reading) require a Bearer API key. Flat response
// envelope — not the app { success } wrapper.

import type { FastifyInstance, FastifyRequest } from "fastify";
import { RunFormulaSchema } from "@axon/shared-types";
import { error } from "../lib/response.js";
import { isServiceError, isPlanError } from "../lib/service-result.js";
import { clientAddress } from "../lib/client-address.js";
import { verifyBearer } from "../services/formula/formula-api-key.service.js";
import { xCacheHeader } from "../services/formula/formula-cache.js";
import {
  resolveFormulaByToken,
  runPublishedFormula,
  type FormulaRunSuccess,
  type ResolvedFormulaEndpoint,
} from "../services/formula/formula-run.service.js";

const DEFAULT_MAX_PER_MINUTE = 60;

function rateLimitConfig(fastify: FastifyInstance) {
  return {
    rateLimit: {
      timeWindow: "1 minute",
      keyGenerator: (request: FastifyRequest): string => {
        const token = (request.params as { token?: string } | undefined)?.token ?? "";
        // clientAddress, not request.ip: on the production hosting platform
        // request.ip is an edge node shared by many visitors (spec 078 T020).
        return `${clientAddress(request)}:${token}`;
      },
      max: async (request: FastifyRequest): Promise<number> => {
        const token = (request.params as { token?: string } | undefined)?.token;
        if (!token) return DEFAULT_MAX_PER_MINUTE;
        try {
          const row = await fastify.prisma.formula.findFirst({
            where: { token, deletedAt: null },
            select: { rateLimitPerMin: true },
          });
          if (row?.rateLimitPerMin && row.rateLimitPerMin > 0) {
            return row.rateLimitPerMin;
          }
          return DEFAULT_MAX_PER_MINUTE;
        } catch {
          return DEFAULT_MAX_PER_MINUTE;
        }
      },
    },
  } as const;
}

type AuthorizedRun = {
  endpoint: ResolvedFormulaEndpoint;
  callerUserId: string | null;
};

async function authorize(
  fastify: FastifyInstance,
  request: { headers: Record<string, string | string[] | undefined> },
  reply: { status: (code: number) => { send: (body: unknown) => unknown } },
  token: string,
): Promise<AuthorizedRun | null> {
  const resolved = await resolveFormulaByToken(fastify.prisma, token);
  if (!resolved) {
    reply.status(404).send({ error: { code: "NOT_FOUND", message: "Formula API not found" } });
    return null;
  }

  if (resolved.access === "public") {
    return { endpoint: resolved.endpoint, callerUserId: null };
  }

  const authHeader = request.headers["authorization"];
  const headerValue = Array.isArray(authHeader) ? authHeader[0] : authHeader;
  const presented = headerValue?.startsWith("Bearer ")
    ? headerValue.slice("Bearer ".length).trim()
    : "";
  if (!presented) {
    reply.status(401).send({ error: { code: "UNAUTHORIZED", message: "Missing bearer API key" } });
    return null;
  }

  const verified = await verifyBearer(fastify.prisma, resolved.endpoint.id, presented);
  if (!verified) {
    reply.status(401).send({ error: { code: "UNAUTHORIZED", message: "Invalid or revoked API key" } });
    return null;
  }

  return { endpoint: resolved.endpoint, callerUserId: verified.callerUserId };
}

function flatValidationError(message: string, field?: string) {
  return {
    error: {
      code: "VALIDATION_ERROR",
      message,
      ...(field ? { field } : {}),
    },
  };
}

export default async function formulaRunPublicRoute(fastify: FastifyInstance) {
  fastify.post<{ Params: { token: string } }>(
    "/formula-apis/:token/run",
    { config: rateLimitConfig(fastify) },
    async (request, reply) => {
      reply.header("Cache-Control", "no-store");

      const authorized = await authorize(fastify, request, reply, request.params.token);
      if (!authorized) return reply;

      const parsed = RunFormulaSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send(flatValidationError("Invalid request body"));
      }

      const result = await runPublishedFormula(
        fastify.prisma,
        authorized.endpoint,
        parsed.data.variables,
        {
          source: "api",
          callerUserId: authorized.callerUserId,
          ip: clientAddress(request),
          redis: fastify.hasDecorator("redis") ? fastify.redis : undefined,
          failClosedOnDataAccess: authorized.endpoint.readsPlatformData,
        },
      );

      if (isServiceError(result)) {
        // Spec 078 (review) — this route is reachable WITHOUT sign-in: the
        // plan refusal names the plan and the capability and carries an
        // upgrade link, which is exactly the information an anonymous caller
        // must not learn. Answer a generic message with no plan name, no
        // capability name and no upgrade link (the full refusal stays on the
        // signed-in management run path).
        if (isPlanError(result)) {
          return reply.status(403).send({
            error: { code: result.error, message: "Formula API is not available" },
          });
        }
        const status =
          result.error === "FORBIDDEN" ? 403 : result.error === "VALIDATION_ERROR" ? 400 : 400;
        if (result.error === "VALIDATION_ERROR") {
          const details = (result as { details?: unknown }).details;
          const field =
            details &&
            typeof details === "object" &&
            "field" in details &&
            typeof (details as { field?: unknown }).field === "string"
              ? (details as { field: string }).field
              : undefined;
          return reply.status(400).send(flatValidationError(result.message, field));
        }
        return reply.status(status).send({ error: { code: result.error, message: result.message } });
      }

      const payload = result.data;
      if ("error" in payload) {
        return reply.status(422).send({
          error: {
            code: payload.error.code,
            message: payload.error.message,
            ...(payload.error.line !== undefined ? { line: payload.error.line } : {}),
          },
        });
      }

      const successPayload = payload as FormulaRunSuccess;
      if (successPayload.cacheStatus === "HIT" || successPayload.cacheStatus === "MISS") {
        reply.header("X-Cache", xCacheHeader(successPayload.cacheStatus === "HIT"));
      }

      return reply.send({
        output: successPayload.output,
        version: successPayload.version,
        cached: successPayload.cached,
      });
    },
  );
}
