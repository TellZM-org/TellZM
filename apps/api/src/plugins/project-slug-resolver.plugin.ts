import fp from "fastify-plugin";
import type { FastifyInstance, FastifyRequest } from "fastify";
import { looksLikeCuid } from "../lib/slug.js";

/**
 * Transparent slug→id resolver for the `:projectId` URL parameter.
 *
 * Most project routes were written assuming `:projectId` is a cuid and
 * call `prisma.project.findUnique({ where: { id } })`. We want frontend
 * URLs to use the human-readable `Project.slug` instead. Rewriting every
 * service call would touch hundreds of lines; a per-request preHandler
 * swaps the param in place so the rest of the stack is none the wiser.
 *
 * Logic:
 *   - If `params.projectId` is undefined, do nothing.
 *   - If it already looks like a cuid, do nothing.
 *   - Otherwise treat it as a slug, look up the project's id, and replace
 *     `params.projectId` with the cuid.
 *   - If the slug doesn't match any project, leave the param as-is and
 *     let the downstream handler return NOT_FOUND naturally.
 *
 * Cached: the slug→id mapping is cached in-memory for 60 s to keep the
 * hot path cheap — slugs are immutable once set in our system, so
 * cross-request reuse is safe.
 */

type CacheEntry = { id: string; ts: number };
const slugCache = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 60_000;

export default fp(async function projectSlugResolverPlugin(fastify: FastifyInstance) {
  async function resolve(slug: string): Promise<string | null> {
    const now = Date.now();
    const cached = slugCache.get(slug);
    if (cached && now - cached.ts < CACHE_TTL_MS) return cached.id;
    const project = await fastify.prisma.project.findUnique({
      where: { slug },
      select: { id: true },
    });
    if (!project) return null;
    slugCache.set(slug, { id: project.id, ts: now });
    return project.id;
  }

  fastify.addHook("preHandler", async (request: FastifyRequest) => {
    // (1) Rewrite `:projectId` URL params.
    const params = request.params as { projectId?: string } | undefined;
    if (params && typeof params.projectId === "string" && !looksLikeCuid(params.projectId)) {
      const id = await resolve(params.projectId);
      if (id) params.projectId = id;
    }

    // (2) Rewrite a top-level `projectId` field in the request body for routes
    // that take the project id in the body (POST /tasks, bulk ops, etc).
    // Same logic — only touches strings that don't already look like a cuid.
    const body = request.body as { projectId?: unknown } | undefined;
    if (body && typeof body === "object" && typeof body.projectId === "string" && !looksLikeCuid(body.projectId)) {
      const id = await resolve(body.projectId);
      if (id) body.projectId = id;
    }
  });

  // Expose a helper so write paths can invalidate the cache when a project
  // is renamed or deleted — slugs shouldn't change in v1 but this future-
  // proofs the layer.
  fastify.decorate("invalidateProjectSlug", (slug: string) => {
    slugCache.delete(slug);
  });
});

declare module "fastify" {
  interface FastifyInstance {
    invalidateProjectSlug: (slug: string) => void;
  }
}
