// Feature 069 — User-Managed Data Table APIs: the exposed read route.
// Feature 071 — write extension (create / update / delete).
//
// Anonymous-capable: no Clerk session / preHandler auth here — access is
// resolved entirely by the opaque path token (and, in "authenticated" mode,
// a bearer API key checked by the handler itself). Mirrors
// apps/api/src/routes/base-view-public.route.ts: same "resolve by token, 404
// if gone" shape, same no-store cache header, same rate-limit wiring.
//
// Thin route — field-scope enforcement for reads lives in
// data-table-api-read.service.ts; for writes in data-table-api-write.service.ts.

import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { error } from "../lib/response.js";
import * as readSvc from "../services/data-table-api/data-table-api-read.service.js";
import * as writeSvc from "../services/data-table-api/data-table-api-write.service.js";
import { verifyBearer } from "../services/data-table-api/data-table-api-key.service.js";
import { buildCacheKey, effectiveCacheTtl, getCached, setCached } from "../services/data-table-api/data-table-api-cache.js";
import {
  capQueryString,
  capUserAgent,
  clientIpFrom,
  isClientIpAllowed,
  logIpAllowlistDenial,
  tokenFromDataApiPath,
} from "../services/data-table-api/data-table-api-access.helper.js";
import { recordThrottle } from "../services/data-table-api/data-table-api-throttle-aggregator.js";
import { getEndpointRateConfig } from "../services/data-table-api/data-table-api-rate-config-cache.js";
import { sendReadWithEdgeCache } from "../services/data-table-api/data-table-api-edge-cache.js";

// T033 (research.md D6): "apply the existing rate-limit.plugin.ts to the
// exposed read route (per-endpoint + per-IP buckets)... Public endpoints get
// a stricter default bucket than authenticated ones." Concrete numbers
// (deferred to implementation per D6's "Open" section):
//   - public:        60 requests/minute  — matches the existing anonymous
//                     public-route precedent (base-view-public.route.ts).
//   - authenticated: 300 requests/minute — a credentialed integration is a
//                     known, revocable caller (D2), so it gets 5x public's
//                     budget rather than the same anonymous-strength limit.
// The bucket key is `<ip>:<token>` so distinct endpoints (and distinct
// callers of the same endpoint) don't share one counter — "per-endpoint +
// per-IP", not just per-IP as the flat config used previously.
const PUBLIC_MAX_PER_MINUTE = 60;
const AUTHENTICATED_MAX_PER_MINUTE = 300;

// 071 write buckets (research D6): stricter than reads; anonymous strictest.
// Keyed `<ip>:<token>:write` so writes don't share the read counter.
const WRITE_PUBLIC_MAX_PER_MINUTE = 20;
const WRITE_AUTHENTICATED_MAX_PER_MINUTE = 120;

// 071 P1 — delete sub-limit: a compromised key with delete enabled can
// soft-delete every in-scope record under the general write bucket. Give
// DELETE its own counter keyed `<ip>:<token>:delete` with a tighter ceiling
// (public 5/min, authenticated 30/min). Create/update keep the write bucket.
const DELETE_PUBLIC_MAX_PER_MINUTE = 5;
const DELETE_AUTHENTICATED_MAX_PER_MINUTE = 30;

function rateLimitConfig(fastify: FastifyInstance) {
  return {
    rateLimit: {
      timeWindow: "1 minute",
      keyGenerator: (request: FastifyRequest): string => {
        const token = (request.params as { token?: string } | undefined)?.token ?? "";
        return `${clientIpFrom(request)}:${token}`;
      },
      // accessMode / rateLimitPerMin via getEndpointRateConfig (15s in-memory TTL;
      // invalidated on endpoint update). On lookup failure, fail closed to public.
      max: async (request: FastifyRequest): Promise<number> => {
        const token = (request.params as { token?: string } | undefined)?.token;
        if (!token) return PUBLIC_MAX_PER_MINUTE;
        try {
          const row = await getEndpointRateConfig(fastify.prisma, token);
          if (row?.rateLimitPerMin && row.rateLimitPerMin > 0) {
            return row.rateLimitPerMin;
          }
          return row?.accessMode === "authenticated" ? AUTHENTICATED_MAX_PER_MINUTE : PUBLIC_MAX_PER_MINUTE;
        } catch {
          return PUBLIC_MAX_PER_MINUTE;
        }
      },
    },
  } as const;
}

