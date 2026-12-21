/**
 * Build a Fastify instance with the same route-registration shape as the live
 * API (admin-auth + permission + registerRoutes) and collect "METHOD path"
 * for every route except HEAD, OPTIONS and the "*" catch-all.
 */
import Fastify, { type FastifyInstance } from "fastify";
import type { Redis } from "ioredis";
import type { PrismaClient } from "@prisma/client";
import adminAuthPlugin from "../plugins/admin-auth.plugin.js";
import permissionPlugin from "../plugins/permission.plugin.js";
import { loadEdition } from "../edition/load.js";
import { registerRoutes } from "./register-routes.js";

export type RouteCollectorDeps = {
  prisma: PrismaClient;
  redis: Redis;
};

function skipMethod(method: string): boolean {
  return method === "HEAD" || method === "OPTIONS";
}

export async function buildAppAndCollectRoutes(
  deps: RouteCollectorDeps,
): Promise<{ app: FastifyInstance; routes: string[] }> {
  await loadEdition();
  const collected: string[] = [];
  const instance = Fastify({ logger: false });
  instance.decorate("prisma", deps.prisma);
  instance.decorate("redis", deps.redis);
  await instance.register(adminAuthPlugin);
  await instance.register(permissionPlugin);
  instance.addHook("onRoute", (routeOptions) => {
    const url = routeOptions.url;
    if (url === undefined || url === "*") return;
    const methods = Array.isArray(routeOptions.method) ? routeOptions.method : [routeOptions.method];
    for (const method of methods) {
      if (skipMethod(method)) continue;
      collected.push(`${method} ${url}`);
    }
  });
  await registerRoutes(instance);
  await instance.ready();
  return { app: instance, routes: collected };
}

/** Sorted, unique route lines for display and baselines. */
export function normalizeCollectedRoutes(routes: string[]): string[] {
  return [...new Set(routes)].sort((a, b) => a.localeCompare(b));
}