// rateLimitPerMin governs read buckets only; write/delete keep the constants below.
function writeRateLimitConfig(fastify: FastifyInstance) {
  return {
    rateLimit: {
      timeWindow: "1 minute",
      keyGenerator: (request: FastifyRequest): string => {
        const token = (request.params as { token?: string } | undefined)?.token ?? "";
        return `${clientIpFrom(request)}:${token}:write`;
      },
      max: async (request: FastifyRequest): Promise<number> => {
        const token = (request.params as { token?: string } | undefined)?.token;
        if (!token) return WRITE_PUBLIC_MAX_PER_MINUTE;
        try {
          const row = await getEndpointRateConfig(fastify.prisma, token);
          return row?.accessMode === "authenticated"
            ? WRITE_AUTHENTICATED_MAX_PER_MINUTE
            : WRITE_PUBLIC_MAX_PER_MINUTE;
        } catch {
          return WRITE_PUBLIC_MAX_PER_MINUTE;
        }
      },
    },
  } as const;
}

function deleteRateLimitConfig(fastify: FastifyInstance) {
  return {
    rateLimit: {
      timeWindow: "1 minute",
      keyGenerator: (request: FastifyRequest): string => {
        const token = (request.params as { token?: string } | undefined)?.token ?? "";
        return `${clientIpFrom(request)}:${token}:delete`;
      },
      max: async (request: FastifyRequest): Promise<number> => {
        const token = (request.params as { token?: string } | undefined)?.token;
        if (!token) return DELETE_PUBLIC_MAX_PER_MINUTE;
        try {
          const row = await getEndpointRateConfig(fastify.prisma, token);
          return row?.accessMode === "authenticated"
            ? DELETE_AUTHENTICATED_MAX_PER_MINUTE
            : DELETE_PUBLIC_MAX_PER_MINUTE;
        } catch {
          return DELETE_PUBLIC_MAX_PER_MINUTE;
        }
      },
    },
  } as const;
}

/** Everything after the first `?` in the request URL, or "" if there is none. */
function rawQueryOf(url: string): string {
  const idx = url.indexOf("?");
  return idx >= 0 ? url.slice(idx + 1) : "";
}

export type AuthorizedRequest = { endpoint: readSvc.ResolvedEndpoint; keyId: string | null };

/**
 * Resolve the endpoint by token and, for "authenticated" mode, verify the
 * Bearer key. Returns the resolved endpoint (plus, when authenticated, which
 * key served the request — for US5's usage log) on success, or sends the
 * appropriate error response and returns `null` on failure — callers just
 * check for `null` and stop.
 *
 * 404 on an unreachable endpoint never distinguishes disabled / revoked /
 * deleted / table-gone (info-leak avoidance, per contract). 401 is reserved
 * for a reachable "authenticated" endpoint whose Bearer key is missing,
 * malformed, or doesn't verify.
 */
async function authorize(
  fastify: FastifyInstance,
  request: { headers: Record<string, string | string[] | undefined> },
  reply: { status: (code: number) => { send: (body: unknown) => unknown } },
  token: string,
): Promise<AuthorizedRequest | null> {
  const endpoint = await readSvc.resolveEndpoint(fastify.prisma, token);
  if (!endpoint) {
    reply.status(404).send(error("NOT_FOUND", "Data API not found"));
    return null;
  }

  if (endpoint.accessMode === "authenticated") {
    const authHeader = request.headers["authorization"];
    const headerValue = Array.isArray(authHeader) ? authHeader[0] : authHeader;
    const presented = headerValue?.startsWith("Bearer ") ? headerValue.slice("Bearer ".length).trim() : "";
    if (!presented) {
      reply.status(401).send(error("UNAUTHORIZED", "Missing bearer API key"));
      return null;
    }
    const verified = await verifyBearer(fastify.prisma, endpoint.id, presented);
    if (!verified) {
      reply.status(401).send(error("UNAUTHORIZED", "Invalid or revoked API key"));
      return null;
    }
    return { endpoint, keyId: verified.keyId };
  }

  return { endpoint, keyId: null };
}

async function ensureClientIpAllowed(
  fastify: FastifyInstance,
  request: FastifyRequest,
  reply: FastifyReply,
  apiId: string,
  allowlistIps: unknown,
): Promise<boolean> {
  if (isClientIpAllowed(allowlistIps, clientIpFrom(request))) return true;
  void logIpAllowlistDenial(fastify.prisma, {
    apiId,
    ip: clientIpFrom(request),
    userAgent: capUserAgent(request.headers["user-agent"]),
  }).catch(() => {});
  reply.status(403).send(error("FORBIDDEN", "Client IP not allowed"));
  return false;
}

export default async function dataTableApiPublicRoute(fastify: FastifyInstance) {
  // Default no-store for data-api responses that did not opt into edge caching.
  fastify.addHook("onSend", async (request, reply, payload) => {
    const path = request.url.split("?")[0] ?? request.url;
    if (path.startsWith("/data-apis/") && !reply.getHeader("cache-control")) {
      reply.header("Cache-Control", "no-store");
    }
    return payload;
  });

  fastify.addHook("onSend", async (request, reply, payload) => {
    if (reply.statusCode !== 429) return payload;
    const path = request.url.split("?")[0] ?? request.url;
    if (!path.startsWith("/data-apis/")) return payload;
    const token = tokenFromDataApiPath(path);
    if (token) {
      recordThrottle(token, clientIpFrom(request), capUserAgent(request.headers["user-agent"]));
    }
    return payload;
  });

  // GET /data-apis/:token/records — list, with match (get[…]) + projection
  // (return=[…]/details) + cursor paging, all bound to the allowlist.
  fastify.get<{ Params: { token: string } }>(
    "/data-apis/:token/records",
    { config: rateLimitConfig(fastify) },
    async (request, reply) => {
      const authorized = await authorize(fastify, request, reply, request.params.token);
      if (!authorized) return reply;
      const { endpoint, keyId } = authorized;
      if (!(await ensureClientIpAllowed(fastify, request, reply, endpoint.id, endpoint.allowlistIps))) {
        return reply;
      }
      const userAgent = capUserAgent(request.headers["user-agent"]);

      const rawQuery = rawQueryOf(request.url);
      const parsed = readSvc.parseDataApiQuery(rawQuery);
      if (!parsed.ok) {
        return reply.status(400).send(error("VALIDATION_ERROR", "Malformed query"));
      }

      // Read-response cache (Redis). Keyed by endpoint + table data-version +
      // manual-purge marker + raw query, so a write to the table or a purge
      // invalidates it; entries also expire after the endpoint's TTL. Fails open.
      const ttl = effectiveCacheTtl(endpoint.cacheTtlSeconds);
      const cacheKey = ttl > 0 ? buildCacheKey(endpoint, rawQuery) : null;
      if (cacheKey) {
        const hit = (await getCached(fastify.redis, cacheKey)) as
          | { data: unknown; nextCursor: string | null; count: number }
          | null;
        if (hit) {
          // A cache hit is still a served read — record usage as usual.
          void readSvc
            .recordUsage(fastify.prisma, {
              apiId: endpoint.id,
              outcome: "ok",
              keyId,
              ip: clientIpFrom(request),
              userAgent,
              recordsReturned: hit.count,
              queryString: capQueryString(rawQuery),
            })
            .catch(() => {});
          reply.header("X-Cache", "HIT");
          return sendReadWithEdgeCache(reply, request, endpoint, hit);
        }
      }

      const result = await readSvc.listExposedRecords(fastify.prisma, endpoint, parsed.query);
      if ("error" in result) {
        return reply.status(400).send(error(result.error, result.message));
      }

      // US5 (T030): usage counters + access log. `recordUsage` catches its
      // own failures internally, so awaiting it here can never turn this
      // successful read into an error response.
      void readSvc
        .recordUsage(fastify.prisma, {
          apiId: endpoint.id,
          outcome: "ok",
          keyId,
          ip: clientIpFrom(request),
          userAgent,
          recordsReturned: result.data.count,
          queryString: capQueryString(rawQuery),
        })
        .catch(() => {});

      // Contract shape (data-api.md) — a flat { data, nextCursor, count }
      // envelope, not the app's usual { success, data } wrapper.
      const body = {
        data: result.data.data,
        nextCursor: result.data.nextCursor,
        count: result.data.count,
      };
      if (cacheKey) {
        await setCached(fastify.redis, cacheKey, body, ttl);
        reply.header("X-Cache", "MISS");
      }
      return sendReadWithEdgeCache(reply, request, endpoint, body);
    },
  );

  // GET /data-apis/:token/records/:recordId — single record, projected to
  // the full allowlist, only if it's within the endpoint's rowFilter scope.
  fastify.get<{ Params: { token: string; recordId: string } }>(
    "/data-apis/:token/records/:recordId",
    { config: rateLimitConfig(fastify) },
    async (request, reply) => {
      const authorized = await authorize(fastify, request, reply, request.params.token);
      if (!authorized) return reply;
      const { endpoint, keyId } = authorized;
      if (!(await ensureClientIpAllowed(fastify, request, reply, endpoint.id, endpoint.allowlistIps))) {
        return reply;
      }
      const userAgent = capUserAgent(request.headers["user-agent"]);

      // Same cache as the list read: keyed by endpoint + table version + purge
      // marker + this record id (via the "query" slot). Fails open.
      const ttl = effectiveCacheTtl(endpoint.cacheTtlSeconds);
      const cacheKey = ttl > 0 ? buildCacheKey(endpoint, `record:${request.params.recordId}`) : null;
      if (cacheKey) {
        const hit = (await getCached(fastify.redis, cacheKey)) as { data: unknown } | null;
        if (hit) {
          void readSvc
            .recordUsage(fastify.prisma, {
              apiId: endpoint.id,
              outcome: "ok",
              keyId,
              ip: clientIpFrom(request),
              userAgent,
              recordsReturned: 1,
            })
            .catch(() => {});
          reply.header("X-Cache", "HIT");
          return sendReadWithEdgeCache(reply, request, endpoint, hit);
        }
      }

      const record = await readSvc.getExposedRecord(fastify.prisma, endpoint, request.params.recordId);
      if (!record) {
        return reply.status(404).send(error("NOT_FOUND", "Record not found"));
      }

      // US5 (T030): best-effort usage recording for the served single-record read.
      void readSvc
        .recordUsage(fastify.prisma, {
          apiId: endpoint.id,
          outcome: "ok",
          keyId,
          ip: clientIpFrom(request),
          userAgent,
          recordsReturned: 1,
        })
        .catch(() => {});

      const body = { data: record };
      if (cacheKey) {
        await setCached(fastify.redis, cacheKey, body, ttl);
        reply.header("X-Cache", "MISS");
      }
      return sendReadWithEdgeCache(reply, request, endpoint, body);
    },
  );

  // ─── Write surface (feature 071) ─────────────────────────────────────

  // POST /data-apis/:token/records — create (US1). Flat {data:{id}} envelope.
  fastify.post<{ Params: { token: string } }>(
    "/data-apis/:token/records",
    { config: writeRateLimitConfig(fastify) },
    async (request, reply) => {
      reply.header("Cache-Control", "no-store");

      const endpoint = await writeSvc.resolveWriteEndpoint(
        fastify.prisma,
        request.params.token,
        "create",
      );
      if (!endpoint) {
        // Unreachable / op-not-enabled → 404. Log only when token maps to a
        // real apiId (bogus tokens must not flood AccessLog).
        const apiId = await writeSvc.lookupApiIdByToken(fastify.prisma, request.params.token);
        if (apiId) {
          void writeSvc.logWriteDenial(fastify.prisma, {
            apiId,
            operation: "create",
            outcome: "not_found",
            ip: clientIpFrom(request),
          }).catch(() => {});
        }
        return reply.status(404).send(error("NOT_FOUND", "Data API not found"));
      }

      const userAgent = capUserAgent(request.headers["user-agent"]);
      if (!(await ensureClientIpAllowed(fastify, request, reply, endpoint.id, endpoint.allowlistIps))) {
        return reply;
      }

      const auth = await writeSvc.verifyWriteAuth(fastify.prisma, endpoint, request);
      if (!auth.ok) {
        void writeSvc.logWriteDenial(fastify.prisma, {
          apiId: endpoint.id,
          operation: "create",
          outcome: "denied",
          ip: clientIpFrom(request),
          userAgent,
        }).catch(() => {});
        return reply.status(auth.status).send(error(auth.code, auth.message));
      }

      const result = await writeSvc.createExposedRecord(
        fastify.prisma,
        endpoint,
        request.body,
        {
          keyId: auth.keyId,
          ip: clientIpFrom(request),
          userAgent,
        },
        fastify.hasDecorator("redis")
          ? {
              incr: (key: string) => fastify.redis.incr(key),
              expire: (key: string, seconds: number) => fastify.redis.expire(key, seconds),
              decr: (key: string) => fastify.redis.decr(key),
            }
          : undefined,
        { warn: (msg) => fastify.log.warn(msg) },
      );
      if ("error" in result) {
        if (result.error === "QUOTA_EXCEEDED") {
          return reply.status(429).send(error(result.error, result.message));
        }
        if (result.error === "VALIDATION_ERROR") {
          // 400 validation denials are optional/sampled to avoid log flood —
          // auth-401 and 404-scope are the high-value signals (required above).
          return reply.status(400).send(error(result.error, result.message));
        }
        if (result.error === "FORBIDDEN") {
          void writeSvc.logWriteDenial(fastify.prisma, {
            apiId: endpoint.id,
            operation: "create",
            outcome: "denied",
            keyId: auth.keyId,
            ip: clientIpFrom(request),
            userAgent,
          }).catch(() => {});
          return reply.status(403).send(error(result.error, result.message));
        }
        if (result.error === "NOT_FOUND") {
          void writeSvc.logWriteDenial(fastify.prisma, {
            apiId: endpoint.id,
            operation: "create",
            outcome: "not_found",
            keyId: auth.keyId,
            ip: clientIpFrom(request),
            userAgent,
          }).catch(() => {});
          return reply.status(404).send(error(result.error, result.message));
        }
        return reply.status(400).send(error("VALIDATION_ERROR", result.message));
      }

      return reply.status(201).send({ data: { id: result.data.id } });
    },
  );

  // PATCH /data-apis/:token/records/:recordId — update in-scope (US3 / VR-6).
  fastify.patch<{ Params: { token: string; recordId: string } }>(
    "/data-apis/:token/records/:recordId",
    { config: writeRateLimitConfig(fastify) },
    async (request, reply) => {
      reply.header("Cache-Control", "no-store");

      const endpoint = await writeSvc.resolveWriteEndpoint(
        fastify.prisma,
        request.params.token,
        "update",
      );
      if (!endpoint) {
        const apiId = await writeSvc.lookupApiIdByToken(fastify.prisma, request.params.token);
        if (apiId) {
          void writeSvc.logWriteDenial(fastify.prisma, {
            apiId,
            operation: "update",
            outcome: "not_found",
            ip: clientIpFrom(request),
            recordId: request.params.recordId,
          }).catch(() => {});
        }
        return reply.status(404).send(error("NOT_FOUND", "Data API not found"));
      }

      const userAgent = capUserAgent(request.headers["user-agent"]);
      if (!(await ensureClientIpAllowed(fastify, request, reply, endpoint.id, endpoint.allowlistIps))) {
        return reply;
      }

      const auth = await writeSvc.verifyWriteAuth(fastify.prisma, endpoint, request);
      if (!auth.ok) {
        void writeSvc.logWriteDenial(fastify.prisma, {
          apiId: endpoint.id,
          operation: "update",
          outcome: "denied",
          ip: clientIpFrom(request),
          userAgent,
          recordId: request.params.recordId,
        }).catch(() => {});
        return reply.status(auth.status).send(error(auth.code, auth.message));
      }

      const result = await writeSvc.updateExposedRecord(
        fastify.prisma,
        endpoint,
        request.params.recordId,
        request.body,
        { keyId: auth.keyId, ip: clientIpFrom(request), userAgent },
      );
      if ("error" in result) {
        if (result.error === "VALIDATION_ERROR") {
          return reply.status(400).send(error(result.error, result.message));
        }
        if (result.error === "FORBIDDEN") {
          void writeSvc.logWriteDenial(fastify.prisma, {
            apiId: endpoint.id,
            operation: "update",
            outcome: "denied",
            keyId: auth.keyId,
            ip: clientIpFrom(request),
            userAgent,
            recordId: request.params.recordId,
          }).catch(() => {});
          return reply.status(403).send(error(result.error, result.message));
        }
        if (result.error === "NOT_FOUND") {
          void writeSvc.logWriteDenial(fastify.prisma, {
            apiId: endpoint.id,
            operation: "update",
            outcome: "not_found",
            keyId: auth.keyId,
            ip: clientIpFrom(request),
            userAgent,
            recordId: request.params.recordId,
          }).catch(() => {});
          return reply.status(404).send(error(result.error, result.message));
        }
        return reply.status(400).send(error("VALIDATION_ERROR", result.message));
      }

      return reply.status(200).send({ data: { id: result.data.id } });
    },
  );

  // DELETE /data-apis/:token/records/:recordId — soft-delete in-scope (US3 / VR-8).
  // Uses deleteRateLimitConfig (stricter sub-bucket), not the general write bucket.
  fastify.delete<{ Params: { token: string; recordId: string } }>(
    "/data-apis/:token/records/:recordId",
    { config: deleteRateLimitConfig(fastify) },
    async (request, reply) => {
      reply.header("Cache-Control", "no-store");

      const endpoint = await writeSvc.resolveWriteEndpoint(
        fastify.prisma,
        request.params.token,
        "delete",
      );
      if (!endpoint) {
        const apiId = await writeSvc.lookupApiIdByToken(fastify.prisma, request.params.token);
        if (apiId) {
          void writeSvc.logWriteDenial(fastify.prisma, {
            apiId,
            operation: "delete",
            outcome: "not_found",
            ip: clientIpFrom(request),
            recordId: request.params.recordId,
          }).catch(() => {});
        }
        return reply.status(404).send(error("NOT_FOUND", "Data API not found"));
      }

      const userAgent = capUserAgent(request.headers["user-agent"]);
      if (!(await ensureClientIpAllowed(fastify, request, reply, endpoint.id, endpoint.allowlistIps))) {
        return reply;
      }

      const auth = await writeSvc.verifyWriteAuth(fastify.prisma, endpoint, request);
      if (!auth.ok) {
        void writeSvc.logWriteDenial(fastify.prisma, {
          apiId: endpoint.id,
          operation: "delete",
          outcome: "denied",
          ip: clientIpFrom(request),
          userAgent,
          recordId: request.params.recordId,
        }).catch(() => {});
        return reply.status(auth.status).send(error(auth.code, auth.message));
      }

      const result = await writeSvc.deleteExposedRecord(
        fastify.prisma,
        endpoint,
        request.params.recordId,
        { keyId: auth.keyId, ip: clientIpFrom(request), userAgent },
      );
      if ("error" in result) {
        if (result.error === "FORBIDDEN") {
          void writeSvc.logWriteDenial(fastify.prisma, {
            apiId: endpoint.id,
            operation: "delete",
            outcome: "denied",
            keyId: auth.keyId,
            ip: clientIpFrom(request),
            userAgent,
            recordId: request.params.recordId,
          }).catch(() => {});
          return reply.status(403).send(error(result.error, result.message));
        }
        if (result.error === "NOT_FOUND") {
          void writeSvc.logWriteDenial(fastify.prisma, {
            apiId: endpoint.id,
            operation: "delete",
            outcome: "not_found",
            keyId: auth.keyId,
            ip: clientIpFrom(request),
            userAgent,
            recordId: request.params.recordId,
          }).catch(() => {});
          return reply.status(404).send(error(result.error, result.message));
        }
        return reply.status(400).send(error("VALIDATION_ERROR", result.message));
      }

      return reply.status(200).send({ data: { id: result.data.id, deleted: true } });
    },
  );
}